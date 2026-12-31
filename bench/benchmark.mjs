/**
 * Pulse R&D benchmark: simulated shared link + measured local Node timers.
 * No internet requests. No production TEZAM data. Run with
 * node bench/benchmark.mjs [--json] [--virtual-only] [--trials=30]
 */
import { performance } from 'node:perf_hooks';
import { setImmediate as tick, setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { PulseScheduler } from '../src/scheduler.mjs';
import { catalogSpecs, catalogTasks, ACTION_READY, expectedFirstAction } from '../examples/catalog.mjs';

export const profiles = Object.freeze([
  Object.freeze({ name: 'good', rttMs: 40, downKbps: 20_000, jitter: 0.15 }),
  Object.freeze({ name: 'slow-4g-model', rttMs: 300, downKbps: 1_600, jitter: 0.20 }),
  Object.freeze({ name: '2g-model', rttMs: 450, downKbps: 250, jitter: 0.28 }),
]);
// These are explicitly defined profiles, not Chrome/DevTools preset replicas.
export const concurrency = 4;

// Stable jitter by trial + task ID, independent of start/order/strategy.
function randomUnit(seed, id) {
  let h = (seed ^ 2166136261) >>> 0;
  for (const c of id) h = Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0;
  h ^= h >>> 16; h = Math.imul(h, 0x7feb352d) >>> 0; h ^= h >>> 15;
  return (h >>> 0) / 4294967296;
}
function serviceDelay(profile, spec, seed) {
  const base = (spec.bytes ? profile.rttMs : 0) + spec.serverMs;
  return base * (1 + (2 * randomUnit(seed, spec.id) - 1) * profile.jitter);
}
function simpleEstimate(profile, spec) {
  return (spec.bytes ? profile.rttMs + spec.bytes / (profile.downKbps / 8) : 0) + spec.serverMs;
}
function sortedValue(value) {
  if (Array.isArray(value)) return value.map(sortedValue);
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, sortedValue(value[key])]));
  }
  return value;
}
function fingerprint(results) {
  return JSON.stringify([...results].sort(([a],[b]) => a.localeCompare(b)).map(([id,value]) => [id, sortedValue(value)]));
}
function assertFirstAction(value) {
  if (JSON.stringify(sortedValue(value)) !== JSON.stringify(sortedValue(expectedFirstAction))) {
    throw new Error('first actionable state differs from expected fixture');
  }
}

class Accounting {
  constructor(profile, seed) {
    this.profile = profile; this.seed = seed;
    this.issued = 0; this.completed = 0; this.deliveredBytes = 0; this.ready = null;
  }
  estimate(spec) { return simpleEstimate(this.profile, spec); }
  markReady(value) {
    if (this.ready) throw new Error('first-action marker emitted twice');
    assertFirstAction(value);
    this.ready = { readyMs: this.now(), requestsBeforeReady: this.issued,
      completedRequestsBeforeReady: this.completed, payloadBytesBeforeReady: Math.round(this.deliveredBytes) };
  }
  metrics() {
    if (!this.ready) throw new Error('first-action marker missing');
    return { ...this.ready, completeMs: this.now(), requests: this.issued,
      completedRequests: this.completed, payloadBytes: Math.round(this.deliveredBytes) };
  }
}

/** A deterministic discrete-event link: each request waits RTT+service latency,
 * then active response transfers equally share one bottleneck downlink.
 * This abstract model excludes DNS/TLS/packet loss, CPU contention, cache,
 * TCP slow-start, HTTP headers, priority of physical frames and real server load.
 */
export class VirtualLink extends Accounting {
  constructor(profile, seed) {
    super(profile, seed);
    this.time = 0;
    this.pending = [];
    this.rate = profile.downKbps / 8; // bytes/ms in decimal kilobits/s
  }
  now = () => this.time;
  request(spec) {
    if (spec.bytes) this.issued++;
    return new Promise((resolve) => this.pending.push({ readyAt: this.time + serviceDelay(this.profile, spec, this.seed),
      remaining: spec.bytes, network: Boolean(spec.bytes), transferring: false, resolve }));
  }
  advance() {
    if (!this.pending.length) return false;
    const epsilon = 1e-7;
    const active = this.pending.filter((v) => v.transferring);
    let next = Infinity;
    for (const p of this.pending) {
      if (!p.transferring) next = Math.min(next, p.readyAt);
    }
    if (active.length) {
      const bytesPerMs = this.rate / active.length;
      for (const p of active) next = Math.min(next, this.time + p.remaining / bytesPerMs);
      const dt = Math.max(0, next - this.time);
      for (const p of active) {
        const delivered = Math.min(p.remaining, dt * bytesPerMs);
        p.remaining -= delivered;
        this.deliveredBytes += delivered;
      }
    }
    this.time = Math.max(this.time, next);
    const keep = [], done = [];
    for (const p of this.pending) {
      if (!p.transferring && p.readyAt <= this.time + epsilon) p.transferring = true;
      if (p.transferring && p.remaining <= epsilon) {
        this.deliveredBytes += p.remaining; // eliminate bounded float drift
        p.remaining = 0;
        if (p.network) this.completed++;
        done.push(p);
      } else keep.push(p);
    }
    this.pending = keep;
    // Resolve only after committing state, so callbacks see one consistent clock.
    for (const p of done) p.resolve();
    return true;
  }
}

