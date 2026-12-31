import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PulseObserver, sanitizeResourceEntry } from '../src/observe.mjs';

const planned = [
  { id: 'auth', priority: 'critical' },
  { id: 'company', priority: 'critical', deps: ['auth'] },
  { id: 'theme', priority: 'visible', deps: ['auth'] },
  { id: 'catalog', priority: 'critical', deps: ['company', 'theme'] },
  { id: 'telemetry', priority: 'background' },
];

function createRun() {
  let now = 100;
  const observer = new PulseObserver({ clock: () => now });
  observer.declareTasks(planned);
  const event = (type, id, atMs, extra = {}) => {
    now = 100 + atMs;
    const task = planned.find(t => t.id === id);
    observer.onEvent({ type, taskId: id, atMs, priority: task?.priority,
      deps: task?.deps ?? [], ...extra });
  };
  return { observer, event, setNow: value => { now = value; } };
}

const resource = {
  entryType: 'resource',
  name: 'https://private-user:pass@tenant.example.test/private/item?id=telegram-init-data#hash',
  initiatorType: 'fetch', startTime: 123.4567, duration: 85.1234,
  transferSize: 400, encodedBodySize: 350, decodedBodySize: 1000,
  serverTiming: [{ description: 'private trace' }],
  authorization: 'Bearer PRIVATE', body: 'SECRET',
};

test('measured critical path is explicit, excludes parallel work and identifies readiness target', () => {
  const { observer, event, setNow } = createRun();
  event('start', 'auth', 0);
  event('start', 'telemetry', 1);
  event('complete', 'auth', 20);
  event('start', 'company', 20);
  event('start', 'theme', 21);
  event('complete', 'theme', 35);
  event('complete', 'company', 60);
  event('start', 'catalog', 61);
  event('complete', 'catalog', 91);
  setNow(192);
  observer.markReady('catalog-ready', { dependsOn: ['catalog'] });
  event('complete', 'telemetry', 150);
  const report = observer.report();
  assert.equal(report.elapsedMs, 150);
  assert.equal(report.observed.maxConcurrency, 3);
  assert.equal(report.graph.coverage, 'declared-plan');
  assert.equal(report.graph.valid, true);
  assert.equal(report.graph.complete, true);
  // Longest measured chain overall: background task. Action readiness ignores it.
  assert.deepEqual(report.criticalPath.taskIds, ['telemetry']);
  assert.equal(report.criticalPath.durationMs, 149);
  const ready = report.readyMarkers[0];
  assert.equal(ready.timeMs, 92);
  assert.equal(ready.criticalPath.valid, true);
  assert.deepEqual(ready.criticalPath.taskIds, ['auth', 'company', 'catalog']);
  assert.equal(ready.criticalPath.durationMs, 90);
  assert.equal(report.graph.inferredEdgeCount, 0);
  assert.equal(report.edges.length, 4);
  assert(report.edges.every(edge => edge.source === 'declared'));
  assert.deepEqual(report.observed.taskCounts, { complete: 5 });
});

test('observed tasks only cannot claim whole-plan coverage; no observed causal edges inferred', () => {
  const observer = new PulseObserver({ clock: () => 0 });
  observer.onEvent({ type: 'start', id: 'a', time: 0, deps: [] });
  observer.onEvent({ type: 'complete', id: 'a', time: 2, deps: [] });
  observer.onEvent({ type: 'start', id: 'b', time: 2, deps: [] });
  observer.onEvent({ type: 'complete', id: 'b', time: 4, deps: [] });
  observer.markReady();
  const report = observer.report();
  assert.equal(report.graph.coverage, 'observed-tasks-only');
  assert.equal(report.edges.length, 0);
  assert.equal(report.readyMarkers[0].source, 'observed-marker');
  assert.equal('criticalPath' in report.readyMarkers[0], false);
});

