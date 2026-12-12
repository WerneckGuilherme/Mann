import type { Coordinate, Route } from '../types/route.ts';
import { roadCollisionWidthPixelsAtZoom0, type RoadWay } from './freeDrive.ts';
import { distanceBetweenCoordinates } from '../utils/geo.ts';

type Point = { x: number; y: number };
const R = 6_371_000;
const RAD = Math.PI / 180;
const CELL = 50;
const key = (x: number, y: number) => `${x}:${y}`;

export type JourneyPath = {
  points: Point[];
  lengths: number[];
  totalMeters: number;
  cells: Map<string, number[]>;
  origin: Coordinate;
  latitudeScale: number;
};

function project(path: JourneyPath, point: Coordinate): Point {
  return { x: (point.longitude - path.origin.longitude) * path.latitudeScale, y: (point.latitude - path.origin.latitude) * R * RAD };
}
function segmentProjection(point: Point, a: Point, b: Point) {
  const dx = b.x - a.x, dy = b.y - a.y;
  const lengthSquared = dx * dx + dy * dy;
  const fraction = lengthSquared ? Math.max(0, Math.min(1, ((point.x - a.x) * dx + (point.y - a.y) * dy) / lengthSquared)) : 0;
  return { distance: Math.hypot(point.x - a.x - fraction * dx, point.y - a.y - fraction * dy), fraction };
}

export function buildJourneyPath(route: Route): JourneyPath {
  const origin = route.coordinates[0];
  const path: JourneyPath = { points: [], lengths: [0], totalMeters: 0, cells: new Map(), origin,
    latitudeScale: R * RAD * Math.cos(origin.latitude * RAD) };
  path.points = route.coordinates.map(point => project(path, point));
  for (let index = 0; index < path.points.length - 1; index++) {
    const a = path.points[index], b = path.points[index + 1];
    path.totalMeters += distanceBetweenCoordinates(route.coordinates[index], route.coordinates[index + 1]);
    path.lengths.push(path.totalMeters);
    for (let x = Math.floor((Math.min(a.x, b.x) - 12) / CELL); x <= Math.floor((Math.max(a.x, b.x) + 12) / CELL); x++)
      for (let y = Math.floor((Math.min(a.y, b.y) - 12) / CELL); y <= Math.floor((Math.max(a.y, b.y) + 12) / CELL); y++) {
        const cell = key(x, y), items = path.cells.get(cell) ?? [];
        items.push(index); path.cells.set(cell, items);
      }
  }
  return path;
}

export function locateOnJourney(path: JourneyPath, position: Coordinate) {
  const point = project(path, position);
  const candidates = path.cells.get(key(Math.floor(point.x / CELL), Math.floor(point.y / CELL))) ?? [];
  let nearest = { distanceMeters: Infinity, traveledMeters: 0 };
  for (const index of candidates) {
    const projected = segmentProjection(point, path.points[index], path.points[index + 1]);
    if (projected.distance < nearest.distanceMeters) nearest = {
      distanceMeters: projected.distance,
      traveledMeters: path.lengths[index] + (path.lengths[index + 1] - path.lengths[index]) * projected.fraction,
    };
  }
  return nearest;
}

export function roadSegmentOnJourney(path: JourneyPath | null, a: [number, number], b: [number, number]): boolean {
  if (!path) return false;
  const start = project(path, { longitude: a[0], latitude: a[1] });
  const end = project(path, { longitude: b[0], latitude: b[1] });
  const midpoint = { x: (start.x + end.x) / 2, y: (start.y + end.y) / 2 };
  const candidates = path.cells.get(key(Math.floor(midpoint.x / CELL), Math.floor(midpoint.y / CELL))) ?? [];
  const roadLength = Math.hypot(end.x - start.x, end.y - start.y);
  return candidates.some(index => {
    const routeA = path.points[index], routeB = path.points[index + 1];
    const routeLength = Math.hypot(routeB.x - routeA.x, routeB.y - routeA.y);
    if (!roadLength || !routeLength) return false;
    const alignment = Math.abs(((end.x - start.x) * (routeB.x - routeA.x) + (end.y - start.y) * (routeB.y - routeA.y)) / (roadLength * routeLength));
    return alignment > 0.78 && segmentProjection(midpoint, routeA, routeB).distance <= 9;
  });
}

export function guidedRoadData(roads: RoadWay[], path: JourneyPath | null) {
  if (!path) return { type: 'FeatureCollection' as const, features: roads.map(road => ({
    type: 'Feature' as const,
    properties: { guide: false, collisionWidthPixelsAtZoom0: roadCollisionWidthPixelsAtZoom0(road, road.coordinates[Math.floor(road.coordinates.length / 2)][1]) },
    geometry: { type: 'LineString' as const, coordinates: road.coordinates },
  })) };
  return { type: 'FeatureCollection' as const, features: roads.flatMap(road => {
    const features = [];
    for (let index = 1; index < road.coordinates.length; index++) features.push({
      type: 'Feature' as const,
      properties: { guide: roadSegmentOnJourney(path, road.coordinates[index - 1], road.coordinates[index]),
        collisionWidthPixelsAtZoom0: roadCollisionWidthPixelsAtZoom0(road, (road.coordinates[index - 1][1] + road.coordinates[index][1]) / 2) },
      geometry: { type: 'LineString' as const, coordinates: [road.coordinates[index - 1], road.coordinates[index]] },
    });
    return features;
  }) };
}
