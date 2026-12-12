import assert from 'node:assert/strict';
import test from 'node:test';
import { analyzeRoute } from '../frontend/src/game/routeAnalyzer.ts';
import { advanceSpeed, createSpeedEngineState, desiredSpeedKmh } from '../frontend/src/game/speedEngine.ts';
import { shortestTurn, smoothFollowPose } from '../frontend/src/game/followCamera.ts';
import { getVehicle } from '../frontend/src/types/vehicle.ts';
import { advanceSimulation, createSimulation, getTripAverageKmh } from '../frontend/src/game/simulation.ts';
import { getRouteDistance, getRouteProgress } from '../frontend/src/game/routeProgress.ts';
import { startGameLoop } from '../frontend/src/game/gameLoop.ts';
import { fetchDrivingRoute, normalizeOsrmRoute } from '../backend/src/services/osrm.service.ts';
import { fetchRoadLegalRoute } from '../backend/src/services/valhalla.service.ts';

const straight = analyzeRoute({ coordinates: [
  { latitude: 0, longitude: 0 }, { latitude: 0, longitude: 0.12 },
  { latitude: 0, longitude: 0.24 }, { latitude: 0, longitude: 0.36 },
] });
const bend = analyzeRoute({ coordinates: [
  { latitude: 0, longitude: 0 }, { latitude: 0, longitude: 0.04 },
  { latitude: 0, longitude: 0.135 }, { latitude: 0.135, longitude: 0.135 },
  { latitude: 0.27, longitude: 0.135 },
] });

test('a sharp bend triggers gradual braking before the vertex and acceleration after it', () => {
  const curve = bend.curves.find(item => item.turnDegrees > 80);
  assert.ok(curve);
  assert.ok(curve.speedKmh < 45);
  let distance = curve.distanceMeters - 500;
  let state = { ...createSpeedEngineState(), speedKmh: 120 };
  let speedAt200 = 0, speedAtCurve = 0, speedAfter100 = 0;
  for (let second = 0; second < 45; second++) {
    const advanced = advanceSpeed(state, {
      route: bend, distanceTraveled: distance, targetAverageKmh: 120,
      actualAverageKmh: 60, vehicle: getVehicle('car-3'), deltaSeconds: 1,
    });
    state = advanced.state;
    distance += advanced.distanceMeters;
    const ahead = curve.distanceMeters - distance;
    if (ahead > 180 && ahead < 210) speedAt200 = state.speedKmh;
    if (Math.abs(ahead) < 12) speedAtCurve = state.speedKmh;
    if (ahead < -90 && ahead > -120) speedAfter100 = state.speedKmh;
  }
  assert.ok(speedAt200 > speedAtCurve + 30, `200 m: ${speedAt200}, curve: ${speedAtCurve}`);
  assert.ok(speedAtCurve <= curve.speedKmh + 4, `curve: ${speedAtCurve}, cap: ${curve.speedKmh}`);
  assert.ok(speedAfter100 > speedAtCurve + 15, `after: ${speedAfter100}, curve: ${speedAtCurve}`);
});

test('acceleration ramps in gently while cruising near the selected average', () => {
  let state = createSpeedEngineState();
  let distance = 15000;
  let previousAcceleration = 0;
  for (let step = 0; step < 600; step++) {
    const advanced = advanceSpeed(state, {
      route: straight, distanceTraveled: distance, targetAverageKmh: 80,
      actualAverageKmh: 10, vehicle: getVehicle('car-3'), deltaSeconds: 0.1,
    });
    state = advanced.state;
    distance += advanced.distanceMeters;
    assert.ok(Math.abs(state.accelerationMetersPerSecondSquared - previousAcceleration) <= 0.121);
    assert.ok(state.accelerationMetersPerSecondSquared <= 1.65);
    assert.ok(state.speedKmh <= 84, `speed: ${state.speedKmh}`);
    previousAcceleration = state.accelerationMetersPerSecondSquared;
  }
  assert.ok(state.speedKmh > 75);
});

test('a named urban street is anticipated before leaving a highway', () => {
  const route = analyzeRoute({ coordinates: [0, 0.06, 0.12, 0.18, 0.24, 0.30, 0.36]
    .map(longitude => ({ latitude: 0, longitude })), profileSpeedsKmh: [110, 110, 110, 110, 110, 50],
    navigationSegments: [
      { startDistanceMeters: 0, endDistanceMeters: 33360, roadName: 'Rodovia BR-040', mode: 'driving' },
      { startDistanceMeters: 33360, endDistanceMeters: 40032, roadName: 'Rua Central', mode: 'driving' },
    ] });
  const transition = route.speedTransitions.at(-1);
  assert.ok(transition);
  let distance = transition.distanceMeters - 450;
  let state = { ...createSpeedEngineState(), speedKmh: 120 };
  while (distance < transition.distanceMeters) {
    const advanced = advanceSpeed(state, {
      route, distanceTraveled: distance, targetAverageKmh: 120,
      actualAverageKmh: 100, vehicle: getVehicle('car-3'), deltaSeconds: 0.5,
    });
    distance += advanced.distanceMeters;
    state = advanced.state;
  }
  assert.ok(state.speedKmh <= transition.speedKmh + 3);
});

