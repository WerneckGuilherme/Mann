import { normalizeOsrmRoute, RoutingError, type MannRoute } from './osrm.service.js';

const DEFAULT_BASE_URL = 'https://valhalla1.openstreetmap.de';
const ATTEMPT_TIMEOUT_MS = 15_000;

export async function fetchRoadLegalRoute(startLon: number, startLat: number, endLon: number, endLat: number, heading?: number): Promise<MannRoute> {
  const baseUrl = (process.env.VALHALLA_BASE_URL ?? DEFAULT_BASE_URL).replace(/\/$/, '');
  const origin = { lat: startLat, lon: startLon, ...(heading !== undefined && Number.isFinite(heading) ? { heading: (heading % 360 + 360) % 360, heading_tolerance: 75 } : {}) };
  const request = {
    locations: [origin, { lat: endLat, lon: endLon }],
    costing: 'auto',
    costing_options: { auto: { exclude_unpaved: true, use_tracks: 0 } },
    format: 'osrm', shape_format: 'geojson', units: 'kilometers',
  };
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), ATTEMPT_TIMEOUT_MS);
  let response: Response;
  try {
    response = await fetch(`${baseUrl}/route?json=${encodeURIComponent(JSON.stringify(request))}`, {
      headers: { accept: 'application/json', 'x-client-id': 'mann-local-driving-simulator', 'user-agent': 'Mann/0.1 (local driving simulator)' },
      signal: controller.signal,
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') throw new RoutingError('UPSTREAM_TIMEOUT', 'The routing provider did not respond in time.', true);
    throw new RoutingError('NETWORK_ERROR', 'Unable to reach the routing provider.', true);
  } finally { clearTimeout(timeout); }
  if (!response.ok) {
    if (response.status === 400 || response.status === 404 || response.status === 422) throw new RoutingError('NO_ROUTE', 'No legal paved driving route was found between these points.');
    throw new RoutingError('UPSTREAM_HTTP_ERROR', `The routing provider returned HTTP ${response.status}.`, response.status >= 500 || response.status === 429);
  }
  let payload: unknown;
  try { payload = await response.json(); } catch { throw new RoutingError('INVALID_ROUTE_RESPONSE', 'The routing provider returned invalid JSON.', true); }
  if (typeof payload !== 'object' || payload === null) throw new RoutingError('INVALID_ROUTE_RESPONSE', 'The routing provider returned invalid directions.', true);
  const directions = payload as { code?: string; message?: string };
  if (directions.code === 'NoRoute') throw new RoutingError('NO_ROUTE', 'No legal paved driving route was found between these points.');
  return normalizeOsrmRoute(payload);
}
