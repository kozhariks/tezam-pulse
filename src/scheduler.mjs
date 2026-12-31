/**
 * Pulse's bounded, dependency-aware scheduler. A scheduler instance does not cache
 * request data and cannot authorize tasks. Each run is isolated; only explicitly
 * declared direct dependencies are exposed to a task. Concurrency is per run.
 */
const PRIORITIES = Object.freeze(['critical', 'visible', 'background']);
const MAX_GENERATION = Number.MAX_SAFE_INTEGER;

function defaultClock() {
  return typeof globalThis.performance?.now === 'function'
    ? globalThis.performance.now()
    : Date.now();
}

function abortError() {
  if (typeof DOMException === 'function') return new DOMException('Pulse run aborted', 'AbortError');
  const error = new Error('Pulse run aborted');
  error.name = 'AbortError';
  return error;
}

function reasonFor(signal) {
  return signal.reason === undefined ? abortError() : signal.reason;
}

export class PulseStaleGenerationError extends Error {
  constructor() {
    super('Pulse run superseded by a newer run in the same scope');
    this.name = 'PulseStaleGenerationError';
    this.code = 'PULSE_STALE_GENERATION';
  }
}

function safeErrorName(error) {
  // Avoid leaking messages, URLs, credentials or arbitrary exception fields to observers.
  try {
    const name = error?.name;
    if (['Error', 'TypeError', 'RangeError', 'AbortError', 'TimeoutError', 'PulseStaleGenerationError'].includes(name)) return name;
  } catch { /* a custom getter must not interfere with cleanup */ }
  return 'Error';
}

/** Snapshot and validate the graph before executing any task. */
function prepareGraph(tasks) {
  if (!Array.isArray(tasks)) throw new TypeError('Pulse tasks must be an array');
  const nodes = new Map();
  for (let index = 0; index < tasks.length; index += 1) {
    const task = tasks[index];
    if (task === null || typeof task !== 'object') throw new TypeError(`Invalid Pulse task at index ${index}`);
    const {id, run, deps = [], priority = 'visible', estimateMs = 1} = task;
    if (typeof id !== 'string' || id.trim().length === 0) throw new TypeError(`Invalid Pulse task id at index ${index}`);
    if (nodes.has(id)) throw new TypeError(`Duplicate Pulse task id: ${id}`);
    if (typeof run !== 'function') throw new TypeError(`Pulse task ${id} must have a run function`);
    if (!Array.isArray(deps) || deps.some(dep => typeof dep !== 'string')) throw new TypeError(`Invalid dependencies for Pulse task ${id}`);
    if (new Set(deps).size !== deps.length) throw new TypeError(`Duplicate dependency for Pulse task ${id}`);
    const rank = PRIORITIES.indexOf(priority);
    if (rank === -1) throw new TypeError(`Invalid priority for Pulse task ${id}`);
    if (!Number.isFinite(estimateMs) || estimateMs < 0) throw new TypeError(`Invalid estimateMs for Pulse task ${id}`);
    nodes.set(id, {
      id, run, deps: Object.freeze([...deps]), priority, rank, effectiveRank: rank,
      estimateMs, pathMs: estimateMs, index, children: [], remaining: deps.length,
    });
  }
  for (const node of nodes.values()) {
    for (const dependency of node.deps) {
      const parent = nodes.get(dependency);
      if (!parent) throw new TypeError(`Missing Pulse dependency ${dependency} for task ${node.id}`);
      parent.children.push(node);
    }
  }

  // Kahn topological sort avoids recursion limits. Keep actual remaining counts intact.
  const indegree = new Map([...nodes.values()].map(node => [node.id, node.deps.length]));
  const order = [...nodes.values()].filter(node => node.deps.length === 0);
  for (let cursor = 0; cursor < order.length; cursor += 1) {
    for (const child of order[cursor].children) {
      const count = indegree.get(child.id) - 1;
      indegree.set(child.id, count);
      if (count === 0) order.push(child);
    }
  }
  if (order.length !== nodes.size) throw new TypeError('Pulse dependency graph contains a cycle');

  // Propagate importance upstream. For same-tier tasks, favour the estimated
  // longest remaining path towards a descendant of that same importance.
  for (let i = order.length - 1; i >= 0; i -= 1) {
    const node = order[i];
    for (const child of node.children) node.effectiveRank = Math.min(node.effectiveRank, child.effectiveRank);
    let downstreamMs = 0;
    for (const child of node.children) {
      if (child.effectiveRank === node.effectiveRank) downstreamMs = Math.max(downstreamMs, child.pathMs);
    }
    node.pathMs = Math.min(Number.MAX_VALUE, node.estimateMs + downstreamMs);
  }
  return nodes;
}