test('camera stays on the car while easing wrapped bearings', () => {
  assert.equal(shortestTurn(350, 10), 20);
  assert.equal(shortestTurn(725, 10), 5);
  let pose = { longitude: -43.94, latitude: -19.92, bearing: 350, pitch: 48 };
  const target = { longitude: -43.939, latitude: -19.919, bearing: 10, pitch: 56 };
  pose = smoothFollowPose(pose, target, 1 / 60, 1);
  assert.equal(pose.longitude, target.longitude);
  assert.equal(pose.latitude, target.latitude);
  assert.ok(pose.bearing > 350 && pose.bearing < 370);
  for (let frame = 0; frame < 120; frame++) {
    const moving = { ...target, longitude: target.longitude + frame * 0.0001 };
    pose = smoothFollowPose(pose, moving, 1 / 60, 50);
    assert.equal(pose.longitude, moving.longitude);
  }
  for (let frame = 0; frame < 90; frame++) pose = smoothFollowPose(pose, target, 1 / 60, 1);
  assert.ok(Math.abs(shortestTurn(pose.bearing, target.bearing)) < 1);
});

test('route progress remains continuous across many geometry segments', () => {
  const coordinates = Array.from({ length: 5001 }, (_, index) => ({
    latitude: 0.000002 * Math.sin(index / 20), longitude: index * 0.00002,
  }));
  const route = { coordinates };
  const total = getRouteDistance(route);
  let previousLongitude = -Infinity;
  for (let index = 0; index <= 1000; index++) {
    const progress = getRouteProgress(route, total * index / 1000);
    assert.ok(progress.position.longitude >= previousLongitude);
    assert.ok(Math.abs(progress.progress - index / 1000) < 0.000001);
    previousLongitude = progress.position.longitude;
  }
});

test('at 1×, distance and reported average match the map during variable cruising', () => {
  const route = analyzeRoute({ coordinates: [
    { latitude: 0, longitude: 0 }, { latitude: 0, longitude: 0.12 },
  ], profileSpeedsKmh: [90] });
  let state = { ...createSimulation(72), running: true, speedEngine: { ...createSpeedEngineState(), speedKmh: 72 } };
  for (let second = 0; second < 60; second++) state = advanceSimulation(state, 1, route, getVehicle('car-2'), route.totalDistanceMeters);
  const progress = getRouteProgress({ coordinates: route.coordinates }, state.distanceTraveled);
  assert.ok(state.distanceTraveled > 1100 && state.distanceTraveled < 1250, `distance: ${state.distanceTraveled}`);
  assert.ok(Math.abs(progress.traveledDistance - state.distanceTraveled) < 0.01);
  assert.ok(Math.abs(getTripAverageKmh(state) - state.distanceTraveled / 60 * 3.6) < 0.01);
  assert.ok(Math.abs(state.simulationElapsedSeconds - 60) < 0.01);
});

test('fast-forward uses simulated time and trip arrival counts only time spent traveling', () => {
  const route = analyzeRoute({ coordinates: [
    { latitude: 0, longitude: 0 }, { latitude: 0, longitude: 0.02 },
  ], profileSpeedsKmh: [50] });
  const initial = { ...createSimulation(36), running: true, timeMultiplier: 5,
    speedEngine: { ...createSpeedEngineState(), speedKmh: 36 } };
  const accelerated = advanceSimulation(initial, 1, route, getVehicle('car-2'), route.totalDistanceMeters);
  assert.ok(accelerated.distanceTraveled > 40 && accelerated.distanceTraveled < 60);
  assert.ok(Math.abs(accelerated.simulationElapsedSeconds - 5) < 0.01);
  assert.ok(Math.abs(getTripAverageKmh(accelerated) - accelerated.distanceTraveled / 5 * 3.6) < 0.01);

  const nearEnd = { ...initial, timeMultiplier: 1, distanceTraveled: route.totalDistanceMeters - 5 };
  const arrived = advanceSimulation(nearEnd, 1, route, getVehicle('car-2'), route.totalDistanceMeters);
  assert.equal(arrived.running, false);
  assert.equal(arrived.distanceTraveled, route.totalDistanceMeters);
  assert.ok(arrived.simulationElapsedSeconds > 0.45 && arrived.simulationElapsedSeconds < 0.6,
    `arrival time: ${arrived.simulationElapsedSeconds}`);
});

