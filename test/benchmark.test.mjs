import { test } from 'node:test';
import assert from 'node:assert/strict';
import { benchmark, VirtualLink, summarize } from '../bench/benchmark.mjs';
import { catalogSpecs } from '../examples/catalog.mjs';

test('virtual link divides one bottleneck among simultaneous response transfers', async () => {
  const link = new VirtualLink({ name:'fixture', rttMs:0, downKbps:8, jitter:0 }, 1);
  let done = 0;
  const a = link.request({ id:'a', bytes:1000, serverMs:0 }).then(()=>done++);
  const b = link.request({ id:'b', bytes:1000, serverMs:0 }).then(()=>done++);
  assert.equal(link.advance(), true); // both transfer phases begin at virtual time 0
  assert.equal(link.now(), 0);
  assert.equal(link.advance(), true);
  await Promise.all([a,b]);
  assert.equal(done, 2);
  assert.equal(link.now(), 2000);
  assert.equal(link.deliveredBytes, 2000);
  assert.equal(link.advance(), false);
});

test('benchmark is deterministic and validates identical authorized action and all task outputs', async () => {
  const a = await benchmark({ trials: 5, virtualOnly: true });
  const b = await benchmark({ trials: 5, virtualOnly: true });
  assert.deepEqual(a, b);
  assert.equal(a.length, 3);
  const expectedRequests = catalogSpecs.filter((s)=>s.bytes).length;
  const expectedBytes = catalogSpecs.reduce((n,s)=>n+s.bytes, 0);
  for (const profile of a) {
    assert.equal(profile.resultsVerified, true);
    // Strict readiness cannot consume simulated payload for optional reads
    // before the ready marker; compare against the manually curated frontier.
    assert.deepEqual(profile.methods['pulse-strict'].requestsBeforeReady,
      profile.methods.manual.requestsBeforeReady);
    assert.deepEqual(profile.methods['pulse-strict'].payloadBytesBeforeReady,
      profile.methods.manual.payloadBytesBeforeReady);
    for (const method of Object.values(profile.methods)) {
      assert.equal(method.requests.p50, expectedRequests);
      assert.equal(method.payloadBytes.p50, expectedBytes);
      assert.ok(method.readyMs.p50 <= method.completeMs.p50);
      assert.ok(method.readyMs.p95 >= method.readyMs.p50);
      assert.ok(method.payloadBytesBeforeReady.p50 <= expectedBytes);
    }
  }
});

test('summary uses nearest-rank percentiles', () => {
  const rows = Array.from({ length: 20 }, (_, i) => Object.fromEntries(
    ['readyMs', 'completeMs', 'requestsBeforeReady', 'completedRequestsBeforeReady',
      'payloadBytesBeforeReady', 'requests', 'payloadBytes'].map((k)=>[k,i+1])));
  assert.deepEqual(summarize(rows).readyMs,{p50:10,p95:19});
});
