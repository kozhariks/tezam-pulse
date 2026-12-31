import {test} from 'node:test';
import assert from 'node:assert/strict';
import {PulseScheduler, PulseStaleGenerationError} from '../src/scheduler.mjs';

const tick = () => new Promise(resolve => setImmediate(resolve));
function deferred() {
  let resolve, reject;
  const promise = new Promise((ok, no) => {resolve = ok; reject = no;});
  return {promise, resolve, reject};
}
const task = (id, opts = {}) => ({id, run: () => id, ...opts});

// Invalid inputs fail before calling any task, even otherwise valid independent tasks.
test('validates duplicate ids, missing and duplicate dependencies, cycles, and bad task attributes', async () => {
  const scheduler = new PulseScheduler();
  let count = 0;
  const a = task('a', {run() {count += 1;}});
  await assert.rejects(scheduler.run([a, task('a')]), /Duplicate/);
  await assert.rejects(scheduler.run([a, task('b', {deps: ['missing']})]), /Missing/);
  await assert.rejects(scheduler.run([a, task('b', {deps: ['a','a']})]), /Duplicate dependency/);
  await assert.rejects(scheduler.run([a, task('b', {deps: ['c']}), task('c', {deps: ['b']})]), /cycle/);
  await assert.rejects(scheduler.run([task('self', {deps: ['self']})]), /cycle/);
  await assert.rejects(scheduler.run([a, task('b', {priority: 'random'})]), /priority/);
  await assert.rejects(scheduler.run([a, task('b', {estimateMs: Infinity})]), /estimateMs/);
  await assert.rejects(scheduler.run([a, {id:'b', run:null}]), /run function/);
  await assert.rejects(scheduler.run([a, task('b', {deps: 'a'})]), /dependencies/);
  await assert.rejects(scheduler.run([a], {signal:{}}), /AbortSignal/);
  await assert.rejects(scheduler.run([a], {generation:-1}), /generation/);
  await assert.rejects(scheduler.run([a, task('  ')]), /id/);
  assert.equal(count, 0);
  assert.throws(() => new PulseScheduler({concurrency: 0}), /concurrency/);
});

test('runs independent tasks concurrently within capacity and honors explicit dependency results', async () => {
  let active = 0, peak = 0;
  const started = [];
  const gates = new Map(['a','b','c'].map(id => [id, deferred()]));
  const mk = id => task(id, {async run({results}) {
    assert.equal(results.size, 0);
    started.push(id);
    active += 1;
    peak = Math.max(peak, active);
    await gates.get(id).promise;
    active -= 1;
    return id.toUpperCase();
  }});
  const scheduler = new PulseScheduler({concurrency: 2});
  const promise = scheduler.run([
    mk('a'), mk('b'), mk('c'),
    task('d', {deps:['a','b','c'], run({results}) {
      assert.deepEqual([...results], [['a','A'], ['b','B'], ['c','C']]);
      return [...results.values()].join('');
    }}),
  ]);
  await tick();
  // a,b have equally long paths and declaration order provides deterministic ties.
  assert.deepEqual(started, ['a','b']);
  assert.equal(active, 2);
  gates.get('b').resolve();
  await tick();
  assert.deepEqual(started, ['a','b','c']);
  assert.equal(active, 2);
  gates.get('c').resolve();
  gates.get('a').resolve();
  const out = await promise;
  assert.equal(out.results.get('d'), 'ABC');
  assert.equal(peak, 2);
  assert.equal(out.events.filter(e => e.type === 'start').length, 4);
  assert.equal(out.events.filter(e => e.type === 'complete').length, 4);
  assert.equal(out.isCurrent(), true);
});

test('task dependency Map is isolated from other tasks and omits undeclared results', async () => {
  const scheduler = new PulseScheduler({concurrency: 1});
  const result = await scheduler.run([
    task('root', {run: () => 11}),
    task('hidden', {run: () => 99}),
    task('mutation', {deps:['root'], run({results}) {
      assert.equal(results.get('root'), 11);
      assert.equal(results.has('hidden'), false);
      results.set('root', -9);
      results.set('hidden', -9);
      return null;
    }}),
    task('reader', {deps:['root','mutation'], run({results}) {
      assert.deepEqual([...results], [['root',11],['mutation',null]]);
      return results.get('root');
    }}),
  ]);
  assert.equal(result.results.get('root'), 11);
  assert.equal(result.results.get('reader'), 11);
  assert.equal(result.results.get('hidden'), 99);
});

