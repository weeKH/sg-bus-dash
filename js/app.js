import { loadStops, fetchArrivals, fetchWeather, geocode, fetchNews } from './api.js';
import { nearest, fmtDist } from './geo.js';
import { loadLeaflet, StopMap } from './map.js';
import { pathDistance, weatherAt, analyse, weatherTip, etaLabel, fmtMin, NEWS_MIN_SPARE, simulateWeather, WEATHER_PREVIEWS } from './advice.js';

const $ = (id) => document.getElementById(id);
const LOAD = { SEA: 'Seats available', SDA: 'Standing available', LSD: 'Limited standing' };
const ARRIVALS_MS = 15_000;
const WEATHER_MS = 5 * 60_000;

// Tiny DOM builder. Uses textContent only, so API text can never inject HTML.
function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const k of kids.flat()) if (k != null && k !== false) el.append(k.nodeType ? k : document.createTextNode(k));
  return el;
}

// Replace a box's children only when the markup really changed. render() runs
// every second for the countdowns, and rebuilding identical DOM would eat taps and keyboard focus.
function patch(box, ...kids) {
  const tmp = document.createElement('div');
  tmp.append(...kids.flat().filter(Boolean));
  if (tmp.innerHTML === box.innerHTML) return;
  // Keep keyboard focus on the same control (found by data-key) across a rebuild.
  const key = box.contains(document.activeElement) ? document.activeElement.dataset?.key : null;
  box.replaceChildren(...tmp.childNodes);
  if (key) box.querySelector(`[data-key="${CSS.escape(key)}"]`)?.focus();
}

// localStorage can throw (private mode), so never let it break the app.
const store = {
  get(key, fallback) {
    try { const v = localStorage.getItem(key); return v == null ? fallback : JSON.parse(v); } catch { return fallback; }
  },
  set(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* ignore */ }
  },
};

const state = {
  stops: [],
  byCode: new Map(),
  stop: null,
  services: [],
  weatherRaw: null,
  origin: null, // {lat, lng, label}
  distM: 150,
  distSource: 'manual',
  tracked: null,
  expanded: new Set(), // service numbers whose details are open
  favs: new Set(store.get('favBuses', [])), // starred services, pinned to the top at every stop
  sort: store.get('sortMode', 'number'), // 'number' | 'soonest'
  filter: '',
  tab: 'buses',
  wxPreview: 'live', // 'live' or a simulated scenario from WEATHER_PREVIEWS
  view: null, // latest analysed {services, focus}, shared with the map
  focusNo: null,
  nearby: [], // stops within 600 m of the selected one, for the map
  map: null, // StopMap, created the first time the Map tab opens
  mapStopKey: null,
  news: null, // null = not loaded, [] = failed
  newsLoading: false,
  timers: [],
};

function setStatus(msg, isError = false) {
  const el = $('status');
  el.textContent = msg || '';
  el.classList.toggle('error', isError);
}

/* ---------- stop picking ---------- */

function showPicker(sections) {
  const box = $('picker');
  box.replaceChildren();
  let any = false;
  for (const { title, stops, origin } of sections) {
    if (!stops.length) continue;
    any = true;
    box.append(h('h3', {}, title));
    for (const s of stops) {
      box.append(h('button', { type: 'button', onclick: () => selectStop(s.code, origin) },
        h('span', {}, h('span', { class: 'code' }, s.code), ' ', s.name, s.road ? ` (${s.road})` : ''),
        s.dist != null ? h('small', {}, fmtDist(s.dist)) : null));
    }
  }
  box.hidden = !any;
  return any;
}

async function onSearch(e) {
  e.preventDefault();
  const q = $('q').value.trim();
  if (!q) return;
  $('picker').hidden = true;

  if (/^\d{5}$/.test(q)) {
    if (!state.byCode.has(q)) return setStatus(`No bus stop with code ${q}.`, true);
    return selectStop(q, state.origin);
  }

  setStatus('Searching...');
  const lower = q.toLowerCase();
  const byName = state.stops
    .filter((s) => `${s.name} ${s.road}`.toLowerCase().includes(lower))
    .slice(0, 8);

  const sections = [];
  if (byName.length) sections.push({ title: 'Matching bus stops', stops: byName, origin: null });

  try {
    const places = await geocode(q);
    if (places[0]) {
      const p = places[0];
      sections.push({ title: `Stops near ${p.label}`, stops: nearest(state.stops, p, 6), origin: p });
    }
  } catch {
    if (!byName.length) setStatus('Could not look up that place. Try a bus stop number.', true);
  }

  if (showPicker(sections)) setStatus('Pick a bus stop:');
  else setStatus(`Nothing found for "${q}". Try a stop number or a nearby landmark.`, true);
}

