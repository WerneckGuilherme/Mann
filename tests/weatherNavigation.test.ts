import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeWindyForecast } from '../backend/src/services/windy.service.ts';
import { fetchLiveWeather } from '../backend/src/services/weather.service.ts';
import { getNavigationContext } from '../frontend/src/game/navigationContext.ts';
import { formatManeuverInstruction } from '../frontend/src/game/navigationInstructions.ts';
import type { Route } from '../frontend/src/types/route.ts';

const windyResponse = (now: number) => ({
  ts: [now - 60_000, now + 3_600_000],
  units: { 'temp-surface': 'K', 'past3hprecip-surface': 'm', 'past3hsnowprecip-surface': 'm',
    'rh-surface': '', 'wind_u-surface': 'm*s-1', 'gust-surface': 'm*s-1' },
  'temp-surface': [283.15, 290.15], 'past3hprecip-surface': [0.012, 0],
  'past3hsnowprecip-surface': [0, 0], 'rh-surface': [0.8, 0.4],
  'lclouds-surface': [0.5, 0], 'mclouds-surface': [0.3, 0], 'hclouds-surface': [0.2, 0],
  'wind_u-surface': [3, 0], 'wind_v-surface': [4, 0], 'gust-surface': [7, 0],
});

test('Windy forecast uses the nearest time and converts Kelvin and meters of rain', () => {
  const now = Date.now();
  const weather = normalizeWindyForecast(windyResponse(now), 64.3128, -22.0913, now);
  assert.equal(weather.source, 'windy');
  assert.equal(weather.dataKind, 'forecast');
  assert.ok(Math.abs(weather.temperatureC - 10) < 0.001);
  assert.equal(weather.precipitationMm, 12);
  assert.equal(weather.rainLevel, 'heavy');
  assert.equal(weather.humidityPercent, 80);
  assert.equal(weather.windSpeedKmh, 18);
  assert.equal(weather.precipitationPeriodHours, 3);
});

test('Windy precipitation distinguishes dry, rainy, and very rainy conditions', () => {
  const now = Date.now();
  for (const [meters, level] of [[0, 'dry'], [0.002, 'rain'], [0.012, 'heavy']] as const) {
    const response = windyResponse(now);
    response['past3hprecip-surface'][0] = meters;
    assert.equal(normalizeWindyForecast(response, 64.3128, -22.0913, now).rainLevel, level);
  }
});

test('weather endpoint selects Windy with a server side key and keeps Open-Meteo as fallback', async () => {
  const originalFetch = globalThis.fetch;
  const previousKey = process.env.WINDY_POINT_FORECAST_KEY;
  const previousEnabled = process.env.WINDY_POINT_FORECAST_ENABLED;
  const requested: string[] = [];
  try {
    process.env.WINDY_POINT_FORECAST_KEY = 'unit-test-key';
    globalThis.fetch = async (input, options) => {
      requested.push(String(input));
      if (String(input).includes('api.windy.com')) {
        const body = JSON.parse(String(options?.body));
        assert.equal(body.key, 'unit-test-key');
        assert.equal(body.model, 'gfs');
        return new Response(JSON.stringify(windyResponse(Date.now())), { status: 200 });
      }
      throw new Error('Unexpected weather provider');
    };
    const windy = await fetchLiveWeather(64.3128, -22.0913);
    assert.equal(windy.source, 'windy');
    assert.equal(requested.length, 1);

    delete process.env.WINDY_POINT_FORECAST_KEY;
    globalThis.fetch = async input => {
      requested.push(String(input));
      return new Response(JSON.stringify({ latitude: 40, longitude: -70, current: {
        time: '2026-10-29T12:00', temperature_2m: 14, relative_humidity_2m: 70,
        precipitation: 6, rain: 6, weather_code: 65, wind_speed_10m: 10,
      } }), { status: 200 });
    };
    const fallback = await fetchLiveWeather(40, -70);
    assert.equal(fallback.source, 'open-meteo');
    assert.equal(fallback.rainLevel, 'heavy');
    assert.ok(requested[1].includes('api.open-meteo.com'));

    process.env.WINDY_POINT_FORECAST_KEY = 'unit-test-key';
    process.env.WINDY_POINT_FORECAST_ENABLED = 'false';
    const testingKeyFallback = await fetchLiveWeather(41, -70);
    assert.equal(testingKeyFallback.source, 'open-meteo');
    assert.ok(requested[2].includes('api.open-meteo.com'));
  } finally {
    globalThis.fetch = originalFetch;
    if (previousKey === undefined) delete process.env.WINDY_POINT_FORECAST_KEY;
    else process.env.WINDY_POINT_FORECAST_KEY = previousKey;
    if (previousEnabled === undefined) delete process.env.WINDY_POINT_FORECAST_ENABLED;
    else process.env.WINDY_POINT_FORECAST_ENABLED = previousEnabled;
  }
});

test('trip navigation follows maneuvers and updates the current city', () => {
  const route: Route = {
    coordinates: [{ latitude: 0, longitude: 0 }, { latitude: 0, longitude: 0.01 }], distanceMeters: 1000,
    navigationSegments: [
      { startDistanceMeters: 0, endDistanceMeters: 500, roadName: 'Rua Cássia' },
      { startDistanceMeters: 500, endDistanceMeters: 1000, roadName: 'Avenida Francisco Sá' },
    ],
    maneuvers: [{ routeDistanceMeters: 500, distanceFromPreviousMeters: 500, type: 'turn', modifier: 'right', roadName: 'Avenida Francisco Sá' }],
    locationSamples: [
      { distanceMeters: 0, location: { city: 'Belo Horizonte', region: 'Minas Gerais', country: 'Brasil' } },
      { distanceMeters: 500, location: { city: 'Contagem', region: 'Minas Gerais', country: 'Brasil' } },
    ],
  };
  const before = getNavigationContext(route, 424, 'urban');
  assert.equal(before.currentLocation?.city, 'Belo Horizonte');
  assert.equal(before.currentRoad, 'Rua Cássia');
  assert.equal(before.distanceToManeuverMeters, 76);
  assert.equal(formatManeuverInstruction(before.nextManeuver!, 'pt-BR'), 'Vire à direita na Avenida Francisco Sá');
  assert.equal(getNavigationContext(route, 495, 'urban').distanceToManeuverMeters, 5);
  assert.equal(getNavigationContext(route, 500, 'urban').distanceToManeuverMeters, 0);
  assert.equal(getNavigationContext(route, 700, 'urban').currentLocation?.city, 'Contagem');
});
