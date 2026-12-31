import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compileActionFrontier, readFrontier, FrontierError } from '../src/action-frontier.mjs';

const scope = {};
const version = 'model-1';
const ctx = { scope, version };
const readCtx = { version };
const obsSchema = { view: 'string' };
const observe = data => ({ view: data.view });
const action = (id, authorize, transition) => ({ id, kind: 'read', authorize, transition });
const state = (id, view, links = {}, secret = `internal-private-${id}`) => ({ id, data: { view, links, secret } });
const nextAction = action('next', data => Object.hasOwn(data.links, 'next'), data => data.links.next);
const backAction = action('back', data => Object.hasOwn(data.links, 'back'), data => data.links.back);
function model(overrides = {}) {
  return {
    states: [
      state('internal-a', 'home', { next: 'internal-x' }),
      state('internal-b', 'home', { next: 'internal-y' }),
      state('internal-a2', 'home', { next: 'internal-x' }),
      state('internal-x', 'detail', { next: 'internal-p', back: 'internal-a' }),
      state('internal-y', 'detail', { next: 'internal-q', back: 'internal-b' }),
      state('internal-p', 'low-price'),
      state('internal-q', 'high-price'),
      state('internal-denied', 'home'),
    ],
    actions: [nextAction, backAction], observationSchema: obsSchema, observe,
    horizon: 3, version, scope,
    ...overrides,
  };
}
function traces(alphabet, maxLen) {
  const out = [[]];
  let level = [[]];
  for (let h = 1; h <= maxLen; h++) {
    level = level.flatMap(prefix => alphabet.map(action => [...prefix, action]));
    out.push(...level);
  }
  return out;
}
function referenceRead(m, stateId, trace) {
  const internal = new Map(m.states.map(s => [s.id, s.data]));
  const actions = new Map(m.actions.map(a => [a.id, a]));
  let s = internal.get(stateId);
  for (let at = 0; at < trace.length; at++) {
    const a = actions.get(trace[at]);
    if (!a || !a.authorize(s)) return { status: 'denied', at };
    s = internal.get(a.transition(s));
  }
  return { status: 'ok', observation: m.observe(s), remaining: m.horizon - trace.length };
}

test('exact partition refinement: shallow equality, deeper distinction, authorization matters', () => {
  const m = model();
  const f = compileActionFrontier(m);
  assert.equal(f.equivalent('internal-a', 'internal-b', { ...ctx, horizon: 0 }), true);
  assert.equal(f.equivalent('internal-a', 'internal-b', { ...ctx, horizon: 1 }), true);
  assert.equal(f.equivalent('internal-a', 'internal-b', { ...ctx, horizon: 2 }), false);
  assert.equal(f.equivalent('internal-a', 'internal-a2', ctx), true);
  assert.equal(f.equivalent('internal-a', 'internal-denied', { ...ctx, horizon: 0 }), true);
  assert.equal(f.equivalent('internal-a', 'internal-denied', { ...ctx, horizon: 1 }), false);
  assert.deepEqual(f.stats.classCounts, [4, 6, 7, 7]);
  const wire = f.snapshot('internal-a', ctx);
  assert.deepEqual(wire, f.snapshot('internal-a2', ctx));
  const serialized = JSON.stringify(wire);
  assert(!serialized.includes('internal-'));
  assert(!serialized.includes('high-price'));
  assert.deepEqual(readFrontier(JSON.parse(serialized), ['next', 'next'], readCtx), {
    status: 'ok', observation: { view: 'low-price' }, remaining: 1,
  });
});

test('exhaustive oracle: all finite traces and equivalence pair checks for horizons 0..3', () => {
  for (let h = 0; h <= 3; h++) {
    const m = model({ horizon: h });
    const f = compileActionFrontier(m);
    const alphabet = m.actions.map(a => a.id).concat('undeclared');
    const paths = traces(alphabet, h);
    const signatures = new Map();
    for (const { id } of m.states) {
      const wire = JSON.parse(JSON.stringify(f.snapshot(id, ctx)));
      const signature = [];
      for (const path of paths) {
        const expected = referenceRead(m, id, path);
        assert.deepEqual(readFrontier(wire, path, readCtx), expected, `h=${h}; path=${path}`);
        signature.push(expected);
      }
      signatures.set(id, JSON.stringify(signature));
    }
    for (const a of m.states) for (const b of m.states) {
      assert.equal(f.equivalent(a.id, b.id, ctx), signatures.get(a.id) === signatures.get(b.id));
    }
    assert.equal(f.stats.classCount, new Set(signatures.values()).size);
  }
});

