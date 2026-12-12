import type { IncomingMessage, ServerResponse } from 'node:http';
import { fetchElevations, type ElevationPoint } from '../services/elevation.service.js';

function sendJson(response: ServerResponse, status: number, body: unknown) {
  const payload = JSON.stringify(body);
  response.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(payload) });
  response.end(payload);
}

function parsePoints(value: string | null): ElevationPoint[] {
  if (!value) throw new Error('At least one coordinate is required.');
  const points = value.split(';').map(pair => {
    const [latText, lonText, ...extra] = pair.split(',');
    const latitude = Number(latText), longitude = Number(lonText);
    if (extra.length || !latText || !lonText || !Number.isFinite(latitude) || !Number.isFinite(longitude) || Math.abs(latitude) > 90 || Math.abs(longitude) > 180) {
      throw new Error('Coordinates must be valid latitude,longitude pairs.');
    }
    return { latitude, longitude };
  });
  if (points.length > 100) throw new Error('A maximum of 100 coordinates can be requested at once.');
  return points;
}

export async function handleElevationRequest(request: IncomingMessage, response: ServerResponse, url: URL): Promise<boolean> {
  if (!url.pathname.startsWith('/api/elevation')) return false;
  if (request.method !== 'GET' || url.pathname !== '/api/elevation') { sendJson(response, 404, { error: 'Elevation endpoint not found.' }); return true; }
  try {
    const points = parsePoints(url.searchParams.get('points'));
    const elevation = await fetchElevations(points);
    sendJson(response, 200, { elevation });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Elevation data is unavailable.';
    sendJson(response, message.includes('Coordinates') || message.includes('coordinate') ? 400 : 502, { error: message });
  }
  return true;
}
