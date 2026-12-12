import assert from 'node:assert/strict';
import test from 'node:test';
import { searchLocations, reverseGeocode } from '../backend/src/services/geocoding.service.ts';
import { fetchElevations } from '../backend/src/services/elevation.service.ts';

test('Nominatim coalesces repeated searches and shares the global rate limit', async () => {
  const original = globalThis.fetch;
  const calls: number[] = [];
  globalThis.fetch = async () => {
    calls.push(Date.now());
    return new Response(JSON.stringify([{ place_id: 1, display_name: 'Test', lat: '1', lon: '2' }]), { status: 200 });
  };
  try {
    const query = 'phase zero ' + Date.now();
    const [first, second] = await Promise.all([searchLocations(query), searchLocations(query)]);
    assert.deepEqual(first, second);
    assert.equal(calls.length, 1);
    assert.deepEqual(await searchLocations(query), first);
    assert.equal(calls.length, 1);
    await reverseGeocode(31.1234, 42.5678);
    assert.ok(calls[1] - calls[0] >= 1000);
  } finally { globalThis.fetch = original; }
});

test('elevation caches points across overlapping batches', async () => {
  const original = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async url => {
    calls++;
    const params = new URL(String(url)).searchParams;
    return new Response(JSON.stringify({ elevation: params.get('latitude')!.split(',').map(() => 100) }), { status: 200 });
  };
  try {
    const a = { latitude: 11.123456, longitude: 22.123456 };
    const b = { latitude: 11.223456, longitude: 22.223456 };
    assert.deepEqual(await fetchElevations([a, b]), [100, 100]);
    assert.deepEqual(await fetchElevations([b]), [100]);
    assert.equal(calls, 1);
  } finally { globalThis.fetch = original; }
});
