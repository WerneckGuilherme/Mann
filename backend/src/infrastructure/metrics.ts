import { monitorEventLoopDelay, performance } from 'node:perf_hooks';
import { totalmem, freemem } from 'node:os';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { externalSlots, tileSlots } from './external.js';
const loop = monitorEventLoopDelay({ resolution: 20 });
loop.enable();
const requests = new Map<string, number>();
const duration = new Map<string, { count: number; sum: number }>();
let active = 0;
let previousCpu = process.cpuUsage();
let previousTime = performance.now();
let cpuCores = 0;
const route = (path: string) => ['/api/route','/api/geocode','/api/reverse-geocode','/api/weather','/api/radio/stations','/api/elevation','/api/roads','/api/health','/internal/metrics'].includes(path) ? path : 'other';
export function observeRequest(request: IncomingMessage, response: ServerResponse, path: string): void {
  const start = performance.now(); active++;
  response.once('finish', finish); response.once('close', finish);
  let done = false;
  function finish() {
    if (done) return; done = true; active--;
    const label = `${route(path)}|${request.method === 'GET' ? 'GET' : 'other'}|${response.statusCode}`;
    requests.set(label, (requests.get(label) ?? 0) + 1);
    const sample = duration.get(label) ?? { count: 0, sum: 0 };
    sample.count++; sample.sum += (performance.now() - start) / 1000; duration.set(label, sample);
  }
}
export function renderMetrics(): string {
  const now = performance.now(), delta = process.cpuUsage(previousCpu);
  cpuCores = (delta.user + delta.system) / 1000 / Math.max(1, now - previousTime);
  previousCpu = process.cpuUsage(); previousTime = now;
  const mem = process.memoryUsage();
  const rows = [
    '# TYPE mann_cpu_cores gauge', `mann_cpu_cores ${cpuCores}`,
    '# TYPE mann_cpu_budget_cores gauge', 'mann_cpu_budget_cores 1.4',
    '# TYPE mann_system_memory_total_bytes gauge', `mann_system_memory_total_bytes ${totalmem()}`,
    '# TYPE mann_system_memory_free_bytes gauge', `mann_system_memory_free_bytes ${freemem()}`,
    '# TYPE mann_process_rss_budget_bytes gauge', `mann_process_rss_budget_bytes ${Math.floor(1.5 * 1024 ** 3)}`,
    '# TYPE mann_process_rss_bytes gauge', `mann_process_rss_bytes ${mem.rss}`,
    '# TYPE mann_process_heap_used_bytes gauge', `mann_process_heap_used_bytes ${mem.heapUsed}`,
    '# TYPE mann_process_heap_total_bytes gauge', `mann_process_heap_total_bytes ${mem.heapTotal}`,
    '# TYPE mann_process_external_bytes gauge', `mann_process_external_bytes ${mem.external}`,
    '# TYPE mann_event_loop_delay_p99_seconds gauge', `mann_event_loop_delay_p99_seconds ${Number.isFinite(loop.percentile(99)) ? loop.percentile(99) / 1e9 : 0}`,
    '# TYPE mann_requests_active gauge', `mann_requests_active ${active}`,
    '# TYPE mann_external_active gauge', `mann_external_active ${externalSlots.activeCount + tileSlots.activeCount}`,
    '# TYPE mann_external_queued gauge', `mann_external_queued ${externalSlots.queuedCount + tileSlots.queuedCount}`,
    '# TYPE mann_requests_total counter',
  ];
  for (const [key, value] of requests) { const [path, method, status] = key.split('|'); rows.push(`mann_requests_total{path="${path}",method="${method}",status="${status}"} ${value}`); }
  rows.push('# TYPE mann_request_duration_seconds summary');
  for (const [key, value] of duration) { const [path, method, status] = key.split('|'); const labels = `{path="${path}",method="${method}",status="${status}"}`; rows.push(`mann_request_duration_seconds_count${labels} ${value.count}`, `mann_request_duration_seconds_sum${labels} ${value.sum}`); }
  return rows.join('\n') + '\n';
}
