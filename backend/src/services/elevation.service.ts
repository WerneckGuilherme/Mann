export type ElevationPoint = { latitude: number; longitude: number };

export async function fetchElevations(points: ElevationPoint[]): Promise<Array<number | null>> {
  const latitude = points.map(point => point.latitude).join(',');
  const longitude = points.map(point => point.longitude).join(',');
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8_000);
  try {
    const url = `https://api.open-meteo.com/v1/elevation?latitude=${latitude}&longitude=${longitude}`;
    const response = await fetch(url, { signal: controller.signal, headers: { 'user-agent': 'Project Mann driving simulator' } });
    if (!response.ok) throw new Error(`Elevation service returned HTTP ${response.status}.`);
    const body = await response.json() as { elevation?: unknown };
    if (!Array.isArray(body.elevation) || body.elevation.length !== points.length) throw new Error('Elevation service returned an incomplete profile.');
    return body.elevation.map(value => typeof value === 'number' && Number.isFinite(value) ? value : null);
  } finally {
    clearTimeout(timeout);
  }
}