test('resuming a suspended tab does not move the vehicle by the suspended time', () => {
  const originalDocument = globalThis.document;
  const originalWindow = globalThis.window;
  const originalRequest = globalThis.requestAnimationFrame;
  const originalCancel = globalThis.cancelAnimationFrame;
  const callbacks = new Map<number, FrameRequestCallback>();
  let nextId = 0;
  const listeners = new Map<string, () => void>();
  globalThis.document = { visibilityState: 'visible', addEventListener: (name: string, callback: () => void) => listeners.set(name, callback), removeEventListener: (name: string) => listeners.delete(name) } as unknown as Document;
  globalThis.window = { addEventListener: (name: string, callback: () => void) => listeners.set(name, callback), removeEventListener: (name: string) => listeners.delete(name) } as unknown as Window & typeof globalThis;
  globalThis.requestAnimationFrame = callback => { const id = ++nextId; callbacks.set(id, callback); return id; };
  globalThis.cancelAnimationFrame = id => { callbacks.delete(id); };
  const deltas: number[] = [];
  let stop: (() => void) | undefined;
  const tick = (time: number) => { const [id, callback] = callbacks.entries().next().value!; callbacks.delete(id); callback(time); };
  try {
    stop = startGameLoop(delta => deltas.push(delta));
    tick(0);
    tick(16);
    tick(10_016);
    tick(10_032);
    assert.deepEqual(deltas, [0, 0.016, 0, 0.016]);
    (globalThis.document as { visibilityState: string }).visibilityState = 'hidden';
    listeners.get('visibilitychange')?.();
    tick(20_000);
    (globalThis.document as { visibilityState: string }).visibilityState = 'visible';
    listeners.get('visibilitychange')?.();
    tick(20_016);
    assert.deepEqual(deltas.slice(-2), [0, 0]);
  } finally {
    stop?.();
    globalThis.document = originalDocument;
    globalThis.window = originalWindow;
    globalThis.requestAnimationFrame = originalRequest;
    globalThis.cancelAnimationFrame = originalCancel;
  }
});

test('OSRM segment speeds and intersection metadata reach the driving model', async () => {
  const originalFetch = globalThis.fetch;
  let requestedUrl = '';
  globalThis.fetch = async (input) => {
    requestedUrl = String(input);
    return Response.json({ code: 'Ok', routes: [{ distance: 2200, duration: 160,
      geometry: { coordinates: [[-43.1, -19.1], [-43.09, -19.1], [-43.08, -19.1]] },
      legs: [{ annotation: { speed: [10, 20] }, steps: [{ distance: 2200, duration: 160,
        name: 'Ponte de teste', mode: 'driving', maneuver: { location: [-43.1, -19.1], type: 'depart' },
        intersections: [{ location: [-43.09, -19.1], bearings: [0, 90, 180, 270] }] }] }] }] });
  };
  try {
    const route = await fetchDrivingRoute(-43.1, -19.1, -43.08, -19.1);
    assert.match(requestedUrl, /annotations=speed/);
    assert.deepEqual(route.profileSpeedsKmh, [36, 72]);
    assert.equal(route.navigationSegments[0].roadName, 'Ponte de teste');
    assert.equal(route.navigationSegments[0].estimatedSpeedKmh, 49.5);
    assert.deepEqual(route.maneuvers[0].intersections?.[0].bearings, [0, 90, 180, 270]);
  } finally { globalThis.fetch = originalFetch; }
});

test('trip route requests car directions, current heading, and excludes unpaved roads', async () => {
  const originalFetch = globalThis.fetch;
  let request: Record<string, any> | undefined;
  globalThis.fetch = async input => {
    request = JSON.parse(new URL(String(input)).searchParams.get('json')!);
    return Response.json({ code: 'Ok', routes: [{ distance: 1200, duration: 90,
      geometry: { coordinates: [[-43.1, -19.1], [-43.09, -19.1]] },
      legs: [{ steps: [{ distance: 1200, name: 'Rua Legal', mode: 'driving',
        maneuver: { type: 'depart', location: [-43.1, -19.1] } }] }] }] });
  };
  try {
    const route = await fetchRoadLegalRoute(-43.1, -19.1, -43.09, -19.1, 92);
    assert.equal(request?.costing, 'auto');
    assert.equal(request?.costing_options.auto.exclude_unpaved, true);
    assert.equal(request?.costing_options.auto.use_tracks, 0);
    assert.equal(request?.locations[0].heading, 92);
    assert.equal(request?.format, 'osrm');
    assert.equal(request?.shape_format, 'geojson');
    assert.equal(route.navigationSegments[0].roadName, 'Rua Legal');
  } finally { globalThis.fetch = originalFetch; }
});