/** This mode measures actual Node timer/wall-clock overhead and scheduling,
 * scaled down for a quick local check. It uses hardware's local timers rather
 * than virtual time, with independent response delays (no shared link model).
 */
class RealTimers extends Accounting {
  constructor(profile, seed, scale = 0.025) {
    super(profile, seed);
    this.start = performance.now(); this.scale = scale;
  }
  now = () => performance.now() - this.start;
  estimate(spec) { return super.estimate(spec) * this.scale; }
  async request(spec) {
    if (spec.bytes) this.issued++;
    const modeledMs = serviceDelay(this.profile, spec, this.seed) + spec.bytes / (this.profile.downKbps / 8);
    await sleep(Math.max(1, Math.round(modeledMs * this.scale)));
    if (spec.bytes) this.completed++;
    this.deliveredBytes += spec.bytes;
  }
}

function depsMap(task, results) {
  return new Map(task.deps.map((id) => [id, results.get(id)]));
}

// Strong, separately implemented serial baseline: same tasks and exact output,
// natural topological order, no intentionally expensive extra calls.
async function serial(tasks) {
  const results = new Map();
  for (const task of tasks) {
    if (!task.deps.every((id) => results.has(id))) throw new Error(`bad serial fixture order for ${task.id}`);
    results.set(task.id, await task.run({ results: depsMap(task, results) }));
  }
  return results;
}

// Human-tuned baseline: explicit priority list and bounded Promise scheduling.
// A developer already knows which operations form the first-action closure;
// optional image/module work waits until first-action. This is intentionally a
// strong baseline, rather than handicapping manual Promise.all for Pulse.
const manualFirstOrder = Object.freeze(['shell', 'tenant', 'auth', 'runtime', 'styles', 'route',
  'catalog', 'price-availability', 'permissions', ACTION_READY]);
async function manualParallel(tasks) {
  const results = new Map();
  const order = new Map(manualFirstOrder.map((id, i) => [id, i]));
  const waiting = new Map(tasks.map((task) => [task.id, task]));
  const running = new Map();
  while (waiting.size || running.size) {
    const ready = [...waiting.values()].filter((task) =>
      task.deps.every((id) => results.has(id)) && (order.has(task.id) || results.has(ACTION_READY)));
    // Stable human-chosen order; remaining tasks retain fixture order.
    ready.sort((a, b) => (order.get(a.id) ?? Infinity) - (order.get(b.id) ?? Infinity));
    for (const task of ready) {
      if (running.size >= concurrency) break;
      waiting.delete(task.id);
      const promise = task.run({ results: depsMap(task, results) }).then((value) => {
        results.set(task.id, value);
        running.delete(task.id);
      });
      running.set(task.id, promise);
    }
    if (running.size) await Promise.race(running.values());
    else if (waiting.size) throw new Error('manual baseline could not make progress');
  }
  return results;
}

async function pulse(tasks, executor, strictReadiness) {
  const scheduler = new PulseScheduler({ concurrency, clock: executor.now, strictReadiness });
  const { results } = await scheduler.run(tasks);
  return results;
}

const methods = Object.freeze({ serial, manual: manualParallel,
  'pulse-relaxed': (tasks, executor) => pulse(tasks, executor, false),
  'pulse-strict': (tasks, executor) => pulse(tasks, executor, true),
});

async function runStrategy(method, executor) {
  const strategy = methods[method];
  if (!strategy) throw new Error('unknown strategy');
  const tasks = catalogTasks(executor);
  let finished = false, output, failure;
  const done = Promise.resolve().then(() => strategy(tasks, executor)).then((result) => {
    finished = true; output = result;
  }, (error) => { finished = true; failure = error; });
  if (executor instanceof VirtualLink) {
    let steps = 0;
    while (!finished) {
      // Let actual Promise chains drain before advancing to the next virtual event.
      await tick();
      if (finished) break;
      if (!executor.advance()) throw new Error(`benchmark deadlock: ${method}`);
      if (++steps > 10_000) throw new Error('virtual simulation exceeded event limit');
    }
  }
  await done;
  if (failure) throw failure;
  if (output.size !== catalogSpecs.length) throw new Error('not all tasks completed');
  assertFirstAction(output.get(ACTION_READY));
  const metrics = executor.metrics();
  if (metrics.requests !== metrics.completedRequests || metrics.readyMs > metrics.completeMs) {
    throw new Error('inconsistent benchmark accounting');
  }
  const bytes = catalogSpecs.reduce((sum, spec) => sum + spec.bytes, 0);
  if (metrics.payloadBytes !== bytes) throw new Error('incorrect total payload accounting');
  return { ...metrics, fingerprint: fingerprint(output) };
}

