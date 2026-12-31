/**
 * Pulse Capsule experiment: actual compiler + scheduler on the previous virtual
 * shared-link storefront fixture. No HTTP, production TEZAM data, or actual
 * code splitting. The aggregate operation and its compute/byte costs are
 * explicitly declared hypotheses; each result is checked against the exact
 * original-ID reference result. Run: node bench/capsule-benchmark.mjs [--json]
 */
import { setImmediate as tick } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { PulseScheduler } from '../src/scheduler.mjs';
import { verifyEquivalent } from '../src/verify.mjs';
import { compileCapsule } from '../src/capsule.mjs';
import { catalogSpecs, catalogTasks, ACTION_READY, expectedFirstAction } from '../examples/catalog.mjs';
import { benchmark, VirtualLink, profiles, concurrency, summarize } from './benchmark.mjs';

// 'auth' is an intentionally tiny status *read*, not a token exchange or/auth
// mutation; the trusted aggregate executes ordinary server authentication and
// authorization for ALL returned results. No credential value is an output,
// no auth bypass or client-provided authorization assertion is modeled.
export const aggregateMembers = Object.freeze([
  'tenant', 'auth', 'route', 'catalog', 'price-availability', 'permissions',
]);
export const aggregateBytes = 33_600;
export const aggregateServerMs = 228;
export const expensiveAggregateServerMs = 20_000;

// Synthetic splits with equal payload and equal total simulated parse compute:
// first-action runtime shell uses 32k + 5ms instead of 128k + 20ms;
// remaining 96k +15ms is still fetched after action-ready. Splitting adds 1 RTT.
export function splitRuntimeSpecs(specs = catalogSpecs) {
  return [...specs.map(s => s.id !== 'runtime' ? s : ({ ...s, bytes: 32_000, serverMs: 5 })), {
    id: 'runtime-deferred', deps: [ACTION_READY], priority: 'background',
    bytes: 96_000, serverMs: 15, value: () => ({ loaded: true }),
  }];
}

const originalIDs = Object.freeze(catalogSpecs.map(s => s.id));
const originalPayload = catalogSpecs.reduce((sum, s) => sum + s.bytes, 0);
const originalRequestCount = catalogSpecs.filter(s => s.bytes > 0).length;
// Local trusted adapter context, not a credential and not part of the task graph.
const fixturePrincipal = Object.freeze({ authenticated: true, tenant: 'fixture-shop', role: 'customer' });

function originalResultObject(results) {
  if (!(results instanceof Map)) throw new Error('compiler/executor results must be a Map');
  return Object.fromEntries(originalIDs.map(id => {
    if (!results.has(id)) throw new Error(`missing original fixture result: ${id}`);
    return [id, results.get(id)];
  }));
}

function assertExact(reference, candidate) {
  const verdict = verifyEquivalent(reference, candidate, {
    policy: value => value.auth.authorized === true && value.permissions.addToCart === true
      && value['first-action'].enabled === true && value.tenant.slug === 'fixture-shop',
  });
  if (!verdict.ok) throw new Error('original-ID result equivalence/policy failure');
}

function buildReference() {
  const records = new Map();
  for (const spec of catalogSpecs) {
    records.set(spec.id, spec.value(new Map(spec.deps.map(id => [id, records.get(id)]))));
  }
  return originalResultObject(records);
}

// Executes the *actual* scheduled graph on the deterministic virtual link.
// Let real Promise microtasks settle; advance only to virtual network events.
async function executePlan(executor, tasks, execute = null) {
  const scheduler = new PulseScheduler({ concurrency, strictReadiness: true, clock: executor.now });
  let finished = false, output, failure;
  const done = Promise.resolve().then(() => execute ? execute(scheduler) : scheduler.run(tasks))
    .then(value => { output = value; finished = true; }, error => { failure = error; finished = true; });
  for (let steps = 0; !finished; steps++) {
    await tick();
    if (finished) break;
    if (!executor.advance()) throw new Error('capsule benchmark deadlock');
    if (steps === 10000) throw new Error('too many simulation steps');
  }
  await done;
  if (failure) throw failure;
  const metrics = executor.metrics();
  if (metrics.readyMs > metrics.completeMs || metrics.requests !== metrics.completedRequests)
    throw new Error('invalid execution accounting');
  if (metrics.payloadBytes !== originalPayload) throw new Error('unexpected total payload bytes');
  return { metrics, output };
}

function makeAggregateExecutor(executor, specs, computeMs = aggregateServerMs) {
  const byId = new Map(specs.map(s => [s.id, s]));
  return async ({ signal, results }) => {
    // Synthetic server-side session validation, not a credential captured by Pulse.
    if (signal?.aborted) throw signal.reason ?? new Error('aborted');
    await executor.request({ id: 'authorized-catalog-capsule', bytes: aggregateBytes, serverMs: computeMs });
    if (signal?.aborted) throw signal.reason ?? new Error('aborted');
    if (!fixturePrincipal.authenticated || fixturePrincipal.tenant !== 'fixture-shop' || fixturePrincipal.role !== 'customer')
      throw new Error('aggregate not authorized by synthetic server context');
    const built = new Map(results);
    for (const id of aggregateMembers) {
      const spec = byId.get(id);
      built.set(id, spec.value(new Map(spec.deps.map(dep => [dep, built.get(dep)]))));
      if (id === 'auth' && (built.get(id).authorized !== true || built.get(id).role !== fixturePrincipal.role))
        throw new Error('aggregate logical auth DTO does not match server context');
      if (id === 'tenant' && built.get(id).slug !== fixturePrincipal.tenant) throw new Error('wrong tenant');
    }
    return Object.fromEntries(aggregateMembers.map(id => [id, built.get(id)]));
  };
}

