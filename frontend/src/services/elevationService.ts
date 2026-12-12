import type { Coordinate, ElevationSample, Route } from '../types/route.ts';
import { distanceBetweenCoordinates, interpolateCoordinates } from '../utils/geo.ts';

type Point = { coordinate: Coordinate; distanceMeters: number };

function sampleRoute(route: Route): Point[] {
  const coordinates = route.coordinates;
  const cumulative = [0];
  for (let index = 1; index < coordinates.length; index++) {
    cumulative.push(cumulative[index - 1] + distanceBetweenCoordinates(coordinates[index - 1], coordinates[index]));
  }
  const total = cumulative[cumulative.length - 1];
  if (!Number.isFinite(total) || total <= 0) return [];
  const count = Math.min(1000, Math.max(2, Math.ceil(total / 200) + 1));
  const points: Point[] = [];
  let segment = 0;
  for (let index = 0; index < count; index++) {
    const distanceMeters = total * index / (count - 1);
    while (segment < cumulative.length - 2 && cumulative[segment + 1] < distanceMeters) segment++;
    const span = cumulative[segment + 1] - cumulative[segment];
    const fraction = span > 0 ? (distanceMeters - cumulative[segment]) / span : 0;
    points.push({ coordinate: interpolateCoordinates(coordinates[segment], coordinates[segment + 1], fraction), distanceMeters });
  }
  return points;
}

async function fetchBatch(points: Point[], signal?: AbortSignal): Promise<Array<number | null>> {
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), 8_000);
  const abort = () => controller.abort();
  signal?.addEventListener('abort', abort, { once: true });
  try {
    const p = new URLSearchParams({ points: points.map(({ coordinate }) => `${coordinate.latitude},${coordinate.longitude}`).join(';') });
    const response = await fetch('/api/elevation?' + p, { signal: controller.signal });
    if (!response.ok) return points.map(() => null);
    const body = await response.json() as { elevation?: unknown };
    if (!Array.isArray(body.elevation) || body.elevation.length !== points.length) return points.map(() => null);
    return body.elevation.map(value => typeof value === 'number' && Number.isFinite(value) ? value : null);
  } catch (error) {
    if (signal?.aborted) throw error;
    return points.map(() => null);
  } finally {
    window.clearTimeout(timeout);
    signal?.removeEventListener('abort', abort);
  }
}

export async function fetchElevationsAt(coordinates: Coordinate[], signal?: AbortSignal): Promise<Array<number | null>> {
  if (!coordinates.length || coordinates.length > 100) return [];
  const points = coordinates.map(coordinate => ({ coordinate, distanceMeters: 0 }));
  return fetchBatch(points, signal);
}

export async function fetchRouteElevationProfile(route: Route, signal?: AbortSignal): Promise<ElevationSample[]> {
  const points = sampleRoute(route);
  if (points.length < 2) return [];
  const batches: Array<Array<number | null>> = [];
  for (let index = 0; index < points.length; index += 100) {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    batches.push(await fetchBatch(points.slice(index, index + 100), signal));
  }
  if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
  return points.flatMap((point, index) => {
    const elevationMeters = batches[Math.floor(index / 100)]?.[index % 100];
    return typeof elevationMeters === 'number' ? [{ distanceMeters: point.distanceMeters, elevationMeters }] : [];
  });
}