test('prioritizes critical prerequisites and longest estimated path before shorter critical work', async () => {
  const starts = [];
  const create = (id, opts = {}) => task(id, {run: () => {starts.push(id);}, ...opts});
  const scheduler = new PulseScheduler({concurrency:1});
  const result = await scheduler.run([
    create('background-first', {priority:'background', estimateMs:999}),
    create('visible-first', {priority:'visible', estimateMs:999}),
    create('critical-short', {priority:'critical', estimateMs:5}),
    create('critical-long-sink', {deps:['long-parent'], priority:'critical', estimateMs:20}),
    create('long-parent', {priority:'background', estimateMs:10}),
  ]);
  assert.deepEqual(starts, ['long-parent','critical-long-sink','critical-short','visible-first','background-first']);
  const event = result.events.find(e => e.taskId === 'long-parent' && e.type === 'start');
  assert.equal(event.priority, 'background');
  assert.equal(event.effectivePriority, 'critical');
});

test('relaxed readiness admits visible but not background work with spare critical slots', async () => {
  const started = [];
  const gate = deferred();
  const scheduler = new PulseScheduler({concurrency:4, strictReadiness:false});
  const promise = scheduler.run([
    task('background', {priority:'background', run: () => started.push('background')}),
    task('critical', {priority:'critical', async run() {started.push('critical'); await gate.promise;}}),
    task('visible', {run: () => started.push('visible')}),
    task('screen', {priority:'critical', deps:['critical'], run: () => started.push('screen')}),
  ]);
  await tick();
  assert.deepEqual(started, ['critical','visible']);
  gate.resolve();
  await promise;
  assert.deepEqual(started, ['critical','visible','screen','background']);
});

test('strict readiness is default: neither visible nor background competes with critical transfers', async () => {
  const started = [];
  const gate = deferred();
  const scheduler = new PulseScheduler({concurrency:4});
  const promise = scheduler.run([
    task('visible', {run: () => started.push('visible')}),
    task('background', {priority:'background', run: () => started.push('background')}),
    task('prerequisite', {priority:'visible', async run() {started.push('prerequisite'); await gate.promise;}}),
    task('critical-screen', {priority:'critical', deps:['prerequisite'], run: () => started.push('critical-screen')}),
  ]);
  await tick();
  assert.deepEqual(started, ['prerequisite']);
  gate.resolve();
  await promise;
  assert.deepEqual(started, ['prerequisite','critical-screen','visible','background']);
  assert.throws(() => new PulseScheduler({strictReadiness:'false'}), /strictReadiness/);
});

test('supports empty graphs, deterministic clock, immutable event metadata, and ignores observer faults', async () => {
  let now = 100;
  let observed = 0;
  const scheduler = new PulseScheduler({clock: () => now, onEvent(event) {
    observed += 1;
    assert.ok(Object.isFrozen(event));
    if (event.type === 'start') throw new Error('telemetry failure');
    return Promise.reject(new Error('async telemetry failure'));
  }});
  const empty = await scheduler.run([]);
  assert.equal(empty.results.size, 0);
  assert.deepEqual(empty.events, []);
  const out = await scheduler.run([task('a', {run() {now += 17; return 3;}})]);
  assert.equal(out.elapsedMs, 17);
  assert.equal(out.events[0].atMs, 0);
  assert.equal(out.events[0].time, 0);
  assert.equal(out.events[0].id, 'a');
  assert.equal(out.events[1].atMs, 17);
  assert.equal(out.results.get('a'),3);
  assert.equal(observed, 2);
  await tick(); // rejecting observer promises have been observed
});

test('first error aborts siblings, never starts dependants, and does not leak late rejection', async () => {
  const first = deferred();
  const second = deferred();
  let siblingSignal;
  let dependentStarted = false;
  const events = [];
  const scheduler = new PulseScheduler({concurrency:2, onEvent:e => events.push(e)});
  const run = scheduler.run([
    task('first', {run: () => first.promise}),
    task('second', {run: ({signal}) => {siblingSignal = signal; return second.promise;}}),
    task('dependent', {deps:['first'], run: () => {dependentStarted = true;}}),
  ]);
  const error = new Error('sensitive message should not be in telemetry');
  const rejected = assert.rejects(run, e => e === error);
  await tick();
  first.reject(error);
  await rejected;
  assert.equal(dependentStarted, false);
  assert.equal(siblingSignal.aborted, true);
  assert.equal(siblingSignal.reason, error);
  second.reject(new Error('late rejection'));
  await tick();
  assert.ok(events.some(e => e.taskId === 'first' && e.type === 'error'));
  assert.ok(events.some(e => e.taskId === 'second' && e.type === 'abort'));
  assert.ok(!JSON.stringify(events).includes('sensitive message'));
  assert.ok(!events.some(e => e.type === 'complete' || e.taskId === 'dependent'));
});