test('unknown dependencies, a missing predecessor, and cycles do not fabricate a path', () => {
  const observer = new PulseObserver({ clock: () => 0 });
  observer.declareTasks([{ id: 'a', deps: ['missing'] }, { id: 'c', deps: ['d'] }, { id: 'd', deps: ['c'] }]);
  observer.onEvent({ type: 'start', id: 'a', atMs: 1 });
  observer.onEvent({ type: 'complete', id: 'a', atMs: 2 });
  observer.onEvent({ type: 'start', id: 'b', atMs: 3 });
  observer.onEvent({ type: 'complete', id: 'b', atMs: 4 });
  const report = observer.report();
  assert.equal(report.criticalPath.durationMs, null);
  assert.equal(report.graph.valid, false);
  assert.deepEqual(report.graph.missingDependencies, [{ from: 'missing', to: 'a' }]);
  assert.deepEqual(report.graph.unknownDependencyTasks, ['b']);
  assert.deepEqual(report.graph.cycleOrBlockedTasks.sort(), ['c', 'd']);
});

test('failed, aborted, skipped and incomplete tasks are not marked as successful paths', () => {
  const observer = new PulseObserver({ clock: () => 0 });
  observer.declareTasks([{ id: 'a' }, { id: 'b', deps: ['a'] }, { id: 'c' }, { id: 'd' }]);
  observer.onEvent({ type: 'start', taskId: 'a', atMs: 0 });
  observer.onEvent({ type: 'error', taskId: 'a', atMs: 3, error: 'PRIVATE_ERROR' });
  observer.onEvent({ type: 'task-skipped', id: 'b', time: 4 });
  observer.onEvent({ type: 'start', id: 'c', atMs: 0 });
  observer.onEvent({ type: 'abort', id: 'c', atMs: 4 });
  observer.onEvent({ type: 'run-abort', atMs: 4 });
  const report = observer.report();
  assert.equal(report.graph.complete, false);
  assert.equal(report.criticalPath.durationMs, null);
  assert.equal(report.observed.runAborted, true);
  assert.deepEqual(report.observed.taskCounts, { error: 1, abort: 1, skip: 1, planned: 1 });
  assert.equal(JSON.stringify(report).includes('PRIVATE_ERROR'), false);
});

test('invalid readiness timing and dependency timing violations flag incomplete evidence', () => {
  const observer = new PulseObserver({ clock: () => 0 });
  observer.declareTasks([{ id: 'a' }, { id: 'b', deps: ['a'] }]);
  observer.onEvent({ type: 'start', id: 'a', atMs: 0 });
  observer.onEvent({ type: 'start', id: 'b', atMs: 2 });
  observer.onEvent({ type: 'complete', id: 'a', atMs: 5 });
  observer.markReady('action-ready', { dependsOn: ['b'], atMs: 6 });
  observer.onEvent({ type: 'complete', id: 'b', atMs: 7 });
  const report = observer.report();
  assert.equal(report.graph.valid, false);
  assert.deepEqual(report.graph.timingViolations, [{ from: 'a', to: 'b' }]);
  assert.equal(report.readyMarkers[0].criticalPath.valid, false);
});

test('resource timing and event projection do not contain raw URLs, scopes or secrets', () => {
  const observer = new PulseObserver({ clock: () => 10 });
  observer.onEvent({ type: 'start', id: 'safe-task', deps: [], atMs: 0,
    scope: 'customer@example.org', generation: 'token-TEST', headers: { authorization: 'PRIVATE' }, request: resource });
  observer.onEvent({ type: 'complete', id: 'safe-task', atMs: 1, result: { private: 'SECRET' } });
  observer.recordResource(resource, { labelResource: sanitized => {
    assert.deepEqual(sanitized, { origin: 'https://tenant.example.test', initiatorType: 'fetch' });
    return 'api';
  } });
  observer.recordResource({ ...resource, name: 'data:text/plain,MY_DATUM' });
  observer.recordResource({ ...resource, name: 'blob:https://tenant.example.test/PRIVATE-ID' });
  observer.recordResource({ ...resource, initiatorType: 'privateinitiator' });
  const report = observer.report();
  const json = JSON.stringify(report);
  for (const secret of ['private-user', 'pass@', '/private/item', 'telegram-init-data', '#hash',
    'private trace', 'customer@example.org', 'token-TEST', 'PRIVATE', 'SECRET', 'MY_DATUM', 'privateinitiator']) {
    assert.equal(json.includes(secret), false, secret);
  }
  assert.equal(report.resources[0].origin, 'https://tenant.example.test');
  assert.equal(report.resources[0].label, 'api');
  assert.equal(report.resources[0].timingBasis, 'performance-time-origin');
  assert.equal(report.resources[0].startTimeMs, 123.457);
  assert.equal(report.resources[1].origin, null);
  assert.equal(report.resources[2].origin, null);
  assert.equal(report.resources[3].initiatorType, 'other');
  assert.equal(report.observed.reportedResourceTransferBytes, 1600);
});

