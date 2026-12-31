/**
 * Pulse Observe: opt-in, local, bounded instrumentation for one scheduler run.
 *
 * Usage:
 *   const observer = new PulseObserver();
 *   observer.declareTasks(tasks); // optional complete-plan evidence
 *   const stop = observer.observeResources(); // optional browser Resource Timing
 *   const scheduler = new PulseScheduler({ onEvent: observer.onEvent });
 *   await scheduler.run(tasks);
 *   observer.markReady('catalog-ready', { dependsOn: ['catalog'] });
 *   stop?.();
 *   const report = observer.report();
 *
 * Only stable, developer-authored identifiers should be used for task/dependency
 * IDs and labels. Do not put user, tenant, session, token, or URL data in them.
 * The collector never stores task values, errors, request headers/bodies,
 * scope or generation values, and never transmits telemetry itself. Resource
 * Timing defaults to HTTP(S) origin (no path/query/fragment/userinfo); origins
 * can also be disabled. A report remains local until an application deliberately
 * exports it. Critical paths use declared dependency edges and measured task
 * durations; browser Resource Timing is observational, not a proof of causality.
 */

const DEFAULT_LIMIT = 2_000;
const MAX_LABEL_LENGTH = 96;
const MAX_DEPS_PER_EVENT = 512;
const MAX_TOTAL_DEP_REFERENCES = 16_384;
const VALID_PRIORITY = new Set(['critical', 'visible', 'background']);
const RESOURCE_TYPES = new Set([
  'audio', 'beacon', 'body', 'css', 'early-hint', 'embed', 'fetch', 'frame',
  'iframe', 'icon', 'image', 'img', 'input', 'link', 'navigation', 'object',
  'ping', 'script', 'track', 'video', 'xmlhttprequest', 'font', 'other',
]);
const TERMINAL = new Set(['complete', 'error', 'abort', 'skip']);
const ALIASES = new Map([
  ['declare', 'declare'], ['declared', 'declare'], ['task-declare', 'declare'],
  ['task-declared', 'declare'], ['queued', 'queued'], ['queue', 'queued'],
  ['task-queued', 'queued'], ['scheduled', 'queued'], ['task-scheduled', 'queued'],
  ['start', 'start'], ['started', 'start'], ['task-start', 'start'], ['task-started', 'start'],
  ['complete', 'complete'], ['completed', 'complete'], ['task-complete', 'complete'],
  ['task-completed', 'complete'], ['finish', 'complete'], ['finished', 'complete'],
  ['task-finish', 'complete'], ['task-finished', 'complete'], ['success', 'complete'],
  ['task-success', 'complete'], ['end', 'complete'], ['task-end', 'complete'],
  ['error', 'error'], ['task-error', 'error'], ['fail', 'error'], ['failed', 'error'],
  ['task-fail', 'error'], ['task-failed', 'error'],
  ['abort', 'abort'], ['aborted', 'abort'], ['task-abort', 'abort'], ['task-aborted', 'abort'],
  ['cancel', 'abort'], ['cancelled', 'abort'], ['canceled', 'abort'], ['task-cancelled', 'abort'],
  ['skip', 'skip'], ['skipped', 'skip'], ['task-skip', 'skip'], ['task-skipped', 'skip'],
  ['run-start', 'run-start'], ['run-complete', 'run-complete'], ['run-end', 'run-complete'],
  ['run-error', 'run-error'], ['run-abort', 'run-abort'],
]);

const finite = value => typeof value === 'number' && Number.isFinite(value);
const nonNegative = value => finite(value) && value >= 0 ? value : null;
const roundMs = value => Math.abs(value) <= Number.MAX_SAFE_INTEGER / 1_000
  ? Math.round(value * 1_000) / 1_000 : value;
const byteCount = value => Number.isSafeInteger(value) && value >= 0 ? value : null;

function defaultClock() {
  return typeof globalThis.performance?.now === 'function'
    ? globalThis.performance.now() : Date.now();
}

function clockFunction(clock) {
  if (clock == null) return defaultClock;
  if (typeof clock === 'function') return clock;
  if (typeof clock.now === 'function') return clock.now.bind(clock);
  throw new TypeError('PulseObserver clock must be a function or an object with now()');
}