test('road context follows geometry rather than country-specific road names', () => {
  const coordinates = [0, 0.005, 0.01, 0.015, 0.02, 0.025].map(longitude => ({ latitude: 0, longitude }));
  const route = analyzeRoute({ coordinates, profileSpeedsKmh: [110, 100, 40, 90, 90],
    navigationSegments: [
      { startDistanceMeters: 0, endDistanceMeters: 1100, roadName: 'Rodovia BR-040', roadRef: 'BR-040' },
      { startDistanceMeters: 1100, endDistanceMeters: 1700, roadName: 'Ponte do Rio' },
      { startDistanceMeters: 1700, endDistanceMeters: 2800, roadName: 'Travessia Central' },
    ] });
  assert.equal(route.segments[0].environment, 'highway');
  assert.equal(route.segments[2].environment, 'urban');
  assert.ok(route.segments[2].recommendedSpeedKmh < 60);
  assert.ok(route.segments[3].recommendedSpeedKmh > route.segments[2].recommendedSpeedKmh);
  assert.ok(route.speedTransitions.some(item => item.speedKmh < 80));
});

test('highway speed follows every selected target despite a low ETA', () => {
  const coordinates = [0, 0.04, 0.08, 0.12].map(longitude => ({ latitude: 0, longitude }));
  const route = analyzeRoute({ coordinates, profileSpeedsKmh: [40, 40, 40],
    navigationSegments: [{ startDistanceMeters: 0, endDistanceMeters: 13344,
      roadName: 'Rodovia BR-040', roadRef: 'BR-040', mode: 'driving' }] });
  assert.ok(route.segments.every(segment => segment.environment === 'highway'));
  assert.ok(route.segments.every(segment => segment.recommendedSpeedKmh === Infinity));
  for (const selectedSpeed of [80, 120]) {
    let state = createSpeedEngineState(), distance = 0;
    const steadySpeeds: number[] = [];
    for (let second = 0; second < 90; second++) {
      const advanced = advanceSpeed(state, { route, distanceTraveled: distance,
        targetAverageKmh: selectedSpeed, actualAverageKmh: selectedSpeed - 10,
        vehicle: getVehicle('car-3'), deltaSeconds: 1 });
      state = advanced.state;
      distance += advanced.distanceMeters;
      if (second >= 60) steadySpeeds.push(state.speedKmh);
    }
    const mean = steadySpeeds.reduce((sum, value) => sum + value, 0) / steadySpeeds.length;
    assert.ok(mean >= selectedSpeed * 0.96, `${selectedSpeed} km/h selected, ${mean} km/h achieved`);
    assert.ok(Math.max(...steadySpeeds) <= Math.min(selectedSpeed * 1.05, getVehicle('car-3').maxSpeedKmh) + 0.5);
    assert.ok(distance > selectedSpeed / 3.6 * 75, `distance at ${selectedSpeed} km/h: ${distance} m`);
  }
});

test('each vehicle reaches its selected target on an open road within its physical limit', () => {
  const route = analyzeRoute({ coordinates: [
    { latitude: 0, longitude: 0 }, { latitude: 0, longitude: 0.5 },
  ], navigationSegments: [{ startDistanceMeters: 0, endDistanceMeters: 55597,
    roadName: 'Rodovia BR-040', roadRef: 'BR-040', mode: 'driving' }] });
  for (const [vehicleId, target] of [['car-1', 90], ['car-2', 120], ['car-3', 160]] as const) {
    let state = createSpeedEngineState(), distance = 0, highest = 0;
    const vehicle = getVehicle(vehicleId);
    for (let second = 0; second < 150; second++) {
      const advanced = advanceSpeed(state, { route, distanceTraveled: distance,
        targetAverageKmh: target, actualAverageKmh: target - 5, vehicle, deltaSeconds: 1 });
      state = advanced.state;
      distance += advanced.distanceMeters;
      if (second > 60) highest = Math.max(highest, state.speedKmh);
      assert.ok(state.speedKmh <= vehicle.maxSpeedKmh + 0.01);
    }
    assert.ok(highest >= Math.min(target, vehicle.maxSpeedKmh) - 2, `${vehicleId}: ${highest} km/h`);
    assert.ok(highest <= vehicle.maxSpeedKmh + 0.5, `${vehicleId}: ${highest} km/h`);
  }
});

