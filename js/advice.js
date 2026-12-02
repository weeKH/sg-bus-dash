// The "should I run?" brain. Pure functions, no DOM, no network.
// Aiyoh, edge cases everywhere, bus already here, bus never come, rain also must think... so troublesome!

import { haversine } from './geo.js';

export const SPEED = { stroll: 1.1, brisk: 1.5, run: 2.7 }; // metres per second
export const DETOUR = 1.25; // straight-line -> real walking path (crossings, linkways)
export const NEWS_MIN_SPARE = 240; // seconds of spare time before we bother showing news

/** Straight-line metres -> estimated walking-path metres, rounded to 10 */
export const pathDistance = (straight) => Math.round((straight * DETOUR) / 10) * 10;

export const walkSeconds = (distM, mode) => Math.round(distM / SPEED[mode]);

/**
 * Summarise weather at a stop from the raw feed.
 * Rainfall = max reading among stations within 2.5 km (fallback: nearest station).
 */
export function weatherAt(raw, stop) {
  if (!raw) return null;
  const byDist = (list) =>
    list.map((x) => ({ ...x, d: haversine(stop, x) })).sort((a, b) => a.d - b.d);

  const area = byDist(raw.areas)[0];
  const stations = byDist(raw.stations);
  const close = stations.filter((s) => s.d <= 2500);
  const rainMm = close.length ? Math.max(...close.map((s) => s.mm)) : (stations[0]?.mm ?? 0);

  const forecast = area?.forecast ?? 'Unavailable';
  const forecastRain = /rain|shower|thunder/i.test(forecast);
  const thunder = /thunder/i.test(forecast);
  const raining = rainMm > 0;
  const heavy = rainMm >= 1.5 || /heavy/i.test(forecast);

  return { area: area?.name, forecast, rainMm, raining, forecastRain, thunder, heavy, validTo: raw.validTo };
}

export const WEATHER_PREVIEWS = {
  live: 'Live weather',
  forecast: 'Rain forecast (not raining yet)',
  light: 'Light rain',
  heavy: 'Heavy rain',
  thunder: 'Thunderstorm',
};

/** Override the live weather with a fake scenario, so the rain advice can be seen on a dry day. */
export function simulateWeather(wx, mode) {
  if (!wx || !mode || mode === 'live') return wx;
  const base = { ...wx, raining: false, forecastRain: false, heavy: false, thunder: false, rainMm: 0 };
  switch (mode) {
    case 'forecast': return { ...base, forecastRain: true, forecast: 'Passing Showers' };
    case 'light': return { ...base, raining: true, forecastRain: true, rainMm: 0.6, forecast: 'Light Rain' };
    case 'heavy': return { ...base, raining: true, forecastRain: true, heavy: true, rainMm: 3, forecast: 'Heavy Rain' };
    case 'thunder': return { ...base, raining: true, forecastRain: true, heavy: true, thunder: true, rainMm: 3, forecast: 'Heavy Thundery Showers' };
    default: return wx;
  }
}

/**
 * Should the user run, walk briskly or stroll to catch a bus `etaSec` away
 * from a stop `distM` (walking metres) away?
 */
