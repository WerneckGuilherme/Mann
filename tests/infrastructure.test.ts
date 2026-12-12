import assert from 'node:assert/strict';
import test from 'node:test';
import { BoundedCache } from '../backend/src/infrastructure/cache.ts';
import { QueueFullError, Semaphore } from '../backend/src/infrastructure/external.ts';
import { renderMetrics } from '../backend/src/infrastructure/metrics.ts';

test('bounded cache evicts by LRU, bytes and TTL', async () => {
  const cache = new BoundedCache<string>(2, 40, 25);
  cache.set('a', 'one'); cache.set('b', 'two');
  assert.equal(cache.get('a'), 'one');
  cache.set('c', 'three');
  assert.equal(cache.get('b'), undefined);
  assert.equal(cache.get('a'), 'one');
  cache.set('oversize', 'x'.repeat(100));
  assert.equal(cache.get('oversize'), undefined);
  assert.ok(cache.byteSize <= 40);
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.equal(cache.get('a'), undefined);
});

test('semaphore bounds active work and rejects excess queue', async () => {
  const slots = new Semaphore(1, 1);
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const first = slots.run(() => gate);
  const second = slots.run(async () => 2);
  assert.equal(slots.activeCount, 1);
  assert.equal(slots.queuedCount, 1);
  await assert.rejects(slots.run(async () => 3), QueueFullError);
  release(); await first; assert.equal(await second, 2);
  assert.equal(slots.activeCount, 0);
});

test('metrics are Prometheus text and expose memory and event loop', () => {
  const body = renderMetrics();
  assert.match(body, /mann_process_rss_bytes \d+/);
  assert.match(body, /mann_process_heap_used_bytes \d+/);
  assert.match(body, /mann_event_loop_delay_p99_seconds /);
  assert.match(body, /mann_external_queued 0/);
});
