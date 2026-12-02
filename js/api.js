// Data layer. Every source here is public, keyless and CORS-enabled,
// so this runs as a plain static site on GitHub Pages. No LTA key lah!
// Aiyoh, why must I write fetch wrappers one by one, so jialat...

const URLS = {
  stops: 'https://data.busrouter.sg/v1/stops.min.json',
  arrivals: 'https://arrivelah2.busrouter.sg/?id=',
  forecast: 'https://api-open.data.gov.sg/v2/real-time/api/two-hr-forecast',
  rainfall: 'https://api-open.data.gov.sg/v2/real-time/api/rainfall',
  photon: 'https://photon.komoot.io/api/',
  nominatim: 'https://nominatim.openstreetmap.org/search',
  rss2json: 'https://api.rss2json.com/v1/api.json?rss_url=',
  stRss: 'https://www.straitstimes.com/news/singapore/rss.xml',
  hn: 'https://hacker-news.firebaseio.com/v0',
};

async function getJson(url, { timeout = 12000 } = {}) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeout);
  try {
    const res = await fetch(url, { signal: ctl.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status} from ${new URL(url).host}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

/** All ~5,000 SG bus stops: [{code, lng, lat, name, road}] */
export async function loadStops() {
  const raw = await getJson(URLS.stops, { timeout: 20000 });
  return Object.entries(raw).map(([code, [lng, lat, name, road]]) => ({ code, lng, lat, name, road }));
}

/** Live arrivals for one stop, normalised to [{no, operator, buses:[{etaMs, load, dd, wab, monitored}]}] */
export async function fetchArrivals(code) {
  const data = await getJson(URLS.arrivals + encodeURIComponent(code));
  const services = (data.services || []).map((s) => {
    const seen = new Set();
    const buses = [];
    for (const key of ['next', 'subsequent', 'next2', 'next3']) {
      const b = s[key];
      if (!b || !b.time || seen.has(b.time)) continue; // the API repeats buses across keys
      seen.add(b.time);
      buses.push({
        at: Date.parse(b.time),
        load: b.load,
        dd: b.type === 'DD',
        bd: b.type === 'BD',
        wab: b.feature === 'WAB',
        monitored: b.monitored === 1,
        // Unmonitored buses report 0,0. Treat that as "no position".
        lat: b.lat && b.lng ? b.lat : null,
        lng: b.lat && b.lng ? b.lng : null,
      });
    }
    buses.sort((a, b) => a.at - b.at);
    return { no: s.no, operator: s.operator, buses: buses.slice(0, 3) };
  });
  const num = (v) => parseInt(v, 10) || 0;
  services.sort((a, b) => num(a.no) - num(b.no) || a.no.localeCompare(b.no));
  return services;
}

/** NEA 2-hour forecast + 5-minute rainfall readings from data.gov.sg */
export async function fetchWeather() {
  const [fc, rain] = await Promise.all([getJson(URLS.forecast), getJson(URLS.rainfall)]);
  const item = fc.data.items?.[0];
  const reading = rain.data.readings?.[0];
  const values = new Map((reading?.data || []).map((r) => [r.stationId, r.value]));
  return {
    areas: fc.data.area_metadata.map((a) => ({
      name: a.name,
      lat: a.label_location.latitude,
      lng: a.label_location.longitude,
      forecast: item?.forecasts.find((f) => f.area === a.name)?.forecast ?? null,
    })),
    validTo: item?.valid_period?.end ?? null,
    stations: rain.data.stations
      .filter((s) => values.has(s.id))
      .map((s) => ({ id: s.id, name: s.name, lat: s.location.latitude, lng: s.location.longitude, mm: values.get(s.id) })),
    readingAt: reading?.timestamp ?? null,
  };
}

/**
 * Geocode a free-text place inside Singapore. Photon (OSM) first, Nominatim as backup.
 * Nominatim blocks some clients, so it is not trusted as the only option.
 */
export async function geocode(q) {
  try {
    const d = await getJson(`${URLS.photon}?lang=en&limit=5&bbox=103.6,1.15,104.1,1.48&q=${encodeURIComponent(q)}`);
    const hits = (d.features || [])
      .filter((f) => f.properties?.countrycode === 'SG')
      .map((f) => {
        const p = f.properties;
        const label = [p.name, p.street && p.housenumber ? `${p.housenumber} ${p.street}` : p.street || p.district].filter(Boolean).join(', ');
        return { lat: f.geometry.coordinates[1], lng: f.geometry.coordinates[0], label: label || q };
      });
    if (hits.length) return hits;
  } catch { /* try the backup */ }
  const rows = await getJson(`${URLS.nominatim}?format=jsonv2&limit=3&countrycodes=sg&q=${encodeURIComponent(q)}`);
  return rows.map((r) => ({ lat: +r.lat, lng: +r.lon, label: r.display_name.split(',').slice(0, 2).join(',').trim() }));
}

/** Headlines: Straits Times Singapore feed, falling back to Hacker News top stories */
export async function fetchNews() {
  try {
    const d = await getJson(URLS.rss2json + encodeURIComponent(URLS.stRss));
    if (d.status === 'ok' && d.items?.length) {
      return d.items.slice(0, 8).map((i) => ({
        title: i.title,
        link: i.link,
        source: 'The Straits Times',
        at: Date.parse(i.pubDate.replace(' ', 'T') + 'Z') || null, // feed times are UTC
      }));
    }
  } catch { /* fall through to HN */ }
  const ids = await getJson(`${URLS.hn}/topstories.json`);
  const items = await Promise.all(ids.slice(0, 8).map((id) => getJson(`${URLS.hn}/item/${id}.json`)));
  return items
    .filter((i) => i && i.title)
    .map((i) => ({
      title: i.title,
      link: i.url || `https://news.ycombinator.com/item?id=${i.id}`,
      source: 'Hacker News',
      at: i.time * 1000,
    }));
}