const assetIDs = new Set(['shell', 'runtime', 'runtime-deferred', 'styles',
  'hero-image', 'product-image-1', 'product-image-2', 'product-image-3']);

function declaredTasks(executor, specs) {
  return catalogTasks(executor, specs).map((task, index) => {
    const spec = specs[index];
    return { ...task, effect: assetIDs.has(spec.id) ? 'asset' : spec.bytes === 0 ? 'local' : 'read',
      bytes: spec.bytes, serverMs: spec.serverMs };
  });
}

/** Each candidate is explicitly declared by the application developer, including
 * its trusted run callback and modeled costs. The compiler does not generate an
 * HTTP endpoint, discover business semantics, or perform code splitting. */
export function compileFixture(executor, { split = false, aggregate = true, expensive = false } = {}) {
  const specs = split ? splitRuntimeSpecs() : catalogSpecs;
  const tasks = declaredTasks(executor, specs);
  return compileCapsule({ tasks, targets: [ACTION_READY], concurrency,
    network: { rttMs: executor.profile.rttMs, downKbps: executor.profile.downKbps },
    bundles: aggregate ? [{ id: 'catalog-aggregate', members: [...aggregateMembers],
      bytes: aggregateBytes, serverMs: expensive ? expensiveAggregateServerMs : aggregateServerMs,
      run: makeAggregateExecutor(executor, specs, expensive ? expensiveAggregateServerMs : aggregateServerMs) }] : [],
  });
}

const capsuleModes = Object.freeze({
  'aggregate-only': { split: false, aggregate: true },
  'runtime-split-only': { split: true, aggregate: false },
  'aggregate-and-split': { split: true, aggregate: true },
  'expensive-bundle-fallback': { split: false, aggregate: true, expensive: true },
});

export async function capsuleBenchmark({ trials = 30 } = {}) {
  if (!Number.isInteger(trials) || trials < 1 || trials > 10000) throw new Error('bad trial count');
  const reference = buildReference();
  if (!verifyEquivalent(reference[ACTION_READY], expectedFirstAction).ok) throw new Error('invalid reference fixture');
  // Reuse the already tested, independent, hand-prioritized and strict SDK baselines.
  const baseline = await benchmark({ trials, virtualOnly: true });
  const reports = [];
  for (const [profileIndex, profile] of profiles.entries()) {
    const modeRows = Object.fromEntries(Object.keys(capsuleModes).map(m => [m, []]));
    const strictRows = [];
    const decisions = Object.fromEntries(Object.keys(capsuleModes).map(m => [m, { selectedCount: 0, estimates: null }]));
    for (let seed = 1; seed <= trials; seed++) {
      const strictExecutor = new VirtualLink(profile, seed);
      const strict = await executePlan(strictExecutor, catalogTasks(strictExecutor));
      assertExact(reference, originalResultObject(strict.output.results));
      strictRows.push(strict.metrics);
      for (const [mode, config] of Object.entries(capsuleModes)) {
        const executor = new VirtualLink(profile, seed);
        const compiled = compileFixture(executor, config);
        const selected = compiled.selectedBundles.includes('catalog-aggregate');
        if (selected) decisions[mode].selectedCount++;
        decisions[mode].estimates ??= compiled.estimates;
        if (config.expensive && selected) throw new Error('expensive bundle was selected unexpectedly');
        if (!config.aggregate && selected) throw new Error('bundle selected but not offered');
        const { metrics, output } = await executePlan(executor, compiled.tasks);
        // Bundle aliases preserve exact original task IDs. Split adds one deferred
        // work ID, which is checked separately and then excluded from comparison.
        const actual = output.results;
        if (config.split && actual.get('runtime-deferred')?.loaded !== true)
          throw new Error('declared 96k deferred runtime work was omitted');
        assertExact(reference, originalResultObject(actual));
        const expectedRequests = originalRequestCount + (config.split ? 1 : 0)
          - (selected ? aggregateMembers.length - 1 : 0);
        if (metrics.requests !== expectedRequests) throw new Error('incorrect aggregate/full-work request count');
        modeRows[mode].push(metrics);
      }
    }
    const strictSummary = summarize(strictRows);
    if (!verifyEquivalent(strictSummary, baseline[profileIndex].methods['pulse-strict']).ok)
      throw new Error('paired strict baseline differs from previous benchmark');
    const pairedAgainstStrict = Object.fromEntries(Object.entries(modeRows).map(([m,rows]) => {
      const deltas = rows.map((row,i)=>strictRows[i].readyMs-row.readyMs).sort((a,b)=>a-b);
      // A modeled improvement has positive delta. Ignore only tiny float differences.
      const threshold = 1e-6;
      const improved = deltas.filter(d=>d>threshold).length;
      const slower = deltas.filter(d=>d< -threshold).length;
      const percentile = p => +deltas[Math.ceil(p*deltas.length)-1].toFixed(2);
      return [m,{improved,tied:trials-improved-slower,slower,
        improvementMs:{p05:percentile(.05),p50:percentile(.50),p95:percentile(.95)}}];
    }));
    reports.push({ mode: 'simulated-shared-link', profile, trials, resultsVerified: true,
      assumptions: {
        aggregate: { memberIds: [...aggregateMembers], bytes: aggregateBytes, serverMs: aggregateServerMs,
          expensiveRejectedServerMs: expensiveAggregateServerMs, explicitlyDeclaredTrustedRead: true },
        runtimeSplit: { originalBytes: 128000, criticalBytes: 32000, deferredBytes: 96000,
          splitServerMs: [5,15], bytesPreserved: true },
        totalPayloadBytes: originalPayload,
      },
      compilerDecisions: decisions, pairedAgainstStrict,
      methods: {
        manual: baseline[profileIndex].methods.manual,
        'pulse-strict': strictSummary,
        ...Object.fromEntries(Object.entries(modeRows).map(([m,v]) => [m, summarize(v)])),
      },
    });
  }
  return reports;
}