test('booking example: staff/internal calendar variants compress, available slots exact, commitments denied', () => {
  const states = [];
  for (let n = 0; n < 64; n++) {
    const id0 = `internal-day0-${n}`;
    const id1 = `internal-day1-${n}`;
    const view = (day, slots, next) => ({ day, slots, next, staff: `private-staff-${n}`, wage: n * 283 });
    states.push({ id: id0, data: view('2027-01-02', ['10:00', '11:30'], id1) });
    states.push({ id: id1, data: view('2027-01-03', n % 2 ? ['09:00'] : ['09:00', '14:00'], id0) });
  }
  const m = {
    states, actions: [action('other-day', () => true, data => data.next)],
    observationSchema: { day: 'string', slots: ['string'] },
    observe: data => ({ day: data.day, slots: data.slots }), horizon: 2, scope, version,
  };
  const f = compileActionFrontier(m);
  assert.equal(f.stats.stateCount, 128);
  assert.deepEqual(f.stats.classCounts, [3, 4, 4]);
  assert.equal(f.equivalent('internal-day0-0', 'internal-day0-2', ctx), true);
  assert.equal(f.equivalent('internal-day0-0', 'internal-day0-1', ctx), false);
  const wire = f.snapshot('internal-day0-0', ctx);
  assert.deepEqual(readFrontier(wire, ['other-day'], readCtx).observation, { day: '2027-01-03', slots: ['09:00', '14:00'] });
  assert.deepEqual(readFrontier(wire, ['commit-booking'], readCtx), { status: 'denied', at: 0 });
  assert.deepEqual(readFrontier(wire, ['other-day', 'other-day', 'other-day'], readCtx), { status: 'needs-refresh' });
  assert(!JSON.stringify(wire).includes('private-staff'));
  assert(!JSON.stringify(wire).includes('wage'));
  assert(!JSON.stringify(wire).includes('internal-day'));
  assert(wire.nodes.length <= 3);
});

test('catalog example: only projected prices/stock, same outcomes across hidden cost records', () => {
  const states = [];
  for (let n = 0; n < 200; n++) {
    states.push({ id: `internal-c-${n}`, data: { name: 'Latte', price: 600, available: n % 2 === 0, supplierCost: n + 234, alternate: `internal-c-${n ^ 1}` } });
  }
  const f = compileActionFrontier({
    states, actions: [action('alternate', () => true, d => d.alternate)],
    observationSchema: { name: 'string', price: 'integer', available: 'boolean' },
    observe: d => ({ name: d.name, price: d.price, available: d.available }), horizon: 4, scope, version,
  });
  assert.deepEqual(f.stats.classCounts, [2, 2, 2, 2, 2]);
  const wire = f.snapshot('internal-c-4', ctx);
  assert.deepEqual(readFrontier(wire, ['alternate'], readCtx).observation, { name: 'Latte', price: 600, available: false });
  assert(!JSON.stringify(wire).includes('supplierCost'));
  assert(!JSON.stringify(wire).includes('internal-c'));
  // Public graph contains only states reachable by this action sequence, not
  // the compiler's internal catalog records nor global class mappings.
  assert.equal(wire.nodes.length, 5);
});

test('scope identity and snapshot version invalidate old/mismatched context', () => {
  const f = compileActionFrontier(model());
  assert.throws(() => f.snapshot('internal-a', { scope: {}, version }), err => err.code === 'SCOPE_OR_VERSION_MISMATCH');
  assert.throws(() => f.equivalent('internal-a', 'internal-b', { scope, version: 'model-2' }), err => err.code === 'SCOPE_OR_VERSION_MISMATCH');
  assert.throws(() => f.snapshot('unknown', ctx), err => err.code === 'UNKNOWN_STATE');
  assert.deepEqual(readFrontier(f.snapshot('internal-a', ctx), [], { version: 'model-2' }), { status: 'stale' });
  assert.deepEqual(readFrontier(f.snapshot('internal-a', ctx), [], {}), { status: 'stale' });
});

test('sensitive extra/schema-mismatching output, accessors and malformed data fail closed', () => {
  assert.throws(() => compileActionFrontier(model({ observe: d => ({ view: d.view, token: d.secret }) })), err => err instanceof FrontierError && err.code === 'INVALID_OBSERVATION' && !err.message.includes('internal-private'));
  assert.throws(() => compileActionFrontier(model({ observe: () => ({ view: 14 }) })), err => err.code === 'INVALID_OBSERVATION');
  let accessCount = 0;
  assert.throws(() => compileActionFrontier(model({ observe: () => Object.defineProperty({}, 'view', { get: () => { accessCount++; return 'secret'; }, enumerable: true }) })), err => err.code === 'INVALID_OBSERVATION');
  assert.equal(accessCount, 0);
  assert.throws(() => compileActionFrontier(model({ observationSchema: JSON.parse('{"__proto__":"string"}') })), err => err.code === 'INVALID_SCHEMA');
  assert.throws(() => compileActionFrontier(model({ observe: () => { throw new Error('confidential-callback-value'); } })), err => err.code === 'OBSERVE_FAILED' && !err.message.includes('confidential-callback-value'));
});

