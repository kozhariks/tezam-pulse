import { canonicalJSON, CanonicalDataError } from './verify.mjs';

export class SafeReadError extends Error {
  constructor(code) {
    super(code); // No original cause, raw descriptor, scope, URL, or credentials.
    this.name = code === 'ABORTED' ? 'AbortError' : 'SafeReadError';
    this.code = code;
  }
}
const safeError = code => new SafeReadError(code);
const fail = code => { throw safeError(code); };
const opName = /^[A-Za-z0-9_.:-]{1,100}$/;
const isObject = value => value !== null && (typeof value === 'object' || typeof value === 'function');
function isPlain(value) {
  if (!value || typeof value !== 'object') return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}
function ownValue(object, key) {
  const d = Object.getOwnPropertyDescriptor(object, key);
  if (!d) return undefined;
  if (!Object.hasOwn(d, 'value') || !d.enumerable) fail('INVALID_DESCRIPTOR');
  return d.value;
}
function dataError(error, fallback) {
  if (error instanceof CanonicalDataError && error.code === 'FORBIDDEN_FIELD') return safeError('FORBIDDEN_FIELD');
  return safeError(fallback);
}

/**
 * Safe scoped read adapter (no dependencies, browser/Node ESM).
 *
 * The app declares an allowlist of known SIDE-EFFECT-FREE GET operations and
 * supplies a trusted transport (`execute`) per operation. We never accept a
 * caller-provided URL, HTTP headers, raw credential, arbitrary fetch method,
 * or arbitrary code. `dedupe:true` promises duplicate concurrent invocations
 * are interchangeable within a route scope. Dedup is opt-in and in-flight
 * only; completed responses are never cached across calls. No automatic retry.
 *
 * Scope handles are opaque and unique; create a new scope on route, auth or
 * tenant change. Generations must strictly increase in a lane, including on
 * auth/tenant changes and after explicit invalidation. An older/equal generation
 * is rejected without disturbing the current scope. The previous default-lane
 * scope is invalidated automatically; pass a stable distinct object `lane`
 * for each independently mounted surface (a new lane starts a new counter).
 * `authContext` must be an opaque per-authenticated-session object identity, not
 * a token string. The operation must use the authoritative server's normal ACL
 * and tenant checks. Do NOT pass this private context to a telemetry logger.
 *
 *   const client = new SafeReadClient({operations:{catalog:{method:'GET',
 *     dedupe:true, execute:async({args,context,signal})=>...}}});
 *   const scope = client.createScope({tenant:'t1',authContext:session,generation:1});
 *   const items = await client.batch(scope,[{operation:'catalog',method:'GET',
 *     args:{category:'coffee'}}],{signal});
 *   client.invalidate(scope);
 *
 * batch aggregates/validates read operations and returns outputs in descriptor
 * order; this is NOT a single HTTP request by default. To exploit server-side
 * batching, register a trusted allowlisted aggregate operation with its own
 * endpoint/ACL; never implement a generic user-specified URL batch endpoint.
 */
export class SafeReadClient {
  #operations = new Map();
  #scopes = new WeakMap();
  #lanes = new WeakMap();
  #defaultLane = Object.freeze({});
  #forbiddenFields;
  #maxInFlight;

  constructor({ operations, forbiddenFields = [], maxInFlight = 64 } = {}) {
    if (!isPlain(operations) || !Array.isArray(forbiddenFields) || forbiddenFields.some(x => typeof x !== 'string') ||
      !Number.isSafeInteger(maxInFlight) || maxInFlight < 1 || maxInFlight > 1024) fail('INVALID_CONFIGURATION');
    this.#forbiddenFields = [...forbiddenFields];
    this.#maxInFlight = maxInFlight;
    for (const key of Reflect.ownKeys(operations)) {
      if (typeof key !== 'string' || !opName.test(key)) fail('INVALID_OPERATION');
      const def = ownValue(operations, key);
      if (!isPlain(def) || ownValue(def, 'method') !== 'GET' || typeof ownValue(def, 'execute') !== 'function') fail('INVALID_OPERATION');
      const dedupe = ownValue(def, 'dedupe');
      if (dedupe !== undefined && typeof dedupe !== 'boolean') fail('INVALID_OPERATION');
      this.#operations.set(key, Object.freeze({ execute: ownValue(def, 'execute'), dedupe: dedupe === true }));
    }
  }