// Read-only facade over a private copy. Values are not deep-frozen: tasks and
// consumers must treat them as immutable. Never expose the backing Map itself.
function readonlyMap(entries) {
  const map = new Map(entries);
  const view = Object.freeze({
    get size() { return map.size; },
    get: key => map.get(key), has: key => map.has(key),
    keys: () => map.keys(), values: () => map.values(), entries: () => map.entries(),
    [Symbol.iterator]: () => map[Symbol.iterator](),
    forEach(callback, thisArg) { map.forEach((value, key) => callback.call(thisArg, value, key, view)); },
  });
  return view;
}

function before(a, b) {
  return a.effectiveRank < b.effectiveRank
    || (a.effectiveRank === b.effectiveRank
      && (a.pathMs > b.pathMs || (a.pathMs === b.pathMs && a.index < b.index)));
}

class ReadyHeap {
  #items = [];
  get size() { return this.#items.length; }
  peek() { return this.#items[0]; }
  push(node) {
    const items = this.#items;
    let i = items.length;
    items.push(node);
    while (i > 0) {
      const parent = Math.floor((i - 1) / 2);
      if (!before(node, items[parent])) break;
      items[i] = items[parent];
      i = parent;
    }
    items[i] = node;
  }
  pop() {
    const items = this.#items;
    const first = items[0];
    const last = items.pop();
    if (items.length === 0) return first;
    let i = 0;
    while (i * 2 + 1 < items.length) {
      let child = i * 2 + 1;
      if (child + 1 < items.length && before(items[child + 1], items[child])) child += 1;
      if (!before(items[child], last)) break;
      items[i] = items[child];
      i = child;
    }
    items[i] = last;
    return first;
  }
}

/**
 * Each task is { id, deps?, priority?, estimateMs?, run(context) }.
 * `context.results` is a private Map of direct dependency results; declare every
 * dependency read. Treat dependency result values as immutable. `run` may be sync
 * or async, and must honour `context.signal` for cooperative cancellation.
 *
 * `strictReadiness` defaults to true: noncritical work is held until the critical
 * subgraph finishes, minimizing shared-link contention. Set false to admit visible
 * tasks in parallel with critical work on a proven sufficiently capable link.
 *
 * `run`'s optional `onReady` fires once when the effective-critical closure is
 * complete, before strict mode admits unrelated work. If there are no critical
 * tasks, it fires with an empty map before tasks begin, not a usability guarantee.
 * It may return a promise; final completion observes its success/failure, but
 * optional work does not wait on that promise. Check readiness.isCurrent() just
 * before applying state; failing callbacks abort the run, not committed effects.
 *
 * An optional, opaque `scope` makes runs exclusive (latest run wins). An optional
 * safe integer `generation` prevents older callers from replacing newer runs;
 * otherwise a scoped run assigns a monotonically increasing generation. Never
 * use sensitive information for an identifier or scope. The scheduler cannot
 * roll back side effects or interrupt a task that ignores its signal.
 */
export class PulseScheduler {
  #concurrency;
  #clock;
  #onEvent;
  #strictReadiness;
  #scopes = new Map();

  constructor({concurrency = 4, clock = defaultClock, onEvent, strictReadiness = true} = {}) {
    if (!Number.isSafeInteger(concurrency) || concurrency < 1) throw new TypeError('Pulse concurrency must be a positive safe integer');
    if (typeof clock !== 'function') throw new TypeError('Pulse clock must be a function');
    if (onEvent !== undefined && typeof onEvent !== 'function') throw new TypeError('Pulse onEvent must be a function');
    if (typeof strictReadiness !== 'boolean') throw new TypeError('Pulse strictReadiness must be boolean');
    this.#strictReadiness = strictReadiness;
    this.#concurrency = concurrency;
    this.#clock = clock;
    this.#onEvent = onEvent;
  }

  /** Release a finished scope's generation high-water mark, e.g. on unmount.
   * Never release a scope while callers might still apply previously returned data. */
  releaseScope(scope) {
    const record = this.#scopes.get(scope);
    if (!record || record.active) return false;
    return this.#scopes.delete(scope);
  }

  async run(tasks, {signal, scope, generation, onReady} = {}) {
    const nodes = prepareGraph(tasks);
    if (onReady !== undefined && typeof onReady !== 'function') throw new TypeError('Pulse onReady must be a function');
    if (signal !== undefined && (signal === null || typeof signal.aborted !== 'boolean'
      || typeof signal.addEventListener !== 'function' || typeof signal.removeEventListener !== 'function')) {
      throw new TypeError('Pulse signal must be an AbortSignal');
    }
    if (generation !== undefined && (!Number.isSafeInteger(generation) || generation < 0)) {
      throw new TypeError('Pulse generation must be a non-negative safe integer');
    }
    if (signal?.aborted) throw reasonFor(signal);

    // Evaluate caller-controlled clock before reading the current scope record.
    // If it aborts or starts another run, this invocation must respect that state.
    const initialTime = this.#clock();
    if (!Number.isFinite(initialTime)) throw new TypeError('Pulse clock must return a finite number');
    if (signal?.aborted) throw reasonFor(signal);
    const scoped = scope !== undefined;
    const previousRecord = scoped ? this.#scopes.get(scope) : undefined;
    if (scoped) {
      if (generation === undefined) {
        if (previousRecord?.generation === MAX_GENERATION) throw new RangeError('Pulse scope generation exhausted');
        generation = (previousRecord?.generation ?? 0) + 1;
      } else if (previousRecord && generation < previousRecord.generation) {
        throw new PulseStaleGenerationError();
      }
    }

    const controller = new AbortController();
    const scheduler = this;
    const token = Symbol('Pulse run');
    const ready = new ReadyHeap();
    const results = new Map();
    const running = new Map();
    const events = [];
    let criticalRemaining = 0;
    let finished = false;
    let successful = false;
    let readinessReached = false;
    let readinessPending = false;
    let lastAtMs = 0;
    for (const node of nodes.values()) {
      if (node.remaining === 0) ready.push(node);
      if (node.effectiveRank === 0) criticalRemaining += 1;
    }

    return new Promise((resolve, reject) => {
      function time() {
        // Observability must not corrupt an in-flight run if a custom clock fails.
        try {
          const candidate = scheduler.#clock() - initialTime;
          if (Number.isFinite(candidate)) lastAtMs = Math.max(lastAtMs, candidate);
        } catch { /* keep last finite monotonic time */ }
        return lastAtMs;
      }
      function emit(type, node, error) {
        const atMs = time();
        const event = Object.freeze({
          type, id: node?.id, taskId: node?.id, priority: node?.priority,
          effectivePriority: node ? PRIORITIES[node.effectiveRank] : undefined,
          deps: node?.deps, atMs, time: atMs, scope, generation,
          ...(error === undefined ? {} : {errorName: safeErrorName(error)}),
        });
        events.push(event);
        // An observer is telemetry only, including any returned rejecting promise.
        if (scheduler.#onEvent) {
          try { Promise.resolve(scheduler.#onEvent(event)).catch(() => {}); }
          catch { /* ignore observer errors */ }
        }
      }
      function cleanup() {
        signal?.removeEventListener('abort', externalAbort);
        const current = scoped ? scheduler.#scopes.get(scope) : undefined;
        if (current?.token === token) current.active = undefined;
      }
      function isCurrent() {
        return successful && !signal?.aborted && !controller.signal.aborted
          && (!scoped || scheduler.#scopes.get(scope)?.token === token);
      }
      function stop(error, failedNode, runEventType = 'abort') {
        if (finished) return;
        finished = true;
        if (failedNode) running.delete(failedNode.id);
        cleanup();
        controller.abort(error);
        if (failedNode) emit('error', failedNode, error);
        for (const node of running.values()) emit('abort', node, error);
        running.clear();
        if (!failedNode) emit(runEventType, undefined, error);
        reject(error);
      }
      function externalAbort() { stop(reasonFor(signal)); }
      function isReadinessCurrent() {
        return readinessReached && (!finished || successful) && !signal?.aborted && !controller.signal.aborted
          && (!scoped || scheduler.#scopes.get(scope)?.token === token);
      }
      function maybeReady() {
        if (finished || readinessReached || criticalRemaining > 0) return;
        readinessReached = true;
        if (!onReady) return;
        // Readiness is an application callback, not an observer event. It receives
        // only successful members of the declared critical closure, not any
        // unrelated visible result which finished early in relaxed mode.
        const snapshot = Object.freeze({
          results: readonlyMap([...nodes.values()]
            .filter(node => node.effectiveRank === 0)
            .map(node => [node.id, results.get(node.id)])),
          elapsedMs: time(), scope, generation, isCurrent: isReadinessCurrent,
        });
        if (finished || !isReadinessCurrent()) return;
        readinessPending = true;
        try {
          Promise.resolve(onReady(snapshot)).then(() => {
            readinessPending = false;
            pump();
          }, error => stop(error, undefined, 'error')).catch(error => stop(error, undefined, 'error'));
        } catch (error) { stop(error, undefined, 'error'); }
      }
      function complete() {
        if (finished) return;
        finished = true;
        successful = true;
        cleanup();
        const outcome = {
          results: new Map(results), events: Object.freeze([...events]), elapsedMs: time(),
          // A previously resolved result may be stale before a consumer applies it.
          // Check isCurrent() immediately before synchronous application/commit.
          isCurrent,
        };
        resolve(outcome);
      }
      function success(node, value) {
        if (finished) return; // A late or superseded task never commits data.
        running.delete(node.id);
        results.set(node.id, value);
        if (node.effectiveRank === 0) criticalRemaining -= 1;
        for (const child of node.children) {
          child.remaining -= 1;
          if (child.remaining === 0) ready.push(child);
        }
        emit('complete', node);
        pump();
      }
      function launch(node) {
        running.set(node.id, node);
        emit('start', node);
        // The extra microtask lets synchronous observers abort before task invocation;
        // attaching both handlers immediately prevents late unhandled rejections.
        Promise.resolve().then(() => {
          if (controller.signal.aborted) throw reasonFor(controller.signal);
          const dependencyResults = new Map(node.deps.map(id => [id, results.get(id)]));
          const execute = node.run;
          return execute({signal: controller.signal, results: dependencyResults, scope, generation});
        }).then(value => success(node, value), error => stop(error, node)).catch(error => stop(error));
      }
      function pump() {
        if (finished) return;
        maybeReady();
        while (!finished && ready.size > 0 && running.size < scheduler.#concurrency) {
          // On a slow/shared link, spare slots do not mean spare bandwidth. Strict
          // readiness (default) defers all noncritical work until the critical
          // subgraph is complete. Relaxed mode allows independent visible work,
          // still deferring true background work. Prerequisites inherit rank, so
          // this cannot deadlock; a finite DAG guarantees eventual progress.
          const deferredRank = scheduler.#strictReadiness ? 1 : 2;
          if (criticalRemaining > 0 && ready.peek().effectiveRank >= deferredRank) break;
          launch(ready.pop());
        }
        if (finished) return;
        if (results.size === nodes.size) {
          if (!readinessPending) complete();
        } else if (running.size === 0) stop(new Error('Pulse internal scheduling invariant failed'));
      }

      // Install our cancellation callback before superseding the previous run. A
      // re-entrant observer can start an even newer run; it will then cancel ours.
      if (scoped) {
        scheduler.#scopes.set(scope, {generation, token, active: () => stop(new PulseStaleGenerationError())});
        previousRecord?.active?.();
      }
      if (finished) return;
      signal?.addEventListener('abort', externalAbort, {once: true});
      if (signal?.aborted) externalAbort();
      else pump();
    });
  }
}
