// Map tab. Leaflet is loaded lazily (only when the tab is first opened) with
// integrity hashes, so people who never open the map pay nothing for it.
// Aiyoh, Leaflet marker images always break on bundler-less sites, so I just draw circles and divs lor.

const LEAFLET = {
  js: 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.js',
  jsSri: 'sha256-20nQCchB9co0qIjJZRGuk2/Z9VM+kNiyxNV1lvTlZBo=',
  css: 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.css',
  cssSri: 'sha256-p4NxAoJBhIIN+hmNHrzRCf9tD/miZyoHS5obTRR9BMY=',
};

const SG_BOUNDS = [[1.13, 103.55], [1.50, 104.15]];

let leafletPromise = null;
export function loadLeaflet() {
  if (window.L) return Promise.resolve(window.L);
  if (leafletPromise) return leafletPromise;
  leafletPromise = new Promise((resolve, reject) => {
    const css = document.createElement('link');
    css.rel = 'stylesheet';
    css.href = LEAFLET.css;
    css.integrity = LEAFLET.cssSri;
    css.crossOrigin = '';
    document.head.append(css);

    const js = document.createElement('script');
    js.src = LEAFLET.js;
    js.integrity = LEAFLET.jsSri;
    js.crossOrigin = '';
    js.onload = () => (window.L ? resolve(window.L) : reject(new Error('Leaflet missing after load')));
    js.onerror = () => { leafletPromise = null; reject(new Error('Could not load the map library')); };
    document.head.append(js);
  });
  return leafletPromise;
}

const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
};

export class StopMap {
  constructor(L, container) {
    this.L = L;
    this.map = L.map(container, {
      minZoom: 11, maxZoom: 19, maxBounds: SG_BOUNDS, maxBoundsViscosity: 0.8, zoomControl: true,
    }).setView([1.3521, 103.8198], 12);

    // OneMap (Singapore Land Authority) is the primary basemap; OSM is the backup if its tiles keep failing.
    const onemap = L.tileLayer('https://www.onemap.gov.sg/maps/tiles/Default/{z}/{x}/{y}.png', {
      maxZoom: 19, minZoom: 11,
      attribution: 'Map: <a href="https://www.onemap.gov.sg" target="_blank" rel="noopener">OneMap</a> &copy; Singapore Land Authority',
    }).addTo(this.map);
    let errors = 0;
    onemap.on('tileerror', () => {
      if (++errors !== 5) return;
      this.map.removeLayer(onemap);
      L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
        maxZoom: 19, attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors',
      }).addTo(this.map);
    });

    this.stopLayer = L.layerGroup().addTo(this.map);
    this.nearbyLayer = L.layerGroup().addTo(this.map);
    this.busLayer = L.layerGroup().addTo(this.map);
    this.fitKey = null;
  }

  /** Call after the container becomes visible, or Leaflet draws grey tiles. */
  invalidate() { this.map.invalidateSize(); }

  /** Draw the chosen stop, your position + walking line, and nearby stops. Rebuilt only when the stop/origin changes. */
  setStop(stop, origin, nearby, onPick) {
    const { L } = this;
    this.stopLayer.clearLayers();
    this.nearbyLayer.clearLayers();

    for (const n of nearby) {
      const m = L.circleMarker([n.lat, n.lng], { radius: 6, weight: 2, color: '#fff', fillColor: '#6b7694', fillOpacity: 1 });
      const pop = el('div', 'map-pop');
      pop.append(el('strong', '', n.name), el('div', 'muted', `${n.code} · ${n.road}`));
      const btn = el('button', 'primary', 'Show buses here');
      btn.type = 'button';
      btn.addEventListener('click', () => { this.map.closePopup(); onPick(n.code); });
      pop.append(btn);
      m.bindPopup(pop);
      m.bindTooltip(n.name, { direction: 'top', offset: [0, -6] });
      this.nearbyLayer.addLayer(m);
    }

    if (origin) {
      L.polyline([[origin.lat, origin.lng], [stop.lat, stop.lng]], { color: '#0b8a4f', weight: 3, dashArray: '6 8' }).addTo(this.stopLayer);
      L.circleMarker([origin.lat, origin.lng], { radius: 8, weight: 3, color: '#fff', fillColor: '#0f8a4f', fillOpacity: 1 })
        .bindTooltip(origin.gps ? 'You' : origin.label, { permanent: true, direction: 'bottom', offset: [0, 6] })
        .addTo(this.stopLayer);
    }
    L.circleMarker([stop.lat, stop.lng], { radius: 10, weight: 3, color: '#fff', fillColor: '#0b5fff', fillOpacity: 1 })
      .bindTooltip(stop.name, { permanent: true, direction: 'top', offset: [0, -8] })
      .addTo(this.stopLayer);
  }

  /** Live bus pins. `buses` = [{no, lat, lng, label, later, focus}] */
  setBuses(buses) {
    const { L } = this;
    this.busLayer.clearLayers();
    for (const b of buses) {
      const icon = b.later
        ? L.divIcon({ className: 'bus-dot', html: el('span'), iconSize: [12, 12], iconAnchor: [6, 6] })
        : L.divIcon({ className: '', html: el('span', `bus-pin${b.focus ? ' focus' : ''}`, b.no), iconSize: [46, 22], iconAnchor: [23, 11] });
      L.marker([b.lat, b.lng], { icon, zIndexOffset: b.focus ? 1000 : 0, keyboard: false })
        .bindTooltip(`Bus ${b.no} · ${b.label}${b.later ? ' (following bus)' : ''}`, { direction: 'top', offset: [0, -10] })
        .addTo(this.busLayer);
    }
  }

  /** Zoom to the stop, you, and your bus. Only done on stop change so panning is never reset. */
  fit(key, stop, origin, focusBus) {
    if (this.fitKey === key) return;
    this.fitKey = key;
    const pts = [[stop.lat, stop.lng]];
    if (origin) pts.push([origin.lat, origin.lng]);
    if (focusBus) pts.push([focusBus.lat, focusBus.lng]);
    if (pts.length === 1) this.map.setView(pts[0], 17);
    else this.map.fitBounds(pts, { padding: [40, 40], maxZoom: 18 });
  }
}
