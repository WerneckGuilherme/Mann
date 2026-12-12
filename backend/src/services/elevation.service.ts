import { readJsonBounded } from '../infrastructure/response.js';
import { BoundedCache } from '../infrastructure/cache.js';
import { externalSlots } from '../infrastructure/external.js';
export type ElevationPoint = { latitude: number; longitude: number };

const cache = new BoundedCache<number | null>(4096, 512 * 1024, 24 * 60 * 60_000);
export async function fetchElevations(points: ElevationPoint[]): Promise<Array<number | null>> {
  const keys = points.map(point => point.latitude.toFixed(4) + ',' + point.longitude.toFixed(4));
  const result = keys.map(key => cache.get(key));
  const missing = points.map((point,index) => ({point,index})).filter(({index}) => result[index] === undefined);
  if (missing.length) {
    const values = await externalSlots.run(() => requestElevations(missing.map(item => item.point)));
    missing.forEach(({index}, offset) => { result[index] = values[offset]; cache.set(keys[index], values[offset]); });
  }
  return result.map(value => value ?? null);
}
async function requestElevations(points: ElevationPoint[]): Promise<Array<number | null>> {
  const latitude = points.map(point => point.latitude).join(',');
  const longitude = points.map(point => point.longitude).join(',');
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8_000);
  try {
    const url = `https://api.open-meteo.com/v1/elevation?latitude=${latitude}&longitude=${longitude}`;
    const response = await fetch(url, { signal: controller.signal, headers: { 'user-agent': 'Project Mann driving simulator' } });
    if (!response.ok) throw new Error(`Elevation service returned HTTP ${response.status}.`);
    const body = await readJsonBounded<{ elevation?: unknown }>(response, 64 * 1024);
    if (!Array.isArray(body.elevation) || body.elevation.length !== points.length) throw new Error('Elevation service returned an incomplete profile.');
    return body.elevation.map(value => typeof value === 'number' && Number.isFinite(value) ? value : null);
  } finally {
    clearTimeout(timeout);
  }
}