test('an unlabelled open-road section does not impose a 90 km/h ceiling', () => {
  const route = analyzeRoute({ coordinates: [
    { latitude: 0, longitude: 0 }, { latitude: 0, longitude: 0.3 },
  ] });
  assert.equal(route.segments[0].recommendedSpeedKmh, Infinity);
  let state = { ...createSpeedEngineState(), speedKmh: 100 }, distance = 5000;
  for (let second = 0; second < 60; second++) {
    const advanced = advanceSpeed(state, { route, distanceTraveled: distance,
      targetAverageKmh: 120, actualAverageKmh: 100,
      vehicle: getVehicle('car-2'), deltaSeconds: 1 });
    state = advanced.state;
    distance += advanced.distanceMeters;
  }
  assert.ok(state.speedKmh > 95, `speed: ${state.speedKmh}`);
});

test('a low provider ETA without a street name does not lock route guidance at 50 km/h', () => {
  const longitudes = [0, 0.02, 0.04, 0.06, 0.08, 0.1];
  const response = normalizeOsrmRoute({ code: 'Ok', routes: [{ distance: 11119, duration: 1112,
    geometry: { coordinates: longitudes.map(longitude => [longitude, 0]) },
    legs: [{ annotation: { speed: [10, 10, 10, 10, 10] }, steps: [{
      distance: 11119, mode: 'driving', maneuver: { type: 'depart', location: [0, 0] },
    }] }] }] });
  const route = analyzeRoute({ coordinates: response.coordinates.map(([longitude, latitude]) => ({ latitude, longitude })),
    distanceMeters: response.distanceMeters, profileSpeedsKmh: response.profileSpeedsKmh,
    navigationSegments: response.navigationSegments, maneuvers: response.maneuvers.map(m => ({
      ...m, position: m.position ? { longitude: m.position[0], latitude: m.position[1] } : undefined,
    })) });
  assert.ok(route.segments.every(segment => segment.recommendedSpeedKmh === Infinity),
    `caps: ${route.segments.map(segment => segment.recommendedSpeedKmh)}`);
  for (const [vehicleId, target] of [['car-1', 90], ['car-2', 120], ['car-3', 160]] as const) {
    let simulation = { ...createSimulation(target), running: true };
    let highest = 0;
    for (let second = 0; second < 110; second++) {
      simulation = advanceSimulation(simulation, 1, route, getVehicle(vehicleId), route.totalDistanceMeters);
      highest = Math.max(highest, simulation.speedEngine.speedKmh);
    }
    assert.ok(highest >= target - 2, `${vehicleId}: ${highest} km/h, target: ${target}`);
  }
});

test('an open highway bend does not force repeated braking below 100 km/h', () => {
  const coordinates = [
    { latitude: 0, longitude: 0 },
    { latitude: 0, longitude: 0.01 },
    { latitude: 0.0015, longitude: 0.02 },
    { latitude: 0.003, longitude: 0.03 },
  ];
  const route = analyzeRoute({ coordinates, profileSpeedsKmh: [100, 100, 100] });
  assert.ok(route.segments.every(segment => segment.environment === 'highway'));
  assert.ok(route.curves.some(curve => curve.turnDegrees >= 8));
  assert.ok(route.curves.every(curve => curve.speedKmh > 105));
  let state = { ...createSpeedEngineState(), speedKmh: 110 }, distance = 400;
  const speeds: number[] = [];
  for (let second = 0; second < 90 && distance < route.totalDistanceMeters - 100; second++) {
    const advanced = advanceSpeed(state, { route, distanceTraveled: distance,
      targetAverageKmh: 110, actualAverageKmh: 100,
      vehicle: getVehicle('car-2'), deltaSeconds: 1 });
    state = advanced.state;
    distance += advanced.distanceMeters;
    speeds.push(state.speedKmh);
  }
  assert.ok(Math.min(...speeds) > 92, `minimum highway speed: ${Math.min(...speeds)}`);
});

test('the default car can cruise above 90 km/h and terrain changes speed locally', () => {
  assert.equal(createSimulation().speedKilometersPerHour, 100);
  const coordinates = [0, 0.01, 0.02, 0.03].map(longitude => ({ latitude: 0, longitude }));
  const total = 3335.85;
  const elevationSamples = Array.from({ length: 18 }, (_, index) => {
    const distanceMeters = total * index / 17;
    const elevationMeters = distanceMeters < total / 3 ? 0
      : distanceMeters < total * 2 / 3 ? (distanceMeters - total / 3) / (total / 3) * 70
      : (total - distanceMeters) / (total / 3) * 70;
    return { distanceMeters, elevationMeters };
  });
  const route = analyzeRoute({ coordinates, profileSpeedsKmh: [110, 110, 110], elevationSamples });
  const speedAt = (distanceTraveled: number) => desiredSpeedKmh({ route, distanceTraveled,
    targetAverageKmh: 110, actualAverageKmh: 100, vehicle: getVehicle('car-3') });
  assert.ok(route.segments[1].gradePercent! > 4);
  assert.ok(route.segments[2].gradePercent! < -4);
  assert.ok(speedAt(1600) < speedAt(100), 'uphill target should decrease');
  assert.ok(speedAt(2800) > speedAt(1600), 'downhill target should recover');
});

