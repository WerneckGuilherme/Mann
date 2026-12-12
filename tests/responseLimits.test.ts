import assert from 'node:assert/strict';
import test from 'node:test';
import { readBytesBounded, readJsonBounded } from '../backend/src/infrastructure/response.ts';

test('rejects oversized provider bodies without Content-Length', async () => {
  const body = new ReadableStream<Uint8Array>({ start(controller) {
    controller.enqueue(new Uint8Array(3)); controller.enqueue(new Uint8Array(3)); controller.close();
  } });
  await assert.rejects(readBytesBounded(new Response(body), 5), /too large/);
});

test('reads valid bounded JSON', async () => {
  assert.deepEqual(await readJsonBounded(new Response('{"ok":true}'), 32), { ok: true });
});
