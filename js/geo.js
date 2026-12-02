// Small geo helpers. Pure functions, easy to test.

const R = 6371000; // earth radius, metres
const rad = (d) => (d * Math.PI) / 180;

export function haversine(a, b) {
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

/** n closest items to `origin`, each annotated with `dist` (straight-line metres) */
export function nearest(items, origin, n = 6) {
  return items
    .map((it) => ({ ...it, dist: haversine(origin, it) }))
    .sort((a, b) => a.dist - b.dist)
    .slice(0, n);
}

export function fmtDist(m) {
  return m < 1000 ? `${Math.round(m / 10) * 10} m` : `${(m / 1000).toFixed(1)} km`;
}