test('an expressway name takes priority over the urban road prefix and low ETA speed', () => {
  const route = analyzeRoute({ coordinates: [
    { latitude: 0, longitude: 0 }, { latitude: 0, longitude: 0.04 },
  ], profileSpeedsKmh: [35], navigationSegments: [{ startDistanceMeters: 0,
    endDistanceMeters: 4448, roadName: 'Avenida Expressa', mode: 'driving' }] });
  assert.equal(route.segments[0].environment, 'highway');
  assert.equal(route.segments[0].recommendedSpeedKmh, Infinity);
});

test('a high-capacity avenue is not held to a 50 km/h city-street target', () => {
  const route = analyzeRoute({ coordinates: [
    { latitude: 0, longitude: 0 }, { latitude: 0, longitude: 0.04 },
  ], profileSpeedsKmh: [82], navigationSegments: [{ startDistanceMeters: 0,
    endDistanceMeters: 4448, roadName: 'Avenida Principal', mode: 'driving' }] });
  assert.equal(route.segments[0].environment, 'urban');
  assert.ok(route.segments[0].recommendedSpeedKmh > 60 && route.segments[0].recommendedSpeedKmh < 80);
});

test('urban streets in several languages use route estimates and stay plausible with a 160 km/h target', () => {
  const coordinates = [0, 0.004, 0.008, 0.012, 0.016].map(longitude => ({ latitude: 0, longitude }));
  const segmentLength = 444.78;
  const route = analyzeRoute({ coordinates, distanceMeters: segmentLength * 4,
    navigationSegments: [
      { startDistanceMeters: 0, endDistanceMeters: segmentLength, roadName: 'Calle Mayor', estimatedSpeedKmh: 38, mode: 'driving' },
      { startDistanceMeters: segmentLength, endDistanceMeters: segmentLength * 2, roadName: 'Straße Mitte', estimatedSpeedKmh: 50, mode: 'driving' },
      { startDistanceMeters: segmentLength * 2, endDistanceMeters: segmentLength * 3, roadName: 'Rue Centrale', estimatedSpeedKmh: 62, mode: 'driving' },
      { startDistanceMeters: segmentLength * 3, endDistanceMeters: segmentLength * 4, roadName: 'Via Roma', estimatedSpeedKmh: 72, mode: 'driving' },
    ] });
  assert.ok(route.segments.every(segment => segment.environment === 'urban'));
  const targets = route.segments.map(segment => segment.recommendedSpeedKmh);
  assert.ok(targets.every((speed, index) => speed <= 72 && (index === 0 || speed > targets[index - 1])), `targets: ${targets}`);
  let state = { ...createSimulation(160), running: true };
  for (let second = 0; second < 120 && state.running; second++) {
    state = advanceSimulation(state, 1, route, getVehicle('car-3'), route.totalDistanceMeters);
    const index = getRouteProgress({ coordinates }, Math.min(state.distanceTraveled, route.totalDistanceMeters - 1)).segmentIndex;
    if (state.running) assert.ok(state.speedEngine.speedKmh <= route.segments[index].recommendedSpeedKmh * 1.1 + 3,
      `${state.speedEngine.speedKmh} km/h on ${route.segments[index].recommendedSpeedKmh} km/h segment`);
  }
});

test('short unnamed urban steps are capped while long unnamed open-road steps remain faster', () => {
  const short = analyzeRoute({ coordinates: [
    { latitude: 0, longitude: 0 }, { latitude: 0, longitude: 0.002 },
  ], profileSpeedsKmh: [35], navigationSegments: [
    { startDistanceMeters: 0, endDistanceMeters: 222, mode: 'driving' },
  ] });
  assert.ok(short.segments[0].recommendedSpeedKmh >= 45 && short.segments[0].recommendedSpeedKmh < 60);
  const long = analyzeRoute({ coordinates: [
    { latitude: 0, longitude: 0 }, { latitude: 0, longitude: 0.02 },
  ], profileSpeedsKmh: [35], navigationSegments: [
    { startDistanceMeters: 0, endDistanceMeters: 2224, mode: 'driving' },
  ] });
  assert.equal(long.segments[0].recommendedSpeedKmh, Infinity);
});