test('external cancellation is prompt even with a noncooperative task; no late commit', async () => {
  const controller = new AbortController();
  const delayed = deferred();
  let innerSignal;
  const events = [];
  const scheduler = new PulseScheduler({concurrency:1, onEvent:e => events.push(e)});
  let dependentStarted = false;
  const run = scheduler.run([
    task('delayed', {run: ({signal}) => {innerSignal = signal; return delayed.promise;}}),
    task('dependent', {deps:['delayed'], run: () => {dependentStarted = true;}}),
  ], {signal: controller.signal});
  const rejected = assert.rejects(run, e => e.name === 'AbortError');
  await tick();
  controller.abort();
  await rejected;
  assert.ok(innerSignal.aborted);
  delayed.resolve('must not commit');
  await tick();
  assert.equal(dependentStarted, false);
  assert.ok(!events.some(e => e.type === 'complete'));
  let preabortedStarted = false;
  await assert.rejects(scheduler.run([task('a', {run: () => {preabortedStarted = true;}})], {signal:controller.signal}), e => e.name === 'AbortError');
  assert.equal(preabortedStarted, false);
});

test('scoped latest run cancels older work, rejects reordered generations and guards later consumer commits', async () => {
  const gate = deferred();
  let oldSignal;
  const events = [];
  const scheduler = new PulseScheduler({onEvent:e => events.push(e)});
  const old = scheduler.run([task('old', {run:({signal}) => {oldSignal = signal; return gate.promise;}})], {scope:'tenant-opaque', generation:1});
  const rejected = assert.rejects(old, PulseStaleGenerationError);
  await tick();
  const newest = await scheduler.run([task('new', {run: ({generation}) => generation})], {scope:'tenant-opaque', generation:2});
  await rejected;
  assert.equal(oldSignal.aborted, true);
  gate.resolve('ignored');
  await tick();
  assert.ok(!events.some(e => e.taskId === 'old' && e.type === 'complete'));
  assert.equal(newest.results.get('new'), 2);
  assert.equal(newest.isCurrent(), true);
  await assert.rejects(scheduler.run([task('late')], {scope:'tenant-opaque', generation:1}), PulseStaleGenerationError);
  assert.equal(newest.isCurrent(), true);
  const auto = await scheduler.run([task('auto', {run: ({generation}) => generation})], {scope:'tenant-opaque'});
  assert.equal(auto.results.get('auto'), 3);
  assert.equal(newest.isCurrent(), false);
  assert.equal(auto.isCurrent(), true);
  assert.equal(scheduler.releaseScope('tenant-opaque'), true);
  assert.equal(auto.isCurrent(), false);
});

test('unscoped concurrent runs and distinct scopes remain independent', async () => {
  const scheduler = new PulseScheduler();
  const gateA = deferred(), gateB = deferred();
  const a = scheduler.run([task('a', {run: () => gateA.promise})]);
  const b = scheduler.run([task('b', {run: () => gateB.promise})]);
  gateB.resolve('B'); gateA.resolve('A');
  assert.equal((await a).results.get('a'), 'A');
  assert.equal((await b).results.get('b'), 'B');
  const resA = await scheduler.run([task('a')], {scope:'A', generation:1});
  const resB = await scheduler.run([task('b')], {scope:'B', generation:1});
  assert.equal(resA.isCurrent(), true);
  assert.equal(resB.isCurrent(), true);
});

test('a reentrant observer supersedes an old scope before the first task executes', async () => {
  let newer;
  let oldStarted = false;
  const scheduler = new PulseScheduler({onEvent(e) {
    if (e.taskId === 'old' && e.type === 'start') {
      newer = scheduler.run([task('new')], {scope:'route', generation:3});
    }
  }});
  await assert.rejects(scheduler.run([task('old', {run:() => {oldStarted = true;}})], {scope:'route', generation:2}), PulseStaleGenerationError);
  assert.equal(oldStarted, false);
  assert.equal((await newer).results.get('new'), 'new');
});

