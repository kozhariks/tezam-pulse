/**
 * Pulse Action Frontier — experimental bounded-horizon observational quotient.
 *
 * Model: finite, immutable, deterministic snapshot S; explicitly authorized
 * PURE read/navigation transitions A; exact JSON observation O. For horizon h:
 *   q0(s) = O(s)
 *   q(h+1)(s) = ( O(s), [(a, qh(T(s,a))) for authorized a, sorted] ).
 * Equality of qh is exactly equality of all authorized traces of length <= h
 * (including denial at any prefix), relative to the declared model. This is
 * established partition refinement / behavioral equivalence, not a claim of a
 * new theorem. It does NOT derive a model from arbitrary source code.
 *
 * SECURITY: compile on the trusted server, with an explicit authorization model
 * and a public observation schema. Only include facts that the principal may
 * receive *now*, including all reachable future read observations up to h;
 * this artifact can be inspected without following the UX. Schema validation
 * verifies shape, NOT semantic secrecy or policy correctness. All callbacks
 * must be pure and deterministic; never pass network, DB writes, payment,
 * booking commitment, credentials, or other side effects. No action may mutate
 * authoritative state. The opaque scope is server-only and checked by identity.
 * Use request-private storage, a current snapshot/policy version and authenticated
 * transport. Invalidate/recompile whenever data or access changes. The wire
 * format is not signed and local readFrontier results are NOT authorization,
 * price/stock guarantees, or permission to commit anything. Server revalidates
 * real actions. Undeclared/denied operations fail closed; on horizon exhaustion
 * refresh from the authorized server.
 */
const FORMAT = 'pulse-action-frontier/v1';
const ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
const MAX_DEPTH = 16;
const MAX_ARRAY_LENGTH = 1000;
const MAX_RECORD_KEYS = 128;
const MAX_SINGLE_OBSERVATION_BYTES = 64 * 1024;
const HARD = Object.freeze({
  maxStates: 10000,
  maxActions: 128,
  maxHorizon: 16,
  maxCells: 2_000_000,
  maxObservationBytes: 16 * 1024 * 1024,
  maxSnapshotBytes: 16 * 1024 * 1024,
});
const DEFAULT = Object.freeze({
  maxStates: 2000,
  maxActions: 64,
  maxHorizon: 8,
  maxCells: 500_000,
  maxObservationBytes: 4 * 1024 * 1024,
  maxSnapshotBytes: 4 * 1024 * 1024,
});
const encoder = new TextEncoder();
const dangerousKey = key => key === '__proto__' || key === 'prototype' || key === 'constructor';
const validId = value => typeof value === 'string' && ID.test(value);
const own = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);
const isRecord = value => value !== null && typeof value === 'object' &&
  (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);

export class FrontierError extends Error {
  constructor(code) {
    // Never reflect state IDs, raw model values, callback errors or scope.
    super(`Pulse Action Frontier: ${code}`);
    this.name = 'FrontierError';
    this.code = code;
  }
}
const fail = code => { throw new FrontierError(code); };
const safeCall = (fn, data, code) => {
  try { return fn(data); } catch { return fail(code); }
};
const byteLength = str => encoder.encode(str).length;

function recordEntries(obj, code) {
  if (!isRecord(obj)) fail(code);
  const keys = Reflect.ownKeys(obj);
  if (keys.length > MAX_RECORD_KEYS || keys.some(k => typeof k !== 'string' || k.length > 128 || dangerousKey(k))) fail(code);
  return keys.sort().map(key => {
    const descriptor = Object.getOwnPropertyDescriptor(obj, key);
    if (!descriptor || !own(descriptor, 'value') || !descriptor.enumerable) fail(code);
    return [key, descriptor.value];
  });
}

function readArray(value, limit, code) {
  if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype || value.length > limit) fail(code);
  const ownKeys = Reflect.ownKeys(value);
  if (ownKeys.length !== value.length + 1) fail(code);
  return Array.from({ length: value.length }, (_, i) => {
    const d = Object.getOwnPropertyDescriptor(value, String(i));
    if (!d || !own(d, 'value') || !d.enumerable) fail(code);
    return d.value;
  });
}