function onLocate() {
  if (!navigator.geolocation) return setStatus('Location is not available in this browser.', true);
  setStatus('Finding you...');
  navigator.geolocation.getCurrentPosition(
    (pos) => {
      const me = { lat: pos.coords.latitude, lng: pos.coords.longitude, label: 'your location', gps: true };
      state.origin = me;
      const stops = nearest(state.stops, me, 8);
      if (stops[0].dist > 5000) return setStatus('You do not seem to be in Singapore. Search for a stop instead.', true);
      showPicker([{ title: 'Bus stops near you', stops, origin: me }]);
      setStatus('Pick a bus stop:');
    },
    (err) => setStatus(err.code === 1 ? 'Location permission denied. Search by stop number or place instead.' : 'Could not get your location.', true),
    { enableHighAccuracy: true, timeout: 10000, maximumAge: 30000 },
  );
}

/* ---------- selected stop ---------- */

async function selectStop(code, origin, { keepTab = false } = {}) {
  const stop = state.byCode.get(code);
  if (!stop) return;
  state.stop = stop;
  state.services = [];
  state.view = null;
  state.focusNo = null;
  state.tracked = null;
  state.expanded = new Set();
  state.filter = '';
  $('filter').value = '';
  state.nearby = nearest(state.stops.filter((s) => s.code !== code), stop, 12).filter((s) => s.dist <= 600);
  if (keepTab) setTab(state.tab); else setTab('buses'); // picking a stop on the map should stay on the map
  state.news = null;
  if (origin) state.origin = origin;

  if (state.origin) {
    state.distM = Math.min(1000, pathDistance(nearest([stop], state.origin, 1)[0].dist));
    state.distSource = state.origin.gps ? 'from your GPS location' : `from ${state.origin.label}`;
  } else {
    state.distM = 150;
    state.distSource = 'manual estimate, drag the slider or tap "Near me"';
  }

  history.replaceState(null, '', `#${code}`);
  try { localStorage.setItem('lastStop', code); } catch { /* private mode */ }

  $('picker').hidden = true;
  $('stop').hidden = false;
  $('stop-name').textContent = stop.name;
  $('stop-meta').textContent = `${code} · ${stop.road}`;
  $('dist').value = state.distM;
  setStatus('Loading live timings...');

  state.timers.forEach(clearInterval);
  state.timers = [
    setInterval(loadArrivals, ARRIVALS_MS),
    setInterval(loadWeather, WEATHER_MS),
    setInterval(render, 1000),
  ];
  await Promise.all([loadArrivals(), loadWeather()]);
}

async function loadArrivals() {
  const code = state.stop?.code;
  if (!code) return;
  try {
    const services = await fetchArrivals(code);
    if (state.stop?.code !== code) return; // user switched stops mid-request
    state.services = services;
    setStatus(`Updated ${new Date().toLocaleTimeString('en-SG', { hour: '2-digit', minute: '2-digit', second: '2-digit' })}`);
  } catch (err) {
    setStatus(`Could not load bus timings (${err.message}). Will retry.`, true);
  }
  render();
  refreshMap();
}

async function loadWeather() {
  try {
    state.weatherRaw = await fetchWeather();
  } catch { /* keep the previous reading; weather is optional */ }
  render();
}

/* ---------- rendering ---------- */

function render() {
  const stop = state.stop;
  if (!stop) return;

  $('dist-val').textContent = `${state.distM} m`;
  $('dist-src').textContent = `Walking distance ${state.distSource}.`;

  const wx = simulateWeather(weatherAt(state.weatherRaw, stop), state.wxPreview);
  const { services, focus } = analyse(state.services, state.distM, wx, Date.now(), state.tracked);
  state.view = { services, focus };

  // Redraw the map only when the highlighted bus changes. Otherwise it updates with each data refresh.
  const focusNo = `${focus ? focus.service.no : ''}|${state.tracked || ''}`;
  if (focusNo !== state.focusNo) { state.focusNo = focusNo; refreshMap(); }

  renderWeather(wx, focus);
  renderFocus(focus, services);
  renderServices(services, focus);
  renderNews(focus);
}