test('explicit read only, authorize-before-transition, authorization type and unknown state validation', () => {
  let deniedCalls = 0;
  const denied = action('hidden', () => false, () => { deniedCalls++; throw new Error('should not execute'); });
  const f = compileActionFrontier(model({ actions: [denied] }));
  assert.equal(deniedCalls, 0);
  assert.deepEqual(readFrontier(f.snapshot('internal-a', ctx), ['hidden'], readCtx), { status: 'denied', at: 0 });
  assert.throws(() => compileActionFrontier(model({ actions: [{ ...nextAction, kind: 'write' }] })), err => err.code === 'INVALID_ACTION');
  assert.throws(() => compileActionFrontier(model({ actions: [{ ...nextAction, kind: undefined }] })), err => err.code === 'INVALID_ACTION');
  assert.throws(() => compileActionFrontier(model({ actions: [action('invalid', () => undefined, () => 'internal-a')] })), err => err.code === 'INVALID_AUTHORIZATION');
  assert.throws(() => compileActionFrontier(model({ actions: [action('invalid', () => true, () => 'unknown')] })), err => err.code === 'INVALID_TRANSITION');
  assert.throws(() => compileActionFrontier(model({ actions: [nextAction, nextAction] })), err => err.code === 'INVALID_ACTION');
});

test('model and wire complexity limits fail closed before work; invalid arrays and versions rejected', () => {
  let called = 0;
  assert.throws(() => compileActionFrontier(model({ limits: { maxCells: 1 }, observe: () => { called++; return { view: 'x' }; } })), err => err.code === 'MODEL_LIMIT');
  assert.equal(called, 0);
  assert.throws(() => compileActionFrontier(model({ limits: { maxStates: 10001 } })), err => err.code === 'INVALID_LIMITS');
  assert.throws(() => compileActionFrontier(model({ limits: { maxSnapshotBytes: 1 } })).snapshot('internal-a', ctx), err => err.code === 'SNAPSHOT_LIMIT');
  assert.throws(() => compileActionFrontier(model({ limits: { maxObservationBytes: 1 } })), err => err.code === 'OBSERVATION_LIMIT');
  assert.throws(() => compileActionFrontier(model({ states: [state('same', 'x'), state('same', 'x')] })), err => err.code === 'INVALID_STATE');
  assert.throws(() => compileActionFrontier(model({ states: new Array(3) })), err => err.code === 'INVALID_STATE');
  assert.throws(() => compileActionFrontier(model({ horizon: 99 })), err => err.code === 'INVALID_CONFIG');
});

test('zero horizon runs no action callbacks and canonicalizes projected object order', () => {
  let called = 0;
  const f = compileActionFrontier(model({
    states: [state('one', 'one'), state('two', 'two')],
    actions: [action('next', () => { called++; return true; }, () => { called++; return 'two'; })],
    observe: d => d.view === 'one' ? { a: 1, b: true } : { b: true, a: 1 },
    observationSchema: { b: 'boolean', a: 'integer' }, horizon: 0,
  }));
  assert.equal(called, 0);
  assert.equal(f.stats.classCount, 1);
  assert.deepEqual(f.snapshot('one', ctx), f.snapshot('two', ctx));
  assert.deepEqual(readFrontier(f.snapshot('one', ctx), ['next'], readCtx), { status: 'needs-refresh' });
});

test('reachable quotient merges equivalent branches versus an unrolled authorized action tree', () => {
  const states = [];
  for (let i = 0; i < 32; i++) {
    states.push({ id: `internal-d0-${i}`, data: { day: 'today', slots: ['10:00'], i } });
    states.push({ id: `internal-d1-${i}`, data: { day: 'tomorrow', slots: ['11:00'], i } });
  }
  const actions = [
    action('earlier', () => true, d => `internal-d0-${(d.i + 1) % 32}`),
    action('later', () => true, d => `internal-d1-${(d.i + 2) % 32}`),
    action('today', () => true, d => `internal-d0-${(d.i + 3) % 32}`),
  ];
  const m = {
    states, actions, observe: d => ({ day: d.day, slots: d.slots }),
    observationSchema: { day: 'string', slots: ['string'] }, horizon: 4, scope, version,
  };
  const f = compileActionFrontier(m);
  const snapshot = f.snapshot('internal-d0-0', ctx);
  const paths = traces(actions.map(a => a.id), 4);
  assert.equal(paths.length, 121);
  assert.equal(snapshot.nodes.length, 9);
  assert.equal(f.stats.classCount, 2);
  for (const trace of paths) assert.deepEqual(readFrontier(snapshot, trace, readCtx), referenceRead(m, 'internal-d0-0', trace));
  const raw = { format: snapshot.format, version, horizon: m.horizon, root: 0, nodes: [] };
  const index = new Map(states.map(s => [s.id, s.data]));
  function unroll(stateId, remaining) {
    const id = raw.nodes.length;
    const data = index.get(stateId);
    const node = { observation: m.observe(data), edges: [] };
    raw.nodes.push(node);
    if (remaining > 0) for (const a of actions) node.edges.push([a.id, unroll(a.transition(data), remaining - 1)]);
    return id;
  }
  unroll('internal-d0-0', m.horizon);
  assert.equal(raw.nodes.length, 121);
  assert(JSON.stringify(snapshot).length < JSON.stringify(raw).length / 5);
});
