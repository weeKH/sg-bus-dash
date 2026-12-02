import test from 'node:test';
import assert from 'node:assert/strict';
import { assess, analyse, weatherAt, weatherTip, pathDistance } from '../js/advice.js';

const dry = { raining: false, forecastRain: false, heavy: false, thunder: false, forecast: 'Fair', area: 'Bedok' };
const rain = { ...dry, raining: true, forecastRain: true, rainMm: 0.8, forecast: 'Light Rain' };
const heavy = { ...rain, heavy: true, rainMm: 3 };

test('plenty of time -> stroll', () => assert.equal(assess(600, 300, dry).level, 'stroll'));
test('tight -> brisk', () => assert.equal(assess(230, 300, dry).level, 'brisk')); // stroll 273s, brisk 200s
test('very tight -> run', () => assert.equal(assess(130, 300, dry).level, 'run')); // run 111s
test('impossible -> miss', () => assert.equal(assess(60, 300, dry).level, 'miss'));
test('at the stop never "miss"', () => assert.equal(assess(5, 10, dry).level, 'here'));
test('negative eta is clamped', () => assert.equal(assess(-20, 200, dry).level, 'miss'));

test('rain adds a warning to run advice', () => {
  assert.match(assess(130, 300, rain).detail, /Wet floors/);
  assert.match(assess(130, 300, heavy).detail, /Heavy rain/);
});

test('analyse picks the soonest catchable bus', () => {
  const now = 1_000_000;
  const services = [
    { no: '10', buses: [{ at: now + 30_000 }, { at: now + 900_000 }] }, // first one missed, second ok
    { no: '20', buses: [{ at: now + 400_000 }] },
  ];
  const { focus } = analyse(services, 300, dry, now);
  assert.equal(focus.service.no, '20');
  assert.equal(analyse(services, 300, dry, now, '10').focus.bus.at, now + 900_000);
});

test('weatherAt reads nearest area + station rain', () => {
  const raw = {
    areas: [{ name: 'Bedok', lat: 1.32, lng: 103.92, forecast: 'Light Rain' }, { name: 'Tuas', lat: 1.3, lng: 103.6, forecast: 'Fair' }],
    stations: [{ id: 'S1', lat: 1.321, lng: 103.921, mm: 0.4 }, { id: 'S2', lat: 1.4, lng: 103.8, mm: 5 }],
    validTo: null,
  };
  const wx = weatherAt(raw, { lat: 1.32, lng: 103.92 });
  assert.equal(wx.area, 'Bedok');
  assert.equal(wx.rainMm, 0.4); // far station ignored
  assert.ok(wx.raining && wx.forecastRain);
});

test('weather tips cover dry / rain / thunder', () => {
  assert.equal(weatherTip(dry, null, 100).tone, 'ok');
  assert.equal(weatherTip(rain, null, 100).tone, 'warn');
  assert.equal(weatherTip({ ...heavy, thunder: true }, null, 100).tone, 'bad');
});

test('pathDistance adds a detour', () => assert.equal(pathDistance(100), 130));

test('simulateWeather: live passes through, scenarios override', async () => {
  const { simulateWeather } = await import('../js/advice.js');
  assert.equal(simulateWeather(dry, 'live'), dry);
  assert.equal(simulateWeather(null, 'heavy'), null);
  assert.ok(simulateWeather(dry, 'light').raining);
  assert.ok(simulateWeather(dry, 'heavy').heavy);
  assert.ok(simulateWeather(dry, 'thunder').thunder);
  const f = simulateWeather(dry, 'forecast');
  assert.ok(f.forecastRain && !f.raining);
  assert.equal(f.area, 'Bedok'); // keeps the real area name
});

test('rain advice no longer promises covered routes', () => {
  assert.doesNotMatch(weatherTip(rain, null, 100).text, /covered route/);
  assert.match(assess(600, 300, rain).detail, /where you can/);
});