function renderWeather(wx, focus) {
  const box = $('wx');
  const tip = weatherTip(wx, focus, state.distM);
  box.hidden = !tip;
  if (!tip) return;
  box.className = `wx ${tip.tone}`;
  patch(box, 
    h('strong', {}, [
      state.wxPreview !== 'live' ? 'PREVIEW (simulated): ' : '',
      wx.raining ? `Raining now (${wx.rainMm} mm in last 5 min)` : wx.forecastRain ? 'Rain on the way' : 'Weather',
    ].join('')),
    tip.text,
  );
}

function renderFocus(focus, services) {
  const box = $('focus');
  if (!services.length) {
    box.hidden = !state.stop;
    box.className = 'focus';
    patch(box, h('p', {}, state.tracked ? 'No data for that service.' : 'No buses reported at this stop right now.'));
    return;
  }
  box.hidden = false;
  if (!focus) {
    box.className = 'focus miss';
    patch(box, 
      h('h3', {}, 'You will likely miss the next buses'),
      h('p', {}, 'At this distance none of the upcoming buses is catchable. Wait for the following ones or move closer.'),
    );
    return;
  }
  const { service, bus } = focus;
  const a = bus.advice;
  const when = etaLabel(bus.etaSec) === 'Arr' ? 'arriving' : `in ${etaLabel(bus.etaSec)}`;
  box.className = 'focus';
  patch(box,
    h('h3', {}, `Bus ${service.no} ${when}: ${a.headline}`),
    h('p', {}, a.detail),
    state.tracked ? h('p', { class: 'muted' }, `Tracking bus ${state.tracked} only. `,
      h('button', { type: 'button', class: 'track-btn', onclick: () => { state.tracked = null; render(); } }, 'Track all buses')) : null,
  );
}

const sortKey = (s) => (s.buses[0] ? s.buses[0].at : Infinity);
const numKey = (s) => [parseInt(s.no, 10) || 0, s.no];

function visibleServices(services) {
  const q = state.filter.trim().toLowerCase();
  const list = q ? services.filter((s) => s.no.toLowerCase().includes(q)) : services.slice();
  list.sort((x, y) => {
    const fav = state.favs.has(y.no) - state.favs.has(x.no); // favourites first
    if (fav) return fav;
    if (state.sort === 'soonest') return sortKey(x) - sortKey(y);
    const [nx, sx] = numKey(x); const [ny, sy] = numKey(y);
    return nx - ny || sx.localeCompare(sy);
  });
  return list;
}

function renderServices(services, focus) {
  const box = $('services');
  const list = visibleServices(services);
  $('sort').textContent = `Sort: ${state.sort === 'soonest' ? 'Soonest' : 'Number'}`;

  if (!list.length) {
    patch(box, h('p', { class: 'nomatch' }, state.filter ? `No service matching "${state.filter}" at this stop.` : 'No services to show.'));
    return;
  }

  patch(box, ...list.map((s) => {
    const open = state.expanded.has(s.no);
    const tracked = state.tracked === s.no;
    const fav = state.favs.has(s.no);
    const isFocus = !!focus && focus.service.no === s.no;

    const pills = s.buses.length
      ? s.buses.slice(0, 2).map((b) => h('span', { class: `pill ${b.advice.level}` },
          etaLabel(b.etaSec), h('span', { class: 'sr' }, ` ${b.advice.headline}`)))
      : [h('span', { class: 'pill' }, 'Not running')];

    return h('div', { class: `card${open ? ' open' : ''}${tracked ? ' tracked' : ''}${isFocus ? ' is-focus' : ''}` },
      h('div', { class: 'row' },
        h('button', {
          type: 'button', class: 'star', 'data-key': `star-${s.no}`, 'aria-pressed': String(fav),
          'aria-label': `${fav ? 'Unstar' : 'Star'} bus ${s.no}`,
          onclick: () => {
            if (fav) state.favs.delete(s.no); else state.favs.add(s.no);
            store.set('favBuses', [...state.favs]);
            render();
          },
        }, fav ? '★' : '☆'),
        h('button', {
          type: 'button', class: 'summary', 'data-key': `sum-${s.no}`, 'aria-expanded': String(open),
          onclick: () => { if (open) state.expanded.delete(s.no); else state.expanded.add(s.no); render(); },
        },
          h('span', { class: 'badge' }, s.no),
          h('span', { class: 'op' }, s.operator),
          h('span', { class: 'pills' }, pills),
          h('span', { class: 'chev', 'aria-hidden': 'true' }, '▼'))),
      open ? h('div', { class: 'details' },
        s.buses.length ? s.buses.map((b, i) => busRow(b, i, isFocus && focus.bus === b)) : h('p', { class: 'empty' }, 'Not in operation'),
        h('button', { type: 'button', class: 'track-btn', onclick: () => { state.tracked = tracked ? null : s.no; render(); } },
          tracked ? 'Stop tracking this bus' : 'Track only this bus')) : null);
  }));
}