test('numeric Asian city road refs and European urban refs are not highways', () => {
  for (const [roadName, roadRef] of [
    ['甲州街道; Koshu-kaido Avenue', '20'], ['Unter den Linden', 'B 2; B 5'],
  ]) {
    const route = analyzeRoute({ coordinates: [
      { latitude: 35, longitude: 139 }, { latitude: 35, longitude: roadRef === '20' ? 139.025 : 139.0076 },
    ], navigationSegments: [{ startDistanceMeters: 0, endDistanceMeters: roadRef === '20' ? 2300 : 700,
      roadName, roadRef, estimatedSpeedKmh: 32, mode: 'driving' }] });
    assert.equal(route.segments[0].environment, 'urban', roadName);
    assert.ok(route.segments[0].recommendedSpeedKmh >= 45 && route.segments[0].recommendedSpeedKmh < 75, roadName);
  }
  const motorway = analyzeRoute({ coordinates: [
    { latitude: 52, longitude: 13 }, { latitude: 52, longitude: 13.1 },
  ], navigationSegments: [{ startDistanceMeters: 0, endDistanceMeters: 6800,
    roadRef: 'A 115; E 51', estimatedSpeedKmh: 84, mode: 'driving' }] });
  assert.equal(motorway.segments[0].environment, 'highway');
  assert.equal(motorway.segments[0].recommendedSpeedKmh, Infinity);
});

test('a mixed city and motorway trip cruises above 40 in town and reaches the chosen road target', () => {
  const coordinates = [0, 0.03, 0.13].map(longitude => ({ latitude: 0, longitude }));
  const route = analyzeRoute({ coordinates, distanceMeters: 14455,
    navigationSegments: [
      { startDistanceMeters: 0, endDistanceMeters: 3336, roadName: 'Calle Mayor', estimatedSpeedKmh: 25, mode: 'driving' },
      { startDistanceMeters: 3336, endDistanceMeters: 14455, roadName: 'Autobahn A9', estimatedSpeedKmh: 80, mode: 'driving' },
    ] });
  let state = { ...createSimulation(120), running: true };
  const city: number[] = [], highway: number[] = [];
  for (let second = 0; second < 700 && state.running; second++) {
    state = advanceSimulation(state, 1, route, getVehicle('car-3'), route.totalDistanceMeters);
    if (state.distanceTraveled > 500 && state.distanceTraveled < 3000) city.push(state.speedEngine.speedKmh);
    if (state.distanceTraveled > 5000 && state.distanceTraveled < route.totalDistanceMeters - 500) highway.push(state.speedEngine.speedKmh);
  }
  assert.ok(city.length > 20 && highway.length > 20 && !state.running);
  const median = (items: number[]) => [...items].sort((a, b) => a - b)[Math.floor(items.length / 2)];
  assert.ok(median(city) > 40 && median(city) < 70, `city median: ${median(city)}`);
  assert.ok(median(highway) > 105, `highway median: ${median(highway)}`);
});

test('a long urban arterial varies speed instead of staying at 54 km/h', () => {
  const route = analyzeRoute({ coordinates: [
    { latitude: 0, longitude: 0 }, { latitude: 0, longitude: 0.06 },
  ], navigationSegments: [{ startDistanceMeters: 0, endDistanceMeters: 6672,
    roadName: 'Calle Central', estimatedSpeedKmh: 30, mode: 'driving' }] });
  let state = { ...createSimulation(100), running: true };
  const speeds: number[] = [];
  for (let second = 0; second < 450 && state.running; second++) {
    state = advanceSimulation(state, 1, route, getVehicle('car-2'), route.totalDistanceMeters);
    if (state.distanceTraveled > 600 && state.distanceTraveled < route.totalDistanceMeters - 500) speeds.push(state.speedEngine.speedKmh);
  }
  assert.ok(speeds.length > 100);
  assert.ok(Math.max(...speeds) > 65, `maximum: ${Math.max(...speeds)}`);
  assert.ok(Math.max(...speeds) - Math.min(...speeds) > 7, `range: ${Math.max(...speeds) - Math.min(...speeds)}`);
});