test('do not cancel an active scope when a replacement graph is invalid or preaborted', async () => {
  const scheduler = new PulseScheduler();
  const gate = deferred();
  const old = scheduler.run([task('old', {run:() => gate.promise})], {scope:'route', generation:1});
  await tick();
  await assert.rejects(scheduler.run([task('self', {deps:['self']})], {scope:'route', generation:2}), /cycle/);
  const aborter = new AbortController(); aborter.abort();
  await assert.rejects(scheduler.run([task('replacement')], {scope:'route', generation:2, signal:aborter.signal}));
  assert.equal(scheduler.releaseScope('route'), false);
  gate.resolve('valid');
  assert.equal((await old).results.get('old'), 'valid');
});

test('large DAG avoids recursion limits and preserves background progress', async () => {
  const count = 5000;
  const tasks = Array.from({length:count}, (_, index) => task(`n${index}`, {
    deps:index ? [`n${index-1}`] : [],
    priority:index === count - 1 ? 'critical' : 'background',
    run: ({results}) => index ? results.get(`n${index-1}`) + 1 : 0,
  }));
  tasks.push(task('unrelated-background', {priority:'background'}));
  const result = await new PulseScheduler({concurrency:4}).run(tasks);
  assert.equal(result.results.get(`n${count-1}`), count - 1);
  assert.equal(result.results.get('unrelated-background'), 'unrelated-background');
  assert.equal(result.events.length, (count + 1) * 2);
});

test('onReady provides an isolated readonly critical-closure snapshot before optional work runs', async () => {
  const delayed = deferred();
  const optional = deferred();
  let readiness;
  const timeline = [];
  const scheduler = new PulseScheduler({concurrency: 4});
  const resultPromise = scheduler.run([
    task('pre', {priority:'visible', run:() => 5}),
    task('screen', {priority:'critical', deps:['pre'], run:async ({results}) => {await delayed.promise; return results.get('pre') + 1;}}),
    task('optional', {priority:'visible', async run() {timeline.push('optional'); await optional.promise; return 7;}}),
  ], {onReady(value) {
    readiness = value;
    timeline.push('ready');
    assert.deepEqual([...value.results], [['pre',5],['screen',6]]);
    assert.equal(value.results.set, undefined);
    assert.equal(value.isCurrent(), true);
  }});
  await tick();
  assert.deepEqual(timeline, []);
  delayed.resolve();
  await tick();
  assert.deepEqual(timeline, ['ready','optional']);
  assert.equal(readiness.isCurrent(), true);
  optional.resolve();
  assert.equal((await resultPromise).results.get('optional'),7);
  assert.equal(readiness.isCurrent(), true);
});

test('empty critical closure fires before work, async callback rejection fails and cancels optional work', async () => {
  const deferredReadiness = deferred();
  const deferredTask = deferred();
  let ready, innerSignal;
  const log = [];
  const scheduler = new PulseScheduler();
  const promise = scheduler.run([task('optional', {run({signal}) {innerSignal = signal; log.push('task'); return deferredTask.promise;}})], {
    onReady(snapshot) {
      ready = snapshot;
      log.push('ready');
      assert.equal(snapshot.results.size, 0);
      return deferredReadiness.promise;
    },
  });
  const error = new Error('render failed');
  const rejected = assert.rejects(promise, e => e === error);
  await tick();
  assert.deepEqual(log, ['ready','task']);
  deferredReadiness.reject(error);
  await rejected;
  assert.equal(innerSignal.aborted, true);
  assert.equal(ready.isCurrent(), false);
  deferredTask.reject(new Error('late'));
  await tick();
});

test('ready callback is observed before completion and invalidated by a new scope generation', async () => {
  const scheduler = new PulseScheduler();
  const delayed = deferred();
  let ready;
  let succeeded = false;
  const promise = scheduler.run([task('first', {priority:'critical'})], {scope:'route', generation:1, onReady(snapshot) {ready = snapshot; return delayed.promise;}});
  promise.then(() => {succeeded = true;}, () => {});
  const rejected = assert.rejects(promise, PulseStaleGenerationError);
  await tick();
  assert.equal(ready.isCurrent(),true);
  assert.equal(succeeded,false);
  const next = await scheduler.run([task('new')], {scope:'route', generation:2});
  await rejected;
  assert.equal(ready.isCurrent(),false);
  delayed.reject(new Error('late callback'));
  await tick();
  assert.equal(next.isCurrent(),true);
});

test('synchronous readiness callback failure prevents optional task invocation', async () => {
  const scheduler = new PulseScheduler();
  let called = false;
  await assert.rejects(scheduler.run([task('critical',{priority:'critical'}), task('optional',{run:()=>{called=true;}})], {onReady(){throw new Error('ready failure');}}), /ready failure/);
  assert.equal(called,false);
});