/** A schema consists of primitive descriptors, a single-element array schema,
 * or a record of required fields. All unspecified fields are rejected. */
function compileSchema(schema, depth = 0, ancestors = new Set(), budget = { nodes: 10000 }) {
  if (depth > MAX_DEPTH || --budget.nodes < 0) fail('INVALID_SCHEMA');
  if (['string', 'number', 'integer', 'boolean', 'null'].includes(schema)) return { type: schema };
  if (schema === null || typeof schema !== 'object' || ancestors.has(schema)) fail('INVALID_SCHEMA');
  ancestors.add(schema);
  let result;
  if (Array.isArray(schema)) {
    const entries = readArray(schema, 1, 'INVALID_SCHEMA');
    if (entries.length !== 1) fail('INVALID_SCHEMA');
    result = { type: 'array', item: compileSchema(entries[0], depth + 1, ancestors, budget) };
  } else {
    const entries = recordEntries(schema, 'INVALID_SCHEMA');
    result = { type: 'record', entries: entries.map(([k, v]) => [k, compileSchema(v, depth + 1, ancestors, budget)]) };
  }
  ancestors.delete(schema);
  return result;
}

function normalizeObservation(value, schema, budget, depth = 0) {
  if (depth > MAX_DEPTH || --budget.nodes < 0) fail('OBSERVATION_LIMIT');
  const reject = () => fail('INVALID_OBSERVATION');
  switch (schema.type) {
    case 'null': return value === null ? null : reject();
    case 'boolean': return typeof value === 'boolean' ? value : reject();
    case 'string': {
      if (typeof value !== 'string') return reject();
      budget.chars -= value.length;
      if (budget.chars < 0) fail('OBSERVATION_LIMIT');
      return value;
    }
    case 'number': return typeof value === 'number' && Number.isFinite(value) ? (Object.is(value, -0) ? 0 : value) : reject();
    case 'integer': return Number.isSafeInteger(value) ? (Object.is(value, -0) ? 0 : value) : reject();
    case 'array': return Object.freeze(readArray(value, MAX_ARRAY_LENGTH, 'INVALID_OBSERVATION').map(v => normalizeObservation(v, schema.item, budget, depth + 1)));
    case 'record': {
      const entries = recordEntries(value, 'INVALID_OBSERVATION');
      if (entries.length !== schema.entries.length || entries.some(([k], i) => k !== schema.entries[i][0])) return reject();
      const result = {};
      entries.forEach(([key, val], i) => {
        result[key] = normalizeObservation(val, schema.entries[i][1], budget, depth + 1);
      });
      return Object.freeze(result);
    }
    default: return reject();
  }
}

function mergeLimits(overrides) {
  if (overrides === undefined) return DEFAULT;
  const limits = { ...DEFAULT };
  for (const [k, v] of recordEntries(overrides, 'INVALID_LIMITS')) {
    if (!own(HARD, k) || !Number.isSafeInteger(v) || v < 1 || v > HARD[k]) fail('INVALID_LIMITS');
    limits[k] = v;
  }
  return limits;
}

/** Compile a finite read-only interaction model into exact quotient classes.
 *
 * @param {object} config
 * @param {{id:string,data:unknown}[]} config.states server-side internal records
 * @param {{id:string,kind:'read',authorize:(data:unknown)=>boolean,transition:(data:unknown)=>string}[]} config.actions
 * @param {object|string|Array} config.observationSchema exact, allowlisted JSON shape
 * @param {(data:unknown)=>unknown} config.observe explicit trusted projection
 * @param {number} config.horizon maximum number of local pure read/navigation actions
 * @param {string} config.version non-secret opaque version, including policy version
 * @param {object} config.scope opaque request/principal identity, server-side only
 * @param {object} [config.limits] stricter/within-hard-cap resource bounds
 * @returns {{stats:object,snapshot:(stateId:string,context:object)=>object,equivalent:(a:string,b:string,context:object)=>boolean}}
 */