/** Stable identifiers only, not a sanitizer for arbitrary application data. */
function staticLabel(value) {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_LABEL_LENGTH) return null;
  if (!/^[\p{L}\p{N}][\p{L}\p{N} ._:-]*$/u.test(value)) return null;
  // Avoid accepting an accidental bearer credential/JWT as a label.
  if (/^(?:bearer\s+|eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.)/i.test(value)) return null;
  return value;
}

function normalizeKind(type) {
  if (typeof type !== 'string' || type.length > 40) return null;
  return ALIASES.get(type.toLowerCase().replace(/[:_]/g, '-')) ?? null;
}

function resourceOrigin(name) {
  try {
    if (typeof name !== 'string' || name.length > 8_192) return null;
    const { protocol, origin } = new URL(name);
    // Never preserve paths, opaque URLs, URI data, credentials, query, or hash.
    return protocol === 'https:' || protocol === 'http:' ? origin : null;
  } catch {
    return null;
  }
}

/**
 * Whitelist-only projection of a PerformanceResourceTiming-like entry.
 * startTimeMs is relative to the browser Performance timeOrigin, not the SDK run.
 * A zero byte count may mean a cache hit OR privacy-restricted measurements.
 * Custom labels are explicitly opt-in static names. The callback receives only
 * the sanitized origin/type and is not given the original URL or entry.
 */
export function sanitizeResourceEntry(entry, { includeOrigin = true, labelResource } = {}) {
  if (!entry || typeof entry !== 'object') return null;
  try {
    if (entry.entryType != null && entry.entryType !== 'resource') return null;
    const startTime = nonNegative(entry.startTime);
    const duration = nonNegative(entry.duration);
    if (startTime == null || duration == null) return null;
    const initiatorType = RESOURCE_TYPES.has(entry.initiatorType) ? entry.initiatorType : 'other';
    const origin = includeOrigin ? resourceOrigin(entry.name) : null;
    const output = {
      type: 'resource', origin, initiatorType,
      timingBasis: 'performance-time-origin', startTimeMs: roundMs(startTime),
      durationMs: roundMs(duration),
      transferBytes: byteCount(entry.transferSize),
      encodedBodyBytes: byteCount(entry.encodedBodySize),
      decodedBodyBytes: byteCount(entry.decodedBodySize),
    };
    if (typeof labelResource === 'function') {
      try {
        const label = staticLabel(labelResource(Object.freeze({ origin, initiatorType })));
        if (label != null) output.label = label;
      } catch { /* Optional metadata cannot break measurement. */ }
    }
    return output;
  } catch {
    // Performance entries can be synthetic; no exceptions or private data escape.
    return null;
  }
}

function sameSet(a, b) {
  if (a.length !== b.length) return false;
  const set = new Set(a);
  return b.every(item => set.has(item));
}

