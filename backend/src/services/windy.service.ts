import { readJsonBounded } from '../infrastructure/response.js';
import type { LiveWeather } from './weather.service.js';

type WindyResponse = { ts?: unknown; units?: Record<string, unknown>; [key: string]: unknown };
const numberAt = (value: unknown, index: number) => Array.isArray(value) && typeof value[index] === 'number' && Number.isFinite(value[index]) ? value[index] as number : null;
const unitsFor = (response: WindyResponse, key: string) => response.units?.[key];
const percent = (value: number | null, unit: unknown) => value === null ? 0 : unit === '%' ? value : value <= 1 ? value * 100 : value;
const waterMillimeters = (value: number | null, unit: unknown) => value === null ? 0 : value * (unit === 'm' ? 1000 : 1);
const kilometersPerHour = (value: number | null, unit: unknown) => value === null ? 0 : value * (unit === 'm*s-1' || unit === 'm/s' ? 3.6 : 1);

export function normalizeWindyForecast(response: WindyResponse, latitude: number, longitude: number, now = Date.now()): LiveWeather {
  if (!Array.isArray(response.ts) || !response.ts.length || !response.ts.every(value => typeof value === 'number' && Number.isFinite(value))) throw new Error('Windy returned invalid forecast timestamps.');
  const timestamps = response.ts as number[];
  let index = 0;
  for (let item = 1; item < timestamps.length; item++) if (Math.abs(timestamps[item] - now) < Math.abs(timestamps[index] - now)) index = item;
  if (Math.abs(timestamps[index] - now) > 6 * 60 * 60 * 1000) throw new Error('Windy returned no near-term forecast.');
  const temperature = numberAt(response['temp-surface'], index);
  const precipitation = numberAt(response['past3hprecip-surface'], index);
  const humidity = numberAt(response['rh-surface'], index);
  const windU = numberAt(response['wind_u-surface'], index), windV = numberAt(response['wind_v-surface'], index);
  const temperatureUnit = unitsFor(response, 'temp-surface'), precipitationUnit = unitsFor(response, 'past3hprecip-surface');
  if (temperature === null || precipitation === null || humidity === null || windU === null || windV === null) throw new Error('Windy returned incomplete weather for this location.');
  if (!['K', 'C', '°C'].includes(String(temperatureUnit)) || !['m', 'mm', 'kg*m-2'].includes(String(precipitationUnit))) throw new Error('Windy returned unsupported weather units.');
  const temperatureC = temperatureUnit === 'K' ? temperature - 273.15 : temperature;
  const precipitationMm = waterMillimeters(precipitation, precipitationUnit);
  const snowMm = waterMillimeters(numberAt(response['past3hsnowprecip-surface'], index), unitsFor(response, 'past3hsnowprecip-surface'));
  const rainMm = Math.max(0, precipitationMm - snowMm);
  const rainLevel = snowMm >= 0.3 ? 'snow' : rainMm >= 10 ? 'heavy' : rainMm >= 0.3 ? 'rain' : 'dry';
  const cloudCoverPercent = Math.max(...['lclouds-surface', 'mclouds-surface', 'hclouds-surface']
    .map(key => percent(numberAt(response[key], index), unitsFor(response, key))));
  const windSpeedKmh = kilometersPerHour(Math.hypot(windU, windV), unitsFor(response, 'wind_u-surface'));
  return {
    latitude, longitude, observedAt: new Date(timestamps[index]).toISOString(), temperatureC,
    humidityPercent: percent(humidity, unitsFor(response, 'rh-surface')),
    precipitationMm, rainMm, cloudCoverPercent, windSpeedKmh,
    windDirectionDegrees: (Math.atan2(-windU, -windV) * 180 / Math.PI + 360) % 360,
    windGustKmh: kilometersPerHour(numberAt(response['gust-surface'], index), unitsFor(response, 'gust-surface')),
    condition: rainLevel === 'snow' ? 'snow' : rainLevel === 'dry' ? cloudCoverPercent >= 50 ? 'cloudy' : 'clear' : 'rain',
    rainLevel, source: 'windy', dataKind: 'forecast', precipitationPeriodHours: 3,
  };
}

export async function fetchWindyWeather(latitude: number, longitude: number, key: string): Promise<LiveWeather> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 12_000);
  try {
    const response = await fetch('https://api.windy.com/api/point-forecast/v2', {
      method: 'POST', headers: { accept: 'application/json', 'content-type': 'application/json' }, signal: controller.signal,
      body: JSON.stringify({ lat: latitude, lon: longitude, model: 'gfs',
        parameters: ['temp', 'precip', 'snowPrecip', 'rh', 'lclouds', 'mclouds', 'hclouds', 'wind', 'windGust'],
        levels: ['surface'], key }),
    });
    if (!response.ok) throw new Error(`Windy returned HTTP ${response.status}.`);
    return normalizeWindyForecast(await readJsonBounded<WindyResponse>(response, 256 * 1024), latitude, longitude);
  } finally { clearTimeout(timeout); }
}
