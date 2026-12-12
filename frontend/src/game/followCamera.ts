export type FollowPose = { longitude: number; latitude: number; bearing: number; pitch: number };

const factor = (dt: number, responseSeconds: number) => 1 - Math.exp(-Math.max(0, dt) / responseSeconds);
export const shortestTurn = (from: number, to: number) => (((to - from) % 360 + 540) % 360) - 180;

export function smoothFollowPose(current: FollowPose, target: FollowPose, realSeconds: number, timeMultiplier: number): FollowPose {
  // Keep the vehicle anchored even when simulated time advances faster than real time.
  // Only orientation is eased, so position error cannot accumulate.
  const dt = Math.min(0.1, realSeconds) * Math.min(8, Math.max(1, Math.sqrt(timeMultiplier)));
  const heading = factor(dt, 0.48);
  const pitch = factor(dt, 0.65);
  return {
    longitude: target.longitude,
    latitude: target.latitude,
    bearing: current.bearing + shortestTurn(current.bearing, target.bearing) * heading,
    pitch: current.pitch + (target.pitch - current.pitch) * pitch,
  };
}

export function smoothMarkerBearing(current: number, target: number, realSeconds: number, timeMultiplier: number): number {
  const dt = Math.min(0.1, realSeconds) * Math.min(8, Math.max(1, Math.sqrt(timeMultiplier)));
  return current + shortestTurn(current, target) * factor(dt, 0.18);
}
