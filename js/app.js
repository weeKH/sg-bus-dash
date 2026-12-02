import { loadStops, fetchArrivals, fetchWeather, geocode, fetchNews } from './api.js';
import { nearest, fmtDist } from './geo.js';
import { pathDistance, weatherAt, analyse, weatherTip, etaLabel, fmtMin, NEWS_MIN_SPARE } from './advice.js';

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
  box.replaceChildren(...tmp.childNodes);
}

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

async function selectStop(code, origin) {
  const stop = state.byCode.get(code);
  if (!stop) return;
  state.stop = stop;
  state.services = [];
  state.tracked = null;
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

  const wx = weatherAt(state.weatherRaw, stop);
  const { services, focus } = analyse(state.services, state.distM, wx, Date.now(), state.tracked);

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
    h('strong', {}, wx.raining ? `Raining now (${wx.rainMm} mm in last 5 min)` : wx.forecastRain ? 'Rain on the way' : 'Weather'),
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
  box.className = 'focus';
  patch(box, 
    h('h3', {}, `Bus ${service.no} in ${etaLabel(bus.etaSec)}: ${a.headline}`),
    h('p', {}, a.detail),
    state.tracked ? h('p', { class: 'muted' }, `Tracking bus ${state.tracked} only. Tap its card again to track all.`) : null,
  );
}

function renderServices(services, focus) {
  const box = $('services');
  patch(box, ...services.map((s) => {
    const tracked = state.tracked === s.no;
    const toggle = () => { state.tracked = tracked ? null : s.no; render(); };
    return h('div', {
      class: `card${tracked ? ' tracked' : ''}`, role: 'button', tabindex: 0,
      'aria-pressed': String(tracked), onclick: toggle,
      onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); } },
    },
      h('div', { class: 'card-head' },
        h('span', { class: 'badge' }, s.no),
        h('span', { class: 'op' }, s.operator),
        h('span', { class: 'track' }, tracked ? 'Tracking' : 'Tap to track')),
      s.buses.length
        ? s.buses.map((b, i) => busRow(b, i, focus && focus.bus === b))
        : h('p', { class: 'empty' }, 'Not in operation'));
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
  return h('div', { class: `bus${i > 0 ? ' later' : ''}` },
    h('div', { class: `eta${b.etaSec <= 120 ? ' soon' : ''}` }, etaLabel(b.etaSec)),
    h('div', {},
      h('span', { class: `chip ${a.level}` }, a.headline), isFocus ? ' ← your bus' : '',
      h('div', { class: 'tags' }, tags)),
    i < 2 ? h('div', { class: 'detail' }, a.detail) : null);
}

function renderNews(focus) {
  const box = $('news');
  if (!focus) { box.hidden = true; return; }

  const spare = focus.bus.advice.spare;
  if (spare < NEWS_MIN_SPARE) {
    box.hidden = false;
    patch(box, h('p', { class: 'note' }, `Only ~${fmtMin(Math.max(0, spare))} to spare, so no news. Keep your eyes on the bus!`));
    return;
  }

  box.hidden = false;
  if (state.news == null && !state.newsLoading) {
    state.newsLoading = true;
    fetchNews().then((n) => { state.news = n; }).catch(() => { state.news = []; })
      .finally(() => { state.newsLoading = false; render(); });
  }
  const head = h('h3', {}, `You have ~${fmtMin(spare)} to spare. Trending now`);
  if (!state.news) { patch(box, head, h('p', { class: 'note' }, state.newsLoading ? 'Loading headlines...' : 'Headlines unavailable right now.')); return; }
  if (!state.news.length) { patch(box, head, h('p', { class: 'note' }, 'Headlines unavailable right now.')); return; }

  // rough reading budget: about 30s a headline
  const count = Math.max(2, Math.min(state.news.length, Math.floor(spare / 30)));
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