/** Construct measured paths, never infer dependencies from temporal proximity. */
function buildGraph(tasks) {
  const taskMap = new Map(tasks.map(task => [task.id, task]));
  const edges = [];
  const missingDependencies = [];
  const unknownDependencyTasks = [];
  const timingViolations = [];
  const children = new Map(tasks.map(task => [task.id, []]));
  const indegree = new Map(tasks.map(task => [task.id, 0]));
  for (const task of tasks) {
    if (!task.dependenciesDeclared) unknownDependencyTasks.push(task.id);
    for (const dep of task.deps) {
      edges.push({ from: dep, to: task.id, source: 'declared' });
      const predecessor = taskMap.get(dep);
      if (!predecessor) {
        missingDependencies.push({ from: dep, to: task.id });
        continue;
      }
      if (finite(predecessor.endMs) && finite(task.startMs) && task.startMs + 0.001 < predecessor.endMs) {
        timingViolations.push({ from: dep, to: task.id });
      }
      children.get(dep).push(task.id);
      indegree.set(task.id, indegree.get(task.id) + 1);
    }
  }
  const queue = tasks.filter(task => indegree.get(task.id) === 0).map(task => task.id);
  const paths = new Map();
  const order = [];
  // Kahn's algorithm avoids call-stack limits for deep dependency chains.
  for (let cursor = 0; cursor < queue.length; cursor++) {
    const id = queue[cursor];
    const task = taskMap.get(id);
    order.push(id);
    // A path is measurable only when every declared predecessor has a
    // measured successful path. Do not silently skip an unknown dependency.
    if (task.status === 'complete' && finite(task.durationMs) && task.dependenciesDeclared
        && task.deps.every(dep => paths.has(dep))) {
      let best = null;
      for (const dep of task.deps) {
        const candidate = paths.get(dep);
        if (!best || candidate.durationMs > best.durationMs) best = candidate;
      }
      paths.set(id, {
        durationMs: task.durationMs + (best?.durationMs ?? 0),
        previous: best?.id ?? null,
        id,
      });
    }
    for (const next of children.get(id)) {
      indegree.set(next, indegree.get(next) - 1);
      if (indegree.get(next) === 0) queue.push(next);
    }
  }
  const unprocessed = tasks.map(t => t.id).filter(id => indegree.get(id) > 0);
  const valid = missingDependencies.length === 0 && unknownDependencyTasks.length === 0
    && timingViolations.length === 0 && unprocessed.length === 0;
  const full = valid && tasks.length > 0 && paths.size === tasks.length;
  const renderPath = (targets = [...paths.keys()]) => {
    let best = null;
    for (const target of targets) {
      const candidate = paths.get(target);
      if (candidate && (!best || candidate.durationMs > best.durationMs)) best = candidate;
    }
    if (!best) return { taskIds: [], durationMs: null, targetReached: false };
    const ids = [];
    for (let p = best; p; p = p.previous == null ? null : paths.get(p.previous)) ids.push(p.id);
    return { taskIds: ids.reverse(), durationMs: roundMs(best.durationMs), targetReached: true };
  };
  return {
    taskMap, paths, renderPath, edges, missingDependencies, unknownDependencyTasks,
    timingViolations, unprocessed, valid, full, order,
  };
}

export class PulseObserver {
  #clock;
  #maxEvents;
  #initialClock;
  #schedulerOrigin = null;
  #records = [];
  #resources = [];
  #ready = [];
  #droppedEvents = 0;
  #droppedResources = 0;
  #droppedDependencies = 0;
  #dependencyReferences = 0;
  #ignoredEvents = 0;
  #invalidLabels = 0;
  #hasPlan = false;
  #includeResourceOrigin;
  #disconnect = null;
  #everObservedResources = false;

  constructor({ clock, maxEvents = DEFAULT_LIMIT, includeResourceOrigin = true } = {}) {
    if (!Number.isSafeInteger(maxEvents) || maxEvents <= 0) {
      throw new RangeError('PulseObserver maxEvents must be a positive safe integer');
    }
    this.#clock = clockFunction(clock);
    this.#maxEvents = maxEvents;
    this.#initialClock = this.#now();
    this.#includeResourceOrigin = includeResourceOrigin !== false;
  }