export function assess(etaSec, distM, wx) {
  const eta = Math.max(0, etaSec);
  const t = {
    stroll: walkSeconds(distM, 'stroll'),
    brisk: walkSeconds(distM, 'brisk'),
    run: walkSeconds(distM, 'run'),
  };
  const wet = !!(wx && (wx.raining || wx.forecastRain));
  const slippery = !!(wx && wx.raining);

  if (distM <= 30) {
    return { level: 'here', spare: eta, t, headline: "You're at the stop", detail: eta <= 60 ? 'Bus is arriving, get ready to board.' : 'Wait at the stop.' };
  }

  let level, spare;
  if (eta - t.stroll >= 45) { level = 'stroll'; spare = eta - t.stroll; }
  else if (eta - t.brisk >= 20) { level = 'brisk'; spare = eta - t.brisk; }
  else if (eta - t.run >= 10) { level = 'run'; spare = eta - t.run; }
  else { level = 'miss'; spare = eta - t.run; }

  const headline = {
    stroll: 'Stroll, you have time',
    brisk: 'Walk briskly',
    run: 'Run for it!',
    miss: 'Too late, catch the next one',
  }[level];

  let detail = {
    stroll: `Walk takes ~${fmtMin(t.stroll)} at a relaxed pace; leave in ${fmtMin(spare)}.`,
    brisk: `Needs ~${fmtMin(t.brisk)} at a brisk pace. Don't dawdle.`,
    run: `Only makes it if you run (~${fmtMin(t.run)}). Cutting it fine.`,
    miss: `Even running takes ~${fmtMin(t.run)}. This one's gone.`,
  }[level];

  if (wet) {
    if (level === 'stroll') detail += ' Use covered walkways where you can.';
    if (level === 'run' && slippery) detail += ' Wet floors, take care, or just wait for the next bus.';
    if (level === 'run' && wx.heavy) detail = 'Heavy rain: running is risky. Safer to take the next bus.';
  }
  return { level, spare, t, headline, detail };
}

/**
 * Give every bus an assessment and choose the "focus" bus: the soonest one
 * you can actually catch (optionally restricted to one service).
 */
export function analyse(services, distM, wx, now = Date.now(), trackedNo = null) {
  const annotated = services.map((s) => ({
    ...s,
    buses: s.buses.map((b) => {
      const etaSec = Math.round((b.at - now) / 1000);
      return { ...b, etaSec, advice: assess(etaSec, distM, wx) };
    }),
  }));

  let focus = null;
  for (const s of annotated) {
    if (trackedNo && s.no !== trackedNo) continue;
    for (const b of s.buses) {
      if (b.advice.level === 'miss') continue;
      if (!focus || b.at < focus.bus.at) focus = { service: s, bus: b };
      break; // first catchable bus of this service is enough
    }
  }
  return { services: annotated, focus };
}

/** Headline tip for the weather situation, tied to the focus bus when there is one */
export function weatherTip(wx, focus, distM) {
  if (!wx) return null;
  const spare = focus?.bus.advice.spare ?? 0;
  const walkMin = focus ? Math.round(focus.bus.advice.t.stroll / 60) : 0;

  if (wx.thunder && wx.raining) {
    return { tone: 'bad', text: 'Thunderstorm overhead. Stay under cover, avoid open fields and trees, and only head to the stop when the bus is close.' };
  }
  if (wx.heavy && wx.raining) {
    return { tone: 'bad', text: spare > 180 && distM > 80
      ? `Heavy rain right now. Wait indoors and leave about ${Math.max(1, Math.round((spare - 60) / 60))} min from now, no point getting soaked at the stop.`
      : 'Heavy rain right now. Take an umbrella, use covered walkways where you can, and do not run on wet floors.' };
  }
  if (wx.raining) {
    return { tone: 'warn', text: spare > 120 && distM > 80
      ? `It's raining near this stop. Bring an umbrella and use covered walkways where you can (~${walkMin} min walk). You have time, so no need to rush on wet ground.`
      : "It's raining near this stop. Bring an umbrella and mind the slippery floors." };
  }
  if (wx.forecastRain) {
    return { tone: 'warn', text: `${wx.forecast} forecast for ${wx.area} in the next 2 hours. Not raining yet at the stop, but pack an umbrella.` };
  }
  return { tone: 'ok', text: `${wx.forecast} in ${wx.area}. No rain detected near the stop.` };
}

export function fmtMin(sec) {
  if (sec < 60) return `${Math.max(0, Math.round(sec))}s`;
  const m = Math.round(sec / 60);
  return `${m} min`;
}

/** ETA label for the big number */
export function etaLabel(sec) {
  if (sec <= 45) return 'Arr';
  return `${Math.max(1, Math.round(sec / 60))} min`;
}