function busRow(b, i, isFocus) {
  const tags = [
    LOAD[b.load],
    b.dd ? 'Double-decker' : b.bd ? 'Bendy' : null,
    b.wab ? 'Wheelchair OK' : null,
    b.monitored ? null : 'Scheduled (not live)',
  ].filter(Boolean).join(' · ');
  const a = b.advice;
  return h('div', { class: 'bus' },
    h('div', { class: `eta${b.etaSec <= 120 ? ' soon' : ''}` }, etaLabel(b.etaSec)),
    h('div', {},
      h('span', { class: `chip ${a.level}` }, a.headline), isFocus ? ' ← your bus' : '',
      h('div', { class: 'tags' }, tags)),
    i < 2 ? h('div', { class: 'detail' }, a.detail) : null);
}

function setTab(tab) {
  state.tab = tab;
  for (const t of document.querySelectorAll('.tabs [role=tab]')) t.setAttribute('aria-selected', String(t.dataset.tab === tab));
  $('panel-buses').hidden = tab !== 'buses';
  $('panel-news').hidden = tab !== 'news';
  $('panel-map').hidden = tab !== 'map';
  if (state.stop) { render(); refreshMap(); }
}

/* ---------- map ---------- */

// Pins for the first two buses of each service that report a position (just the tracked service if one is tracked).
function mapBuses() {
  const view = state.view;
  if (!view) return { buses: [], live: 0, total: 0 };
  const services = state.tracked ? view.services.filter((s) => s.no === state.tracked) : view.services;
  const buses = [];
  let live = 0;
  for (const s of services) {
    let any = false;
    s.buses.slice(0, 2).forEach((b, i) => {
      if (b.lat == null) return;
      any = true;
      buses.push({ no: s.no, lat: b.lat, lng: b.lng, label: etaLabel(b.etaSec), later: i > 0, focus: !!view.focus && view.focus.service.no === s.no });
    });
    if (any) live++;
  }
  return { buses, live, total: services.length };
}

async function refreshMap() {
  if (state.tab !== 'map' || !state.stop) return;
  const stop = state.stop;
  const note = $('map-note');

  if (!state.map) {
    note.textContent = 'Loading map...';
    try {
      const L = await loadLeaflet();
      if (!state.map) state.map = new StopMap(L, $('map'));
    } catch (err) {
      note.textContent = `${err.message}. The Buses and News tabs still work.`;
      return;
    }
    if (state.tab !== 'map' || state.stop !== stop) return; // user moved on while the library loaded
  }

  const sm = state.map;
  sm.invalidate(); // the container was hidden until now
  const origin = state.origin;
  const stopKey = `${stop.code}|${origin ? `${origin.lat},${origin.lng}` : ''}`;
  if (state.mapStopKey !== stopKey) {
    sm.setStop(stop, origin, state.nearby, (code) => selectStop(code, state.origin, { keepTab: true }));
    state.mapStopKey = stopKey;
  }

  const { buses, live, total } = mapBuses();
  sm.setBuses(buses);
  const focusBus = buses.find((b) => b.focus && !b.later);
  sm.fit(`${stopKey}${focusBus ? '+bus' : ''}`, stop, origin, focusBus);
  note.textContent = total
    ? `${live} of ${total} services show a live bus position right now. Buses without GPS aren't drawn.`
    : 'No buses reported at this stop right now.';
}