test('turns and multi-road intersections cause braking before the maneuver', () => {
  const coordinates = [
    { latitude: 0, longitude: 0 }, { latitude: 0, longitude: 0.005 },
    { latitude: 0.005, longitude: 0.005 }, { latitude: 0.01, longitude: 0.005 },
  ];
  const route = analyzeRoute({ coordinates, profileSpeedsKmh: [90, 90, 90], maneuvers: [{
    routeDistanceMeters: 556, distanceFromPreviousMeters: 556, type: 'turn', modifier: 'right',
    position: coordinates[1], intersections: [{ location: coordinates[1], bearings: [0, 90, 180, 270] }],
  }] });
  const turn = route.slowdowns.find(item => item.reason === 'maneuver');
  assert.ok(turn);
  let distance = turn.distanceMeters - 250;
  let state = { ...createSpeedEngineState(), speedKmh: 85 };
  let approachSpeed = 0;
  while (distance < turn.distanceMeters + 12) {
    const advanced = advanceSpeed(state, { route, distanceTraveled: distance, targetAverageKmh: 90,
      actualAverageKmh: 70, vehicle: getVehicle('car-2'), deltaSeconds: 0.2 });
    distance += advanced.distanceMeters;
    state = advanced.state;
    if (distance < turn.distanceMeters - 180) approachSpeed = state.speedKmh;
  }
  assert.ok(approachSpeed > 60);
  assert.ok(state.speedKmh < 35, `speed at turn: ${state.speedKmh}`);
});

test('a long straight highway varies gently around the selected cruising average', () => {
  const route = analyzeRoute({ coordinates: [
    { latitude: 0, longitude: 0 }, { latitude: 0, longitude: 0.4 },
  ], profileSpeedsKmh: [110] });
  let distance = 0;
  let state = { ...createSpeedEngineState(), speedKmh: 100 };
  const sampled: number[] = [];
  for (let second = 0; second < 180; second++) {
    const advanced = advanceSpeed(state, { route, distanceTraveled: distance, targetAverageKmh: 100,
      actualAverageKmh: 90, vehicle: getVehicle('car-3'), deltaSeconds: 1 });
    distance += advanced.distanceMeters;
    state = advanced.state;
    if (second > 10) sampled.push(state.speedKmh);
  }
  assert.ok(Math.max(...sampled) - Math.min(...sampled) > 3, `range: ${Math.max(...sampled) - Math.min(...sampled)}`);
  assert.ok(Math.max(...sampled) <= 105);
  assert.ok(Math.min(...sampled) >= 95.4);
  const average = sampled.reduce((sum, speed) => sum + speed, 0) / sampled.length;
  assert.ok(Math.abs(average - 100) < 3, `average: ${average}`);
});

test('a 25 km/h OSRM estimate does not lock the vehicle at 24 km/h', () => {
  const route = analyzeRoute({ coordinates: [
    { latitude: 0, longitude: 0 }, { latitude: 0, longitude: 0.08 },
  ], profileSpeedsKmh: [25] });
  let state = createSpeedEngineState(), distance = 0;
  const observed: number[] = [];
  for (let second = 0; second < 120; second++) {
    const advanced = advanceSpeed(state, { route, distanceTraveled: distance, targetAverageKmh: 80,
      actualAverageKmh: 20, vehicle: getVehicle('car-2'), deltaSeconds: 1 });
    state = advanced.state;
    distance += advanced.distanceMeters;
    if (second >= 30) observed.push(Math.round(state.speedKmh));
  }
  assert.ok(Math.min(...observed) >= 27, `minimum: ${Math.min(...observed)}`);
  assert.ok(Math.max(...observed) >= 32, `maximum: ${Math.max(...observed)}`);
  assert.ok(new Set(observed).size >= 5, `speeds: ${[...new Set(observed)]}`);
});

test('a short low-speed routing edge does not make the car brake for an entire block', () => {
  const route = analyzeRoute({ coordinates: [0, 0.001, 0.00103, 0.002]
    .map(longitude => ({ latitude: 0, longitude })), profileSpeedsKmh: [50, 20, 50] });
  assert.ok(route.segments[1].recommendedSpeedKmh > 45,
    `smoothed target: ${route.segments[1].recommendedSpeedKmh}`);
});

test('an ordinary through intersection adjusts urban cruise without mandatory braking', () => {
  const coordinates = [0, 0.01, 0.02, 0.03].map(longitude => ({ latitude: 0, longitude }));
  const route = analyzeRoute({ coordinates, profileSpeedsKmh: [50, 50, 50],
    navigationSegments: [{ startDistanceMeters: 0, endDistanceMeters: 3336, roadName: 'Rua Central', mode: 'driving' }], maneuvers: [{
    routeDistanceMeters: 0, distanceFromPreviousMeters: 3336, type: 'depart', position: coordinates[0],
    intersections: [{ location: { latitude: 0, longitude: 0.025 }, bearings: [0, 90, 180] }],
  }] });
  assert.equal(route.slowdowns.filter(item => item.reason === 'intersection').length, 0);
  assert.ok(route.segments[2].recommendedSpeedKmh < route.segments[0].recommendedSpeedKmh);
});