const pair = stat => `${stat.p50}/${stat.p95}`;
function kibPair(stat) { return `${(stat.p50/1024).toFixed(2)}/${(stat.p95/1024).toFixed(2)}`; }
function printReport(reports) {
  console.log('TEZAM Pulse Capsule R&D — modeled payload/compute costs and a synthetic shared link, NOT real TEZAM/browser measurements.');
  console.log('Baseline: prior manually optimized parallel scheduler and Pulse strict on the original graph. Same authoritative fixture result and total payload; all optional work still completes.');
  console.log('The baseline is NOT a hand-coded version of the same aggregate/split transformation; this experiment tests selection of declared candidates, not algorithmic superiority over the exact same manual plan.');
  console.log('Trusted read-only aggregate: six reads -> one declared endpoint (33.6 kB, 228ms modeled server compute).');
  console.log('Authorization status is a modeled read; real server verifies all operations normally; no credentials or auth mutation in output.');
  console.log('Declared runtime split: 128 kB -> 32 kB critical + 96 kB deferred. This is a hypothetical app design, not an automatic JS splitter.');
  console.log('Expensive candidate: 20s compute; verify rejection and execute fallback. p50/p95 are nearest-rank across deterministic seeds, not confidence intervals.');
  console.log('Same virtual network model as original benchmark (no DNS/TLS/packet loss/cache/headers/CPU contention).');
  for (const report of reports) {
    const { profile, trials } = report;
    console.log(`\n${profile.name}: RTT=${profile.rttMs}ms down=${profile.downKbps}kb/s, ${trials} paired trials`);
    console.table(Object.fromEntries(Object.entries(report.methods).map(([m,v])=>[m,{
      'ready ms p50/p95': pair(v.readyMs), 'full ms p50/p95': pair(v.completeMs),
      'ready req p50/p95': pair(v.requestsBeforeReady), 'ready KiB p50/p95': kibPair(v.payloadBytesBeforeReady),
      'full req p50/p95': pair(v.requests), 'full KiB p50/p95': kibPair(v.payloadBytes),
    }])));
    for (const [m,d] of Object.entries(report.compilerDecisions)) {
      console.log(`${m}: selected aggregate ${d.selectedCount}/${trials}; compiler estimate ${d.estimates.baselineMs.toFixed(2)} -> ${d.estimates.selectedMs.toFixed(2)} ms.`);
      const diff = (report.methods['pulse-strict'].readyMs.p50-report.methods[m].readyMs.p50) / report.methods['pulse-strict'].readyMs.p50*100;
      const manualDiff = (report.methods.manual.readyMs.p50-report.methods[m].readyMs.p50) / report.methods.manual.readyMs.p50*100;
      console.log(`  readiness median: ${diff.toFixed(1)}% improvement vs prior strict; ${manualDiff.toFixed(1)}% vs hand-optimized (negative = worse).`);
      const p=report.pairedAgainstStrict[m];
      console.log(`  paired against strict: ${p.improved} faster / ${p.tied} equal / ${p.slower} slower; improvement p05/p50/p95 = ${p.improvementMs.p05}/${p.improvementMs.p50}/${p.improvementMs.p95}ms.`);
    }
    console.log('All original fixture outputs equivalent and authorized; same full payload; no hidden skipped deferred work.');
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  const n = args.find(arg=>arg.startsWith('--trials='));
  try {
    const reports = await capsuleBenchmark({ trials: n ? Number(n.slice(9)) : 30 });
    if (args.includes('--json')) console.log(JSON.stringify(reports, null, 2));
    else printReport(reports);
  } catch (error) {
    console.error(error);
    process.exitCode = 1;
  }
}