function renderNews(focus) {
  const box = $('panel-news');
  const spare = focus ? focus.bus.advice.spare : null;
  const canRead = spare != null && spare >= NEWS_MIN_SPARE;

  // The tab badge tells you when news is worth opening, without scrolling.
  const badge = $('news-badge');
  badge.hidden = !canRead;
  badge.textContent = canRead ? `${fmtMin(spare)} spare` : '';

  if (state.news == null && !state.newsLoading && (canRead || state.tab === 'news')) {
    state.newsLoading = true;
    fetchNews().then((n) => { state.news = n; }).catch(() => { state.news = []; })
      .finally(() => { state.newsLoading = false; render(); });
  }

  const head = canRead
    ? h('h3', {}, `You have ~${fmtMin(spare)} to spare. Trending now`)
    : h('p', { class: 'note' }, focus
        ? `Only ~${fmtMin(Math.max(0, spare))} to spare, so keep your eyes on the bus. Headlines anyway:`
        : 'No catchable bus right now. Headlines while you wait:');

  if (!state.news) {
    patch(box, head, h('p', { class: 'note' }, state.newsLoading ? 'Loading headlines...' : 'Headlines unavailable right now.'));
    return;
  }
  if (!state.news.length) { patch(box, head, h('p', { class: 'note' }, 'Headlines unavailable right now.')); return; }

  // Reading budget: about 30s a headline when there is time; a short list otherwise.
  const count = canRead ? Math.max(2, Math.min(state.news.length, Math.floor(spare / 30))) : Math.min(state.news.length, 4);
  patch(box, head, h('ul', {}, state.news.slice(0, count).map((n) =>
    h('li', {},
      h('a', { href: n.link, target: '_blank', rel: 'noopener noreferrer' }, n.title),
      h('span', { class: 'meta' }, [n.source, n.at ? ago(n.at) : null].filter(Boolean).join(' · '))))));
}

function ago(ms) {
  const m = Math.round((Date.now() - ms) / 60000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m} min ago`;
  const hr = Math.round(m / 60);
  return hr < 24 ? `${hr} h ago` : `${Math.round(hr / 24)} d ago`;
}

/* ---------- boot ---------- */

async function init() {
  $('search').addEventListener('submit', onSearch);
  $('locate').addEventListener('click', onLocate);
  for (const t of document.querySelectorAll('.tabs [role=tab]')) t.addEventListener('click', () => setTab(t.dataset.tab));
  const sel = $('wx-preview');
  for (const [value, label] of Object.entries(WEATHER_PREVIEWS)) sel.append(h('option', { value }, label));
  sel.addEventListener('change', () => { state.wxPreview = sel.value; render(); });
  $('filter').addEventListener('input', (e) => { state.filter = e.target.value; render(); });
  $('sort').addEventListener('click', () => {
    state.sort = state.sort === 'number' ? 'soonest' : 'number';
    store.set('sortMode', state.sort);
    render();
  });
  $('refresh').addEventListener('click', () => { loadArrivals(); loadWeather(); });
  $('dist').addEventListener('input', (e) => {
    state.distM = +e.target.value;
    state.distSource = 'manual estimate';
    render();
  });
  // Refresh straight away when the tab becomes visible again.
  document.addEventListener('visibilitychange', () => { if (!document.hidden && state.stop) { loadArrivals(); loadWeather(); } });

  setStatus('Loading bus stops...');
  try {
    state.stops = await loadStops();
    state.byCode = new Map(state.stops.map((s) => [s.code, s]));
  } catch (err) {
    return setStatus(`Could not load the bus stop list (${err.message}). Check your connection and reload.`, true);
  }
  setStatus('');

  let start = location.hash.slice(1);
  if (!state.byCode.has(start)) {
    try { start = localStorage.getItem('lastStop') || ''; } catch { start = ''; }
  }
  if (state.byCode.has(start)) selectStop(start, null);
  else setStatus('Enter a bus stop number, a place, or tap "Near me" to begin.');
}

init();