export function compileActionFrontier(config) {
  if (!isRecord(config)) fail('INVALID_CONFIG');
  const { observationSchema, observe, horizon, version, scope } = config;
  let { states, actions } = config;
  const limits = mergeLimits(config.limits);
  if (!validId(version) || scope === null || typeof scope !== 'object' ||
      !Number.isSafeInteger(horizon) || horizon < 0 || horizon > limits.maxHorizon || typeof observe !== 'function') fail('INVALID_CONFIG');
  if (!Array.isArray(states) || !Array.isArray(actions) || states.length === 0 ||
      states.length > limits.maxStates || actions.length > limits.maxActions ||
      states.length * (actions.length + 1) * (horizon + 1) > limits.maxCells) fail('MODEL_LIMIT');
  states = readArray(states, limits.maxStates, 'INVALID_STATE');
  actions = readArray(actions, limits.maxActions, 'INVALID_ACTION');
  const schema = compileSchema(observationSchema);
  const stateIndex = new Map();
  states.forEach((s, i) => {
    if (!isRecord(s) || !validId(s.id) || !own(s, 'data') || stateIndex.has(s.id)) fail('INVALID_STATE');
    stateIndex.set(s.id, i);
  });
  const actionIds = new Set();
  const sortedActions = actions.map(a => {
    if (!isRecord(a) || !validId(a.id) || a.kind !== 'read' || typeof a.authorize !== 'function' ||
        typeof a.transition !== 'function' || actionIds.has(a.id)) fail('INVALID_ACTION');
    actionIds.add(a.id);
    return { id: a.id, authorize: a.authorize, transition: a.transition };
  }).sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

  let observationBytes = 0;
  const observations = states.map(s => {
    const output = normalizeObservation(safeCall(observe, s.data, 'OBSERVE_FAILED'), schema,
      { nodes: MAX_SINGLE_OBSERVATION_BYTES, chars: MAX_SINGLE_OBSERVATION_BYTES });
    const encoded = JSON.stringify(output);
    const nBytes = byteLength(encoded);
    observationBytes += nBytes;
    if (nBytes > MAX_SINGLE_OBSERVATION_BYTES || observationBytes > limits.maxObservationBytes) fail('OBSERVATION_LIMIT');
    return output;
  });
  // Pre-evaluate a trusted pure model once, with deny-by-default authorization
  // checked *before* transitions. No user operations or callbacks retained in
  // the exposed interface. h=0 has no action frontier at all.
  const transitions = horizon === 0 ? states.map(() => []) : states.map(s => {
    const allowed = [];
    for (const a of sortedActions) {
      const decision = safeCall(a.authorize, s.data, 'AUTHORIZE_FAILED');
      if (typeof decision !== 'boolean') fail('INVALID_AUTHORIZATION');
      if (!decision) continue;
      const next = safeCall(a.transition, s.data, 'TRANSITION_FAILED');
      if (!validId(next) || !stateIndex.has(next)) fail('INVALID_TRANSITION');
      allowed.push([a.id, stateIndex.get(next)]);
    }
    return allowed;
  });

  // Each layer has the coarsest partition retaining exact observations and
  // action-labelled child partitions from the previous layer. Interning is
  // collision-free canonical JSON, not a probabilistic hash.
  const layers = [];
  for (let h = 0; h <= horizon; h++) {
    const prev = layers[h - 1];
    const intern = new Map();
    const classByState = new Array(states.length);
    const classes = [];
    for (let i = 0; i < states.length; i++) {
      const observation = observations[i];
      const edges = h === 0 ? [] : transitions[i].map(([id, nextIndex]) => [id, prev.classByState[nextIndex]]);
      const key = JSON.stringify([observation, edges]);
      let id = intern.get(key);
      if (id === undefined) {
        id = classes.length;
        classes.push({ observation, edges });
        intern.set(key, id);
      }
      classByState[i] = id;
    }
    layers.push({ classes, classByState });
  }
  const stats = Object.freeze({
    stateCount: states.length,
    actionCount: sortedActions.length,
    horizon,
    classCounts: Object.freeze(layers.map(l => l.classes.length)),
    classCount: layers[horizon].classes.length,
    observationBytes,
  });
  function checkScope(context) {
    if (!isRecord(context) || context.scope !== scope || context.version !== version) fail('SCOPE_OR_VERSION_MISMATCH');
  }
  function indexOf(id) {
    if (!validId(id) || !stateIndex.has(id)) fail('UNKNOWN_STATE');
    return stateIndex.get(id);
  }

  function equivalent(a, b, context) {
    checkScope(context);
    const h = context.horizon === undefined ? horizon : context.horizon;
    if (!Number.isSafeInteger(h) || h < 0 || h > horizon) fail('INVALID_HORIZON');
    return layers[h].classByState[indexOf(a)] === layers[h].classByState[indexOf(b)];
  }
  /** Emit only the reachable authorized quotient, re-indexing all classes so
   * wire IDs contain no internal ids, unreachable states or global class map. */
  function snapshot(stateId, context) {
    checkScope(context);
    const start = layers[horizon].classByState[indexOf(stateId)];
    const localIds = new Map();
    const queue = [];
    const output = [];
    const add = (h, id) => {
      const key = `${h}:${id}`;
      if (localIds.has(key)) return localIds.get(key);
      const nextId = queue.length;
      localIds.set(key, nextId);
      queue.push([h, id]);
      return nextId;
    };
    add(horizon, start);
    let estimatedBytes = 0;
    for (let i = 0; i < queue.length; i++) {
      const [h, id] = queue[i];
      const node = layers[h].classes[id];
      const edges = node.edges.map(([action, child]) => Object.freeze([action, add(h - 1, child)]));
      const wireNode = Object.freeze({ observation: node.observation, edges: Object.freeze(edges) });
      // Stop before accumulating the entire output if byte budget exceeded.
      estimatedBytes += byteLength(JSON.stringify(wireNode)) + 1;
      if (estimatedBytes > limits.maxSnapshotBytes) fail('SNAPSHOT_LIMIT');
      output.push(wireNode);
    }
    const wire = Object.freeze({ format: FORMAT, version, horizon, root: 0, nodes: Object.freeze(output) });
    if (byteLength(JSON.stringify(wire)) > limits.maxSnapshotBytes) fail('SNAPSHOT_LIMIT');
    return wire;
  }
  return Object.freeze({ stats, equivalent, snapshot });
}

