import { test } from 'node:test';
import assert from 'node:assert/strict';
import { capsuleBenchmark, compileFixture, splitRuntimeSpecs, aggregateMembers, aggregateBytes } from '../bench/capsule-benchmark.mjs';
import { VirtualLink, profiles } from '../bench/benchmark.mjs';
import { catalogSpecs } from '../examples/catalog.mjs';

test('fixture declares payload-preserving split and exact aggregate member bytes', () => {
  const split = splitRuntimeSpecs();
  const bytes = specs => specs.reduce((sum,s)=>sum+s.bytes,0);
  assert.equal(bytes(split), bytes(catalogSpecs));
  assert.equal(split.find(s=>s.id==='runtime').bytes, 32000);
  assert.equal(split.find(s=>s.id==='runtime-deferred').bytes, 96000);
  assert.deepEqual(split.find(s=>s.id==='runtime-deferred').deps, ['first-action']);
  assert.equal(bytes(catalogSpecs.filter(s=>aggregateMembers.includes(s.id))), aggregateBytes);
});

test('compiler rejects obviously expensive aggregate in every network profile', () => {
  for (const profile of profiles) {
    const result = compileFixture(new VirtualLink(profile, 1), { expensive: true });
    assert.deepEqual(result.selectedBundles, []);
    assert.equal(result.tasks.some(t=>t.id.startsWith('pulse.capsule.bundle:')), false);
    assert.equal(result.estimates.baselineMs, result.estimates.selectedMs);
  }
});

test('capsule benchmark is deterministic and verifies original IDs and full work across baselines and hypotheses', async () => {
  const trials = 4;
  const a = await capsuleBenchmark({ trials });
  const b = await capsuleBenchmark({ trials });
  assert.deepEqual(a,b);
  assert.equal(a.length, 3);
  let someAggregateSelected = false;
  const payload = catalogSpecs.reduce((sum,s)=>sum+s.bytes,0);
  const requests = catalogSpecs.filter(s=>s.bytes>0).length;
  for (const report of a) {
    assert.equal(report.resultsVerified,true);
    assert.equal(report.compilerDecisions['expensive-bundle-fallback'].selectedCount,0);
    assert.equal(report.compilerDecisions['runtime-split-only'].selectedCount,0);
    for (const [mode, metrics] of Object.entries(report.methods)) {
      assert.equal(metrics.payloadBytes.p50,payload);
      assert.equal(metrics.payloadBytes.p95,payload);
      assert.ok(metrics.readyMs.p50 <= metrics.completeMs.p50);
      assert.ok(metrics.readyMs.p95 >= metrics.readyMs.p50);
      assert.ok(metrics.payloadBytesBeforeReady.p95 <= payload);
      const count = report.compilerDecisions[mode]?.selectedCount ?? 0;
      assert.ok(count === 0 || count === trials); // same declaration/cost model per profile
      someAggregateSelected ||= count>0;
      const split = mode==='runtime-split-only' || mode==='aggregate-and-split';
      const expected = requests + (split?1:0) - (count ? aggregateMembers.length-1 : 0);
      assert.equal(metrics.requests.p50,expected);
      assert.equal(metrics.requests.p95,expected);
      if (split) assert.ok(metrics.payloadBytesBeforeReady.p50 < report.methods['pulse-strict'].payloadBytesBeforeReady.p50);
    }
  }
  assert.equal(someAggregateSelected,true,'compiler should find at least one favorable declared aggregate');
});
