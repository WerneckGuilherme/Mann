import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { performance } from 'node:perf_hooks';
const port = 31000 + Math.floor(Math.random() * 10000);
const child = spawn(process.execPath, [process.env.MANN_BENCHMARK_SERVER ?? 'backend/dist/server.js'], { env: { ...process.env, PORT: String(port), HOST: '127.0.0.1' }, stdio: 'ignore' });
const base = `http://127.0.0.1:${port}`;
function metric(body, name) { return Number(body?.match(new RegExp(`^${name} ([0-9.e+-]+)$`, 'm'))?.[1]); }
async function rssMiB() { const status = await readFile(`/proc/${child.pid}/status`, 'utf8'); return Number(status.match(/^VmRSS:\s+(\d+)/m)?.[1]) / 1024; }
async function metrics() { const response = await fetch(base + '/internal/metrics'); return response.ok ? response.text() : null; }
try {
  let ready = false;
  for (let attempt = 0; attempt < 50; attempt++) {
    try { const response = await fetch(base + '/api/health'); if (response.ok) { ready = true; break; } } catch { /* startup */ }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  if (!ready) throw new Error('backend did not start');
  const before = await metrics(); const rssBefore = await rssMiB();
  const count = 200, latencies = [];
  const start = performance.now();
  for (let index = 0; index < count; index++) {
    const t = performance.now();
    const response = await fetch(base + (index % 2 ? '/api/health' : '/api/route'));
    if (response.status !== (index % 2 ? 200 : 400)) throw new Error(`unexpected status ${response.status}`);
    await response.arrayBuffer(); latencies.push(performance.now() - t);
  }
  const elapsed = performance.now() - start;
  const after = await metrics(); const rssAfter = await rssMiB();
  latencies.sort((a, b) => a - b);
  console.log(JSON.stringify({ scenario: '200 local sequential requests: 100 health, 100 invalid route; no provider calls', count, durationMs: +elapsed.toFixed(1), requestsPerSecond: +(count / elapsed * 1000).toFixed(1), p50Ms: +latencies[Math.floor(count * .5)].toFixed(2), p95Ms: +latencies[Math.floor(count * .95)].toFixed(2), rssBeforeMiB: +rssBefore.toFixed(1), rssAfterMiB: +rssAfter.toFixed(1), ...(after ? { heapAfterMiB: +(metric(after, 'mann_process_heap_used_bytes') / 1048576).toFixed(1), eventLoopP99Ms: +(metric(after, 'mann_event_loop_delay_p99_seconds') * 1000).toFixed(2) } : {}) }, null, 2));
} finally { child.kill('SIGTERM'); }