test('origin opt-out and invalid resource timings are safe', () => {
  const observer = new PulseObserver({ includeResourceOrigin: false });
  observer.recordResource(resource);
  assert.equal(observer.report().resources[0].origin, null);
  assert.equal(sanitizeResourceEntry({ ...resource, startTime: Infinity }), null);
  assert.equal(sanitizeResourceEntry({ ...resource, entryType: 'navigation' }), null);
  assert.equal(sanitizeResourceEntry({ ...resource, transferSize: NaN }).transferBytes, null);
  assert.equal(sanitizeResourceEntry({ ...resource, name: 'invalid' }).origin, null);
  assert.equal(sanitizeResourceEntry({ get entryType() { throw new Error('test'); } }), null);
});

test('bounded collection and invalid IDs clearly mark the graph as incomplete', () => {
  const observer = new PulseObserver({ maxEvents: 2, clock: () => 0 });
  assert.equal(observer.onEvent({ type: 'start', id: 'https://example.test?token=SECRET' }), false);
  assert.equal(observer.markReady('https://example.test'), false);
  assert.equal(observer.onEvent({ type: 'start', id: 'a', atMs: 0, deps: [] }), true);
  assert.equal(observer.onEvent({ type: 'complete', id: 'a', atMs: 1 }), true);
  assert.equal(observer.markReady('ready'), false);
  assert.equal(observer.recordResource(resource), false);
  const report = observer.report();
  assert.equal(report.events.length, 2);
  assert.equal(report.readyMarkers.length, 0);
  assert.equal(report.diagnostics.droppedEvents, 1);
  assert.equal(report.diagnostics.droppedResources, 1);
  assert.equal(report.diagnostics.invalidLabels, 2);
  assert.equal(report.diagnostics.truncated, true);
  assert.equal(report.graph.valid, false);
  assert.equal(JSON.stringify(report).includes('SECRET'), false);
});

test('dependency truncation cannot be interpreted as a complete dependency graph', () => {
  const observer = new PulseObserver({ maxEvents: 5, clock: () => 0 });
  observer.onEvent({ type: 'start', id: 'a', atMs: 0, deps: ['b', 'c', 'd', 'e', 'f', 'g'] });
  observer.onEvent({ type: 'complete', id: 'a', atMs: 1 });
  const report = observer.report();
  assert.equal(report.graph.valid, false);
  assert.equal(report.graph.complete, false);
  assert.equal(report.diagnostics.droppedDependencies, 1);
  assert.equal(report.waterfall[0].dependenciesDeclared, false);
});

test('PerformanceObserver can be enabled explicitly, drained, and disconnected idempotently', () => {
  let fake;
  class FakePerformanceObserver {
    constructor(cb) { this.cb = cb; fake = this; }
    observe(options) { this.options = options; }
    takeRecords() { return [{ ...resource, name: 'https://example.net/private' }]; }
    disconnect() { this.disconnected = true; }
  }
  const observer = new PulseObserver();
  const stop = observer.observeResources({ PerformanceObserver: FakePerformanceObserver });
  assert.deepEqual(fake.options, { type: 'resource', buffered: true });
  fake.cb({ getEntries: () => [resource] });
  assert.equal(observer.observeResources({ PerformanceObserver: FakePerformanceObserver }), stop);
  stop(); stop();
  assert.equal(fake.disconnected, true);
  assert.equal(observer.report().resources.length, 2);
  observer.observeResources({ PerformanceObserver: FakePerformanceObserver });
  assert.deepEqual(fake.options, { type: 'resource', buffered: false });
  observer.stopResources();
  assert.equal(observer.report().resources.length, 3);
});