  #now() {
    try {
      const value = this.#clock();
      return finite(value) ? value : defaultClock();
    } catch { return defaultClock(); }
  }

  #space() {
    return this.#records.length + this.#resources.length + this.#ready.length < this.#maxEvents;
  }

  #eventSpace() {
    // Preserve explicit action/task evidence over optional passive resource timing.
    if (!this.#space() && this.#resources.length > 0) {
      this.#resources.pop();
      this.#droppedResources++;
    }
    return this.#space();
  }

  #normalizeDeps(value) {
    if (!Array.isArray(value)) return null;
    const deps = [];
    const seen = new Set();
    const remaining = Math.min(MAX_TOTAL_DEP_REFERENCES, this.#maxEvents * 8) - this.#dependencyReferences;
    const cap = Math.min(this.#maxEvents, MAX_DEPS_PER_EVENT, Math.max(0, remaining));
    let complete = true;
    for (let i = 0; i < Math.min(value.length, cap); i++) {
      const dep = staticLabel(value[i]);
      if (dep == null) { this.#invalidLabels++; complete = false; }
      else if (!seen.has(dep)) { seen.add(dep); deps.push(dep); }
    }
    if (value.length > cap) {
      this.#droppedDependencies += value.length - cap;
      complete = false;
    }
    this.#dependencyReferences += deps.length;
    return { deps, complete };
  }

  /** Optional full-plan declaration: never reads task handlers or data. */
  declareTasks(tasks) {
    if (!Array.isArray(tasks)) return 0;
    this.#hasPlan = true;
    let accepted = 0;
    for (const task of tasks) {
      try {
        if (!task || typeof task !== 'object') { this.#ignoredEvents++; continue; }
        if (this.onEvent({ type: 'declare', id: task.id, deps: task.deps ?? [], priority: task.priority })) accepted++;
      } catch { this.#ignoredEvents++; }
    }
    return accepted;
  }

  /** Bound callback, safe to hand directly to PulseScheduler. */
  onEvent = event => {
    try {
      if (!event || typeof event !== 'object') { this.#ignoredEvents++; return false; }
      let type = normalizeKind(event.type);
      if (!type) { this.#ignoredEvents++; return false; }
      if (type === 'complete' && ['failed', 'error'].includes(event.status)) type = 'error';
      if (type === 'complete' && ['aborted', 'cancelled', 'canceled'].includes(event.status)) type = 'abort';
      const rawId = event.id ?? event.taskId;
      const id = staticLabel(rawId);
      const runLevel = type.startsWith('run-') || ((type === 'abort' || type === 'error') && rawId == null);
      if (!runLevel && id == null) { this.#invalidLabels++; return false; }
      if (!this.#eventSpace()) { this.#droppedEvents++; return false; }
      const explicitTime = nonNegative(event.atMs) ?? nonNegative(event.time);
      const clockAt = this.#now();
      // PulseScheduler emits milliseconds elapsed since its run start. Anchor
      // that clock on receipt of the first such event. markReady may use an
      // explicit atMs to avoid even callback-delivery timing uncertainty.
      if (explicitTime != null && this.#schedulerOrigin == null) {
        this.#schedulerOrigin = clockAt - explicitTime;
      }
      const normalized = {
        type: runLevel && !type.startsWith('run-') ? `run-${type}` : type,
        ...(runLevel ? {} : { id }),
        atMs: explicitTime,
        clockAt,
      };
      if (!runLevel) {
        if (VALID_PRIORITY.has(event.priority)) normalized.priority = event.priority;
        if (VALID_PRIORITY.has(event.effectivePriority)) normalized.effectivePriority = event.effectivePriority;
        const d = this.#normalizeDeps(event.deps ?? event.dependencies);
        if (d != null) { normalized.deps = d.deps; normalized.depsComplete = d.complete; }
      }
      this.#records.push(normalized);
      return true;
    } catch {
      this.#ignoredEvents++;
      return false;
    }
  };

  /**
   * Mark the usable-screen/action milestone, optionally attach its explicit
   * dependency IDs and scheduler-relative atMs. A label alone is observational.
   */
  markReady(label = 'ready', { dependsOn, atMs } = {}) {
    const safe = staticLabel(label);
    if (safe == null) { this.#invalidLabels++; return false; }
    if (!this.#eventSpace()) { this.#droppedEvents++; return false; }
    const explicitTime = nonNegative(atMs);
    const now = this.#now();
    if (explicitTime != null && this.#schedulerOrigin == null) this.#schedulerOrigin = now - explicitTime;
    const d = this.#normalizeDeps(dependsOn);
    this.#ready.push({ label: safe, atMs: explicitTime, clockAt: now, deps: d });
    return true;
  }

  /** Record one sanitized resource timing entry, useful with custom adapters. */
  recordResource(entry, { labelResource } = {}) {
    if (!this.#space()) { this.#droppedResources++; return false; }
    const sanitized = sanitizeResourceEntry(entry, { includeOrigin: this.#includeResourceOrigin, labelResource });
    if (!sanitized) return false;
    this.#resources.push(sanitized);
    return true;
  }

  /**
   * Optional browser Resource Timing observer. Returns an unsubscribe function,
   * or null on browsers without support. Buffered timings can span before the
   * scheduler run; no causal edges or exact cache-hit claims are inferred.
   * Repeated start while active is idempotent and later restarts default to
   * non-buffered to avoid replaying earlier entries.
   */
  observeResources({ PerformanceObserver = globalThis.PerformanceObserver, buffered,
    labelResource } = {}) {
    if (this.#disconnect) return this.#disconnect;
    if (typeof PerformanceObserver !== 'function') return null;
    if (Array.isArray(PerformanceObserver.supportedEntryTypes)
        && !PerformanceObserver.supportedEntryTypes.includes('resource')) return null;
    let observer;
    let stopped = false;
    const collect = entries => {
      for (const entry of entries) this.recordResource(entry, { labelResource });
    };
    try {
      observer = new PerformanceObserver(list => {
        if (stopped) return;
        try { collect(list.getEntries()); } catch { /* Observability must not affect app. */ }
      });
      try {
        observer.observe({ type: 'resource', buffered: buffered ?? !this.#everObservedResources });
      } catch {
        observer.observe({ entryTypes: ['resource'] });
      }
    } catch {
      try { observer?.disconnect(); } catch { /* Unsupported. */ }
      return null;
    }
    this.#everObservedResources = true;
    const disconnect = () => {
      if (stopped) return;
      stopped = true;
      try { collect(observer.takeRecords?.() ?? []); } catch { /* Best effort. */ }
      try { observer.disconnect(); } catch { /* Best effort. */ }
      if (this.#disconnect === disconnect) this.#disconnect = null;
    };
    this.#disconnect = disconnect;
    return disconnect;
  }

  stopResources() { this.#disconnect?.(); }

  /** A fresh JSON-safe snapshot, not mutable references to internal state. */
  report() {
    const origin = this.#schedulerOrigin ?? this.#initialClock;
    const timeOf = event => roundMs(event.atMs ?? event.clockAt - origin);
    const events = this.#records.map(record => ({
      type: record.type, ...(record.id == null ? {} : { id: record.id }),
      // Plan declarations have no execution time and may precede run start.
      ...(record.type === 'declare' ? {} : { timeMs: timeOf(record) }),
      ...(record.priority == null ? {} : { priority: record.priority }),
      ...(record.effectivePriority == null ? {} : { effectivePriority: record.effectivePriority }),
      ...(record.deps == null ? {} : { deps: [...record.deps], depsComplete: record.depsComplete }),
    }));
    const tasks = new Map();
    const anomalies = [];
    const active = new Set();
    let maxConcurrency = 0;
    let runAborted = false;
    let runError = false;
    for (const event of events) {
      if (event.type === 'run-abort') runAborted = true;
      if (event.type === 'run-error') runError = true;
      if (event.id == null) continue;
      let task = tasks.get(event.id);
      if (!task) {
        task = { id: event.id, priority: 'visible', effectivePriority: null, deps: [], dependenciesDeclared: false,
          status: 'planned', queuedMs: null, startMs: null, endMs: null, durationMs: null };
        tasks.set(event.id, task);
      }
      if (event.priority != null) task.priority = event.priority;
      if (event.effectivePriority != null) task.effectivePriority = event.effectivePriority;
      if (event.deps != null) {
        if (task.dependenciesDeclared && !sameSet(task.deps, event.deps)) {
          anomalies.push({ type: 'dependency-change', id: task.id });
        }
        task.deps = [...event.deps];
        task.dependenciesDeclared = event.depsComplete;
      }
      if (event.type === 'queued' && task.queuedMs == null) {
        task.queuedMs = event.timeMs;
        if (task.status === 'planned') task.status = 'queued';
      }
      if (event.type === 'start') {
        if (task.startMs != null) {
          anomalies.push({ type: 'duplicate-start', id: task.id });
          continue;
        }
        if (TERMINAL.has(task.status)) {
          anomalies.push({ type: 'start-after-terminal', id: task.id });
          continue;
        }
        task.startMs = event.timeMs;
        task.status = 'running';
        active.add(task.id);
        maxConcurrency = Math.max(maxConcurrency, active.size);
      }
      if (TERMINAL.has(event.type)) {
        if (task.endMs != null) {
          anomalies.push({ type: 'duplicate-terminal', id: task.id });
          continue;
        }
        task.endMs = event.timeMs;
        task.status = event.type;
        if (task.startMs != null && task.endMs >= task.startMs) {
          task.durationMs = roundMs(task.endMs - task.startMs);
        } else if (task.startMs != null) {
          anomalies.push({ type: 'nonmonotonic-task-timing', id: task.id });
        } else if (event.type === 'complete' || event.type === 'error') {
          anomalies.push({ type: 'terminal-without-start', id: task.id });
        }
        active.delete(task.id);
      }
    }
    const waterfall = [...tasks.values()].sort((a, b) =>
      (a.startMs ?? Infinity) - (b.startMs ?? Infinity) || a.id.localeCompare(b.id));
    for (const task of waterfall) {
      task.queueDurationMs = task.startMs != null && task.queuedMs != null && task.startMs >= task.queuedMs
        ? roundMs(task.startMs - task.queuedMs) : null;
    }
    const graph = buildGraph(waterfall);
    const truncated = this.#droppedEvents > 0 || this.#droppedDependencies > 0;
    const graphValid = graph.valid && !truncated && anomalies.length === 0 && this.#invalidLabels === 0;
    const graphComplete = graph.full && graphValid;
    const path = graph.renderPath();
    const criticalPath = {
      ...path, source: 'declared-dependencies-measured-durations',
      complete: graphComplete,
      valid: graphValid,
      coverage: this.#hasPlan ? 'declared-plan' : 'observed-tasks-only',
      excludes: 'queuing, resource contention, browser rendering, uninstrumented work',
    };
    const readyMarkers = this.#ready.map(marker => {
      const timeMs = timeOf(marker);
      const result = { label: marker.label, timeMs, source: marker.deps ? 'declared-milestone' : 'observed-marker' };
      if (marker.deps) {
        result.dependsOn = [...marker.deps.deps];
        const measured = marker.deps.deps.every(id => graph.paths.has(id) && graph.taskMap.get(id).endMs <= timeMs + 0.001);
        const readyPath = measured
          ? marker.deps.deps.length === 0
            ? { taskIds: [], durationMs: 0, targetReached: true }
            : graph.renderPath(marker.deps.deps)
          : { taskIds: [], durationMs: null, targetReached: false };
        result.criticalPath = {
          ...readyPath,
          complete: graphValid && marker.deps.complete && measured,
          valid: graphValid && marker.deps.complete && measured,
          source: 'declared-dependencies-measured-durations',
        };
      }
      return result;
    });
    let elapsedMs = 0;
    for (const event of events) if (finite(event.timeMs)) elapsedMs = Math.max(elapsedMs, event.timeMs);
    for (const marker of readyMarkers) if (finite(marker.timeMs)) elapsedMs = Math.max(elapsedMs, marker.timeMs);
    const resourceBytes = this.#resources.reduce((sum, r) => sum + (r.transferBytes ?? 0), 0);
    const taskCounts = {};
    for (const { status } of waterfall) taskCounts[status] = (taskCounts[status] ?? 0) + 1;
    return {
      version: 1,
      timingBasis: this.#schedulerOrigin == null ? 'observer-elapsed-ms' : 'scheduler-elapsed-ms',
      elapsedMs: roundMs(elapsedMs),
      events,
      waterfall,
      edges: graph.edges,
      graph: {
        coverage: criticalPath.coverage,
        valid: graphValid, complete: graphComplete,
        missingDependencies: graph.missingDependencies,
        unknownDependencyTasks: graph.unknownDependencyTasks,
        timingViolations: graph.timingViolations,
        cycleOrBlockedTasks: graph.unprocessed,
        declaredEdgeCount: graph.edges.length,
        inferredEdgeCount: 0,
      },
      criticalPath,
      readyMarkers,
      resources: this.#resources.map(entry => ({ ...entry })),
      observed: { taskCounts, maxConcurrency, runAborted, runError,
        resourceCount: this.#resources.length,
        // Browser Resource Timing zeros are ambiguous (cache/TAO/etc). Do not
        // claim this sum equals total network transfer, even on a complete trace.
        reportedResourceTransferBytes: Number.isSafeInteger(resourceBytes) ? resourceBytes : null,
      },
      diagnostics: {
        droppedEvents: this.#droppedEvents, droppedResources: this.#droppedResources,
        droppedDependencies: this.#droppedDependencies, ignoredEvents: this.#ignoredEvents,
        invalidLabels: this.#invalidLabels,
        anomalies,
        truncated: truncated || this.#droppedResources > 0,
        resourceTimingNote: 'observational-only; byte counts may be zero/restricted; no causal edges inferred',
      },
    };
  }
}