/** Traverse a trusted authorized snapshot. Denied and unknown operations share
 * one result. `needs-refresh` means the finite horizon is exhausted or the
 * graph is invalid. No write operation or authority is executed here. Version
 * MUST come from a trusted current policy/data context, not the snapshot itself.
 */
export function readFrontier(wire, actionTrace, context) {
  const needsRefresh = () => ({ status: 'needs-refresh' });
  if (!isRecord(context) || !validId(context.version)) return { status: 'stale' };
  if (!isRecord(wire) || wire.format !== FORMAT || wire.version !== context.version) return { status: 'stale' };
  if (!Array.isArray(actionTrace) || !Number.isSafeInteger(wire.horizon) || wire.horizon < 0 || wire.horizon > HARD.maxHorizon ||
      !Array.isArray(wire.nodes) || wire.nodes.length === 0 || wire.nodes.length > HARD.maxStates * (HARD.maxHorizon + 1) ||
      wire.root !== 0 || actionTrace.length > wire.horizon) return needsRefresh();
  let index = 0;
  for (let h = 0; h <= actionTrace.length; h++) {
    const node = wire.nodes[index];
    if (!isRecord(node) || !Array.isArray(node.edges) || node.edges.length > HARD.maxActions || !own(node, 'observation')) return needsRefresh();
    if (h === actionTrace.length) return { status: 'ok', observation: node.observation, remaining: wire.horizon - h };
    const action = actionTrace[h];
    if (!validId(action)) return { status: 'denied', at: h };
    let found;
    const seen = new Set();
    for (const edge of node.edges) {
      if (!Array.isArray(edge) || edge.length !== 2 || !validId(edge[0]) || !Number.isSafeInteger(edge[1]) ||
          edge[1] < 0 || edge[1] >= wire.nodes.length || seen.has(edge[0])) return needsRefresh();
      seen.add(edge[0]);
      if (edge[0] === action) found = edge[1];
    }
    if (found === undefined) return { status: 'denied', at: h };
    index = found;
  }
  return needsRefresh();
}