test('fallback support for entryTypes and lack of browser capability', () => {
  let fake;
  class OldObserver {
    constructor() { fake = this; }
    observe(options) { if (options.type) throw new Error('unsupported'); this.options = options; }
    disconnect() { this.disconnected = true; }
  }
  const observer = new PulseObserver();
  assert.equal(observer.observeResources({ PerformanceObserver: null }), null);
  const stop = observer.observeResources({ PerformanceObserver: OldObserver });
  assert.deepEqual(fake.options, { entryTypes: ['resource'] });
  stop();
  assert.equal(fake.disconnected, true);
});

test('report is fresh serializable data and duplicate starts are flagged', () => {
  const observer = new PulseObserver({ clock: () => 0 });
  observer.onEvent({ type: 'start', id: 'a', atMs: 0, deps: [] });
  observer.onEvent({ type: 'start', id: 'a', atMs: 1, deps: [] });
  observer.onEvent({ type: 'complete', id: 'a', atMs: 2 });
  const first = observer.report();
  assert.equal(first.graph.valid, false);
  assert.deepEqual(first.diagnostics.anomalies, [{ type: 'duplicate-start', id: 'a' }]);
  assert.doesNotThrow(() => JSON.stringify(first));
  first.waterfall[0].deps.push('fake');
  first.events[0].deps.push('fake');
  assert.deepEqual(observer.report().waterfall[0].deps, []);
  assert.deepEqual(observer.report().events[0].deps, []);
});

test('passive resource flood cannot crowd out explicit scheduler evidence', () => {
  const observer = new PulseObserver({ maxEvents: 3, clock: () => 0 });
  for (let i = 0; i < 3; i++) observer.recordResource(resource);
  observer.declareTasks([{ id: 'a' }]);
  observer.onEvent({ type: 'start', id: 'a', atMs: 0 });
  observer.onEvent({ type: 'complete', id: 'a', atMs: 2 });
  const report = observer.report();
  assert.equal(report.resources.length, 0);
  assert.equal(report.diagnostics.droppedResources, 3);
  assert.equal(report.diagnostics.droppedEvents, 0);
  assert.equal(report.graph.valid, true);
  assert.equal(report.criticalPath.durationMs, 2);
});

test('observer consumes the actual PulseScheduler event contract and critical promotion', async () => {
  const { PulseScheduler } = await import('../src/scheduler.mjs');
  let tick = 0;
  const clock = () => tick;
  const observer = new PulseObserver({ clock });
  const tasks = [
    { id: 'data', priority: 'background', run: () => { tick += 4; return { private: 'DO-NOT-EXPORT' }; } },
    { id: 'visible', priority: 'critical', deps: ['data'], run: ({ results }) => {
      assert.equal(results.get('data').private, 'DO-NOT-EXPORT');
      tick += 8;
      return 2;
    } },
  ];
  observer.declareTasks(tasks);
  const scheduler = new PulseScheduler({ clock, onEvent: observer.onEvent });
  const outcome = await scheduler.run(tasks, { scope: 'DO-NOT-EXPORT', generation: 1 });
  observer.markReady('usable', { dependsOn: ['visible'], atMs: outcome.elapsedMs });
  const report = observer.report();
  assert.equal(report.graph.valid, true);
  assert.equal(report.waterfall[0].priority, 'background');
  assert.equal(report.waterfall[0].effectivePriority, 'critical');
  assert.equal(report.elapsedMs, 12);
  assert.deepEqual(report.criticalPath.taskIds, ['data', 'visible']);
  assert.equal(report.readyMarkers[0].criticalPath.durationMs, 12);
  assert.equal(JSON.stringify(report).includes('DO-NOT-EXPORT'), false);
});
