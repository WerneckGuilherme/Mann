import { createServer } from 'node:http';
import { observeRequest, renderMetrics } from './infrastructure/metrics.js';
import { existsSync } from 'node:fs';
import { loadEnvFile } from 'node:process';
import { handleRoutingRequest } from './routes/routing.routes.js';
import { handleGeocodingRequest } from './routes/geocoding.routes.js';
import { handleWeatherRequest } from './routes/weather.routes.js';
import { handleRadioRequest } from './routes/radio.routes.js';
import { handleRoadsRequest } from './routes/roads.routes.js';
import { handleElevationRequest } from './routes/elevation.routes.js';

if (existsSync('.env')) loadEnvFile('.env');
const port = Number(process.env.PORT ?? 3001);
const host = process.env.HOST ?? '0.0.0.0';
const server = createServer(async (request, response) => {
  const path = new URL(request.url ?? '/', 'http://localhost').pathname;
  observeRequest(request, response, path);
  if (path === '/internal/metrics') {
    const token = process.env.MANN_METRICS_TOKEN;
    const local = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(request.socket.remoteAddress ?? '');
    if (request.method !== 'GET' || (!local && (!token || request.headers.authorization !== `Bearer ${token}`))) { response.writeHead(403); response.end(); return; }
    response.writeHead(200, { 'content-type': 'text/plain; version=0.0.4; charset=utf-8', 'cache-control': 'no-store' }); response.end(renderMetrics()); return;
  }
  response.setHeader('access-control-allow-origin', '*');
  response.setHeader('access-control-allow-methods', 'GET, OPTIONS');
  response.setHeader('access-control-allow-headers', 'content-type');
  if (request.method === 'OPTIONS') { response.writeHead(204); response.end(); return; }
  const url = new URL(request.url ?? '/', 'http://' + (request.headers.host ?? 'localhost'));
  if (url.pathname === '/health' || url.pathname === '/api/health') {
    response.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
    response.end(JSON.stringify({ ok: true, service: 'mann-backend' }));
    return;
  }
  if (await handleGeocodingRequest(request, response, url)) return;
  if (await handleWeatherRequest(request, response, url)) return;
  if (await handleRadioRequest(request, response, url)) return;
  if (await handleElevationRequest(request, response, url)) return;
  if (await handleRoadsRequest(request, response, url)) return;
  await handleRoutingRequest(request, response, url);
});
server.listen(port, host, () => {
  console.log('Mann backend listening on http://' + host + ':' + port);
  console.log('Routing base URL: ' + (process.env.VALHALLA_BASE_URL ?? 'https://valhalla1.openstreetmap.de'));
});
