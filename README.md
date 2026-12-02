# Run or Stroll? SG Bus Timing

A static web app for Singapore commuters. Pick a bus stop, see live arrival times, and get advice on whether to **run, walk briskly or stroll** to catch each bus, adjusted for the weather. When you have time to spare, it shows trending headlines.

## Features

- **Find a stop** by 5-digit stop number, stop or road name, a place or landmark, or "Near me" (GPS).
- **Live arrivals** for every service (auto-refresh every 15 s), with crowd level, double-decker and wheelchair info.
- **Run / brisk / stroll advice** for each of the next buses, from your walking distance to the stop (from GPS or the searched place, or set it with the slider).
- **Weather-aware**: uses NEA's 2-hour forecast and live 5-minute rainfall near the stop to suggest umbrellas, covered routes, delaying your departure in heavy rain, or not running on wet floors.
- **News when you have time**: if the bus you can catch leaves you 4+ minutes to spare, the News tab flags it and shows Straits Times headlines (Hacker News as fallback).
- **Compact bus list**: one row per service showing the next two arrivals, colour-coded by run/stroll verdict. Tap a row for details. Filter by bus number, sort by number or soonest, and star your regular buses to pin them to the top (saved on your device).
- **Tabs**: Buses | News | Map. The News tab shows a "N min spare" badge when there's time to read.
- **Map**: your stop, your position with the walking line, nearby stops (tap one to switch), and live bus pins for buses that report GPS. The bus you should catch is highlighted. Leaflet loads only when you open the tab.
- Open a row and tap "Track only this bus" to focus on one service. Works in light and dark mode. `#83139` in the URL deep-links to a stop.

- **Preview weather advice**: a switch under the tabs fakes rain/thunder so you can see the rain advice on a dry day. It never changes real data.

## Data sources (all free, no API keys)

| Purpose | Source |
| --- | --- |
| Bus arrivals | [arrivelah2.busrouter.sg](https://arrivelah2.busrouter.sg) (a CORS-friendly mirror of LTA data) |
| Bus stop list | [data.busrouter.sg](https://data.busrouter.sg/v1/stops.min.json) |
| Weather | [data.gov.sg](https://data.gov.sg) real-time APIs: 2-hour forecast and rainfall |
| Map tiles | [OneMap](https://www.onemap.gov.sg) (Singapore Land Authority), OpenStreetMap as automatic fallback; [Leaflet](https://leafletjs.com) for rendering |
| Place search | [Photon](https://photon.komoot.io) (OpenStreetMap), Nominatim as backup |
| News | The Straits Times RSS via [rss2json](https://rss2json.com), else [Hacker News API](https://github.com/HackerNews/API) |

Everything runs in the browser, so it can be hosted on GitHub Pages as-is. The arrivals and stop-list endpoints are community-run, so if one goes away, change the URL in `js/api.js`.

## Walking-speed model

Stroll 1.1 m/s, brisk 1.5 m/s, run 2.7 m/s. Straight-line distance is multiplied by 1.25 to approximate the real path. See `js/advice.js` to tune.

## Run locally

ES modules need an HTTP server (opening the file directly won't work):

```
python -m http.server 8000
```

Then open <http://localhost:8000>. Run the logic tests with `node --test tests/`.

## Deploy to GitHub Pages

Repo Settings → Pages → Source: *Deploy from a branch* → `main` / root.

## Layout

```
index.html        page shell
css/style.css     styles (light + dark)
js/api.js         all network calls
js/map.js         Leaflet map tab (lazy-loaded)
js/geo.js         distance helpers
js/advice.js      run/stroll + weather logic (pure, unit-tested)
js/app.js         UI and state
tests/            node:test unit tests
```