  createScope({ tenant, authContext, generation, lane = this.#defaultLane } = {}) {
    if (typeof tenant !== 'string' || tenant.trim() !== tenant || !tenant.length || tenant.length > 200 ||
      !isObject(authContext) || !Number.isSafeInteger(generation) || generation < 0 || !isObject(lane)) fail('INVALID_CONTEXT');
    const old = this.#lanes.get(lane);
    if (old && generation <= old.generation) fail('STALE_GENERATION');
    const handle = Object.freeze(Object.create(null));
    const state = {
      active: true, context: Object.freeze({tenant, authContext, generation}), lane,
      dedupe: new Map(), pending: new Set(),
    };
    this.#scopes.set(handle, state);
    // Reserve the new generation BEFORE aborting the predecessor. An abort
    // listener can run synchronously and reenter createScope; installing first
    // prevents any earlier generation from overwriting its newer successor.
    this.#lanes.set(lane, {generation, handle});
    if (old?.handle) this.invalidate(old.handle);
    if (!state.active) fail('STALE_GENERATION');
    return handle;
  }

  invalidate(scope) {
    const state = this.#scopes.get(scope);
    if (!state) fail('INVALID_SCOPE');
    if (!state.active) return false;
    state.active = false;
    const current = this.#lanes.get(state.lane);
    if (current?.handle === scope) {
      // Keep only the lane-local numeric high-water mark, never credential or
      // tenant data. The WeakMap releases an abandoned non-default lane.
      this.#lanes.set(state.lane, {generation:current.generation, handle:null});
    }
    for (const flight of [...state.pending]) {
      this.#settle(state, flight, safeError('STALE_SCOPE'));
      flight.controller.abort();
    }
    // Revoke references to auth identity and tenant when scope is retired.
    state.context = undefined;
    state.lane = undefined;
    return true;
  }

  /** Call immediately before applying an async result to UI state. */
  isCurrent(scope) { return this.#scopes.get(scope)?.active === true; }

  #activeState(scope) {
    const state = this.#scopes.get(scope);
    if (!state) fail('INVALID_SCOPE');
    if (!state.active) fail('STALE_SCOPE');
    return state;
  }

  #prepare(descriptor) {
    if (!isPlain(descriptor)) fail('INVALID_DESCRIPTOR');
    for (const key of Reflect.ownKeys(descriptor)) {
      if (!['operation','method','args'].includes(key)) fail('INVALID_DESCRIPTOR');
      ownValue(descriptor,key); // Reject hidden props and accessors without invoking getters.
    }
    const operation = ownValue(descriptor,'operation');
    const method = ownValue(descriptor,'method');
    if (method !== 'GET' || typeof operation !== 'string' || !this.#operations.has(operation)) fail('INVALID_DESCRIPTOR');
    const def = this.#operations.get(operation);
    const args = ownValue(descriptor,'args');
    let encoded;
    try { encoded = canonicalJSON(args === undefined ? null : args, {forbiddenFields: this.#forbiddenFields}); }
    catch (error) { throw dataError(error, 'INVALID_DESCRIPTOR'); }
    return { operation, def, encoded, key: def.dedupe ? JSON.stringify([operation, encoded]) : null };
  }

  #validateSignal(signal) {
    if (signal !== undefined && !(signal instanceof AbortSignal)) fail('INVALID_SIGNAL');
    if (signal?.aborted) fail('ABORTED');
  }

  #settle(state, flight, error, encoded) {
    if (flight.done) return;
    flight.done = true;
    state.pending.delete(flight);
    if (flight.key !== null && state.dedupe.get(flight.key) === flight) state.dedupe.delete(flight.key);
    for (const subscriber of flight.subscribers) {
      if (subscriber.signal && subscriber.abort) subscriber.signal.removeEventListener('abort', subscriber.abort);
      if (error) subscriber.reject(error);
      else subscriber.resolve(JSON.parse(encoded)); // Each caller gets its own fresh result.
    }
    flight.subscribers.clear();
  }

  #subscribe(state, prepared, signal) {
    if (!state.active) fail('STALE_SCOPE');
    this.#validateSignal(signal);
    const {def, key, encoded} = prepared;
    let flight = key === null ? undefined : state.dedupe.get(key);
    let created = false;
    if (!flight) {
      if (state.pending.size >= this.#maxInFlight) fail('CAPACITY');
      flight = {key, controller: new AbortController(), subscribers:new Set(),done:false};
      state.pending.add(flight);
      if (key !== null) state.dedupe.set(key, flight);
      created = true;
    }
    const promise = new Promise((resolve,reject) => {
      const subscriber = {resolve,reject,signal,abort:undefined};
      flight.subscribers.add(subscriber);
      if (signal) {
        subscriber.abort = () => {
          if (!flight.subscribers.delete(subscriber)) return;
          signal.removeEventListener('abort', subscriber.abort);
          reject(safeError('ABORTED'));
          if (flight.subscribers.size === 0) {
            this.#settle(state,flight,safeError('ABORTED'));
            flight.controller.abort();
          }
        };
        signal.addEventListener('abort', subscriber.abort, {once:true});
        if (signal.aborted) subscriber.abort();
      }
    });
    if (created) {
      // Defer invocation until the subscriber exists, and consume every late
      // result/rejection even when the adapter ignores its cancellation signal.
      void Promise.resolve().then(async () => {
        if (flight.done || !state.active || flight.controller.signal.aborted) return;
        let result;
        try {
          result = await def.execute({args: JSON.parse(encoded), context:state.context, signal:flight.controller.signal});
        } catch {
          this.#settle(state,flight,safeError('READ_FAILED'));
          return;
        }
        if (flight.done) return;
        if (!state.active) { this.#settle(state,flight,safeError('STALE_SCOPE')); return; }
        let output;
        try { output = canonicalJSON(result,{forbiddenFields:this.#forbiddenFields}); }
        catch (error) { this.#settle(state,flight,dataError(error,'INVALID_RESPONSE')); return; }
        this.#settle(state,flight,undefined,output);
      }).catch(() => this.#settle(state,flight,safeError('READ_FAILED')));
    }
    return promise;
  }

  async read(scope, descriptor, {signal} = {}) {
    const state = this.#activeState(scope);
    this.#validateSignal(signal);
    const result = await this.#subscribe(state,this.#prepare(descriptor),signal);
    if (!state.active) fail('STALE_SCOPE');
    if (signal?.aborted) fail('ABORTED');
    return result;
  }

  async batch(scope, descriptors, {signal} = {}) {
    const state = this.#activeState(scope);
    this.#validateSignal(signal);
    if (!Array.isArray(descriptors) || descriptors.length > this.#maxInFlight) fail('INVALID_DESCRIPTOR');
    // Prepare everything before any transport invocation. Avoid sparse arrays,
    // which otherwise silently create holes in the operation list.
    if (Reflect.ownKeys(descriptors).length !== descriptors.length + 1) fail('INVALID_DESCRIPTOR');
    const preparations = [];
    for (let i = 0; i < descriptors.length; i++) {
      const d = Object.getOwnPropertyDescriptor(descriptors,String(i));
      if (!d || !Object.hasOwn(d,'value')) fail('INVALID_DESCRIPTOR');
      preparations.push(this.#prepare(d.value));
    }
    const controller = new AbortController();
    const forwardAbort = () => controller.abort();
    signal?.addEventListener('abort',forwardAbort,{once:true});
    if (signal?.aborted) controller.abort();
    // Start only if all subscription capacity is available. Duplicate requests
    // in the same scope consume one flight when dedupe is enabled.
    const newKeys = new Set();
    let newSingles = 0;
    for (const prepared of preparations) {
      if (prepared.key === null) newSingles++;
      else if (!state.dedupe.has(prepared.key)) newKeys.add(prepared.key);
    }
    try {
      if (state.pending.size + newSingles + newKeys.size > this.#maxInFlight) fail('CAPACITY');
      const reads = [];
      for (const preparation of preparations) {
        const p = this.#subscribe(state,preparation,controller.signal);
        // If later subscription creation fails synchronously, prior reads will
        // still be observed and canceled below.
        void p.catch(() => {});
        reads.push(p);
      }
      const results = await Promise.all(reads);
      if (!state.active) fail('STALE_SCOPE');
      if (controller.signal.aborted) fail('ABORTED');
      return results;
    } catch (error) {
      controller.abort();
      throw error instanceof SafeReadError ? error : safeError('READ_FAILED');
    } finally { signal?.removeEventListener('abort',forwardAbort); }
  }
}
