import { bearingBetweenCoordinates, distanceBetweenCoordinates, interpolateCoordinates } from '../utils/geo.ts';
import type { Coordinate, Route, RouteProgress } from '../types/route.ts';

type RouteMetrics = { cumulative: number[]; bearings: number[]; total: number };
const metricsCache = new WeakMap<Coordinate[], RouteMetrics>();

function metricsFor(coordinates: Coordinate[]): RouteMetrics {
  const cached = metricsCache.get(coordinates);
  if (cached) return cached;
  const cumulative = [0];
  const bearings: number[] = [];
  for (let index = 0; index < coordinates.length - 1; index++) {
    cumulative.push(cumulative[index] + distanceBetweenCoordinates(coordinates[index], coordinates[index + 1]));
    bearings.push(bearingBetweenCoordinates(coordinates[index], coordinates[index + 1]));
  }
  const metrics = { cumulative, bearings, total: cumulative[cumulative.length - 1] };
  metricsCache.set(coordinates, metrics);
  return metrics;
}

export function getRouteDistance(route: Route): number { return metricsFor(route.coordinates).total; }

export function getRouteProgress(route: Route, traveledDistance: number): RouteProgress {
  const coordinates = route.coordinates;
  if (coordinates.length < 2) throw new Error('A route needs at least two coordinates.');
  const { cumulative, bearings, total } = metricsFor(coordinates);
  const distance = Math.max(0, Math.min(traveledDistance, total));
  let low = 0, high = coordinates.length - 2;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (cumulative[middle + 1] < distance) low = middle + 1;
    else high = middle;
  }
  const segmentIndex = low;
  const start = coordinates[segmentIndex], end = coordinates[segmentIndex + 1];
  const before = cumulative[segmentIndex], length = cumulative[segmentIndex + 1] - before;
  return {
    position: interpolateCoordinates(start, end, length === 0 ? 1 : (distance - before) / length),
    segmentIndex, traveledDistance: distance, remainingDistance: total - distance,
    progress: total === 0 ? 1 : distance / total, bearing: bearings[segmentIndex],
  };
}