function percentile(values, p) {
  const n = [...values].sort((a,b) => a-b);
  // nearest-rank estimator, explicit and reproducible
  return n[Math.min(n.length - 1, Math.max(0, Math.ceil(p * n.length) - 1))];
}
export function summarize(rows) {
  if (!rows.length) throw new Error('no trials');
  const stats = {};
  for (const field of ['readyMs', 'completeMs', 'requestsBeforeReady', 'completedRequestsBeforeReady',
    'payloadBytesBeforeReady', 'requests', 'payloadBytes']) {
    const values = rows.map((row) => row[field]);
    stats[field] = { p50: +percentile(values, .50).toFixed(2), p95: +percentile(values, .95).toFixed(2) };
  }
  return stats;
}

export async function benchmark({ trials = 30, virtualOnly = false, realTrials = 5 } = {}) {
  if (!Number.isInteger(trials) || trials < 1 || trials > 10000) throw new Error('bad trial count');
  if (!Number.isInteger(realTrials) || realTrials < 1 || realTrials > 100) throw new Error('bad real trial count');
  const reports = [];
  for (const profile of profiles) {
    const rows = Object.fromEntries(Object.keys(methods).map((m) => [m, []]));
    for (let seed = 1; seed <= trials; seed++) {
      let expected;
      for (const method of Object.keys(methods)) {
        const row = await runStrategy(method, new VirtualLink(profile, seed));
        expected ??= row.fingerprint;
        if (row.fingerprint !== expected) throw new Error(`result mismatch (${profile.name}, ${seed}, ${method})`);
        rows[method].push(row);
      }
    }
    reports.push({ mode: 'simulated-shared-link', profile, trials, resultsVerified: true,
      methods: Object.fromEntries(Object.entries(rows).map(([m, v]) => [m, summarize(v)])) });
  }
  if (!virtualOnly) {
    const profile = profiles[1];
    const rows = Object.fromEntries(Object.keys(methods).map((m) => [m, []]));
    for (let seed = 1; seed <= realTrials; seed++) {
      let expected;
      for (const method of Object.keys(methods)) {
        const row = await runStrategy(method, new RealTimers(profile, seed));
        expected ??= row.fingerprint;
        if (row.fingerprint !== expected) throw new Error('timer benchmark result mismatch');
        rows[method].push(row);
      }
    }
    reports.push({ mode: 'measured-local-node-timers (2.5% time scale, no shared bandwidth)', profile,
      trials: realTrials, resultsVerified: true, methods: Object.fromEntries(Object.entries(rows).map(([m,v])=>[m,summarize(v)])) });
  }
  return reports;
}

function printReport(reports) {
  console.log('TEZAM Pulse research benchmark — synthetic fixture, not a TEZAM/live-internet speed claim');
  console.log('First action = authorized product state ready for opening the add-to-cart UI; not purchase/payment.');
  console.log('Same logical work, data and outputs; manual baseline explicitly defers optional tasks.');
  console.log('Relaxed Pulse admits visible optional tasks in spare slots; strict Pulse protects the action frontier.');
  console.log('All payload bytes modeled (headers/cache/DNS/TLS/loss excluded).');
  for (const report of reports) {
    const { mode, profile, trials } = report;
    console.log(`\n${mode}: ${profile.name}, RTT=${profile.rttMs}ms down=${profile.downKbps}kb/s, ${trials} trials`);
    console.table(Object.fromEntries(Object.entries(report.methods).map(([method,s])=>[method,{
      'ready p50 ms': s.readyMs.p50, 'ready p95 ms': s.readyMs.p95,
      'complete p50 ms': s.completeMs.p50, 'complete p95 ms': s.completeMs.p95,
      'requests before ready p50': s.requestsBeforeReady.p50, 'KiB before ready p50': +(s.payloadBytesBeforeReady.p50/1024).toFixed(2),
      'total requests': s.requests.p50, 'total KiB': +(s.payloadBytes.p50/1024).toFixed(2),
    }])));
    const manual = report.methods.manual.readyMs.p50;
    for (const method of ['pulse-relaxed','pulse-strict']) {
      const diff = (manual - report.methods[method].readyMs.p50) / manual * 100;
      if (Math.abs(diff) < 0.05) console.log(`${method} vs optimized manual first-action: effectively tied (<0.05% difference).`);
      else console.log(`${method} vs optimized manual first-action: ${Math.abs(diff).toFixed(1)}% ${diff > 0 ? 'lower latency' : 'higher latency (slower)'}.`);
    }
    console.log('Exact fixture outputs matched.');
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  const n = args.find((x) => x.startsWith('--trials='));
  try {
    const r = await benchmark({ trials: n ? Number(n.slice(9)) : 30, virtualOnly: args.includes('--virtual-only') });
    if (args.includes('--json')) console.log(JSON.stringify(r, null, 2));
    else printReport(r);
  } catch (error) {
    console.error(error);
    process.exitCode = 1;
  }
}
