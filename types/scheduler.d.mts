export type PulsePriority = 'critical' | 'visible' | 'background';
export type PulseEventType = 'start' | 'complete' | 'error' | 'abort';

export interface PulseEvent<Scope = unknown> {
  readonly type: PulseEventType;
  readonly id: string | undefined;
  readonly taskId: string | undefined;
  readonly priority: PulsePriority | undefined;
  readonly effectivePriority: PulsePriority | undefined;
  readonly deps: readonly string[] | undefined;
  /** Elapsed milliseconds relative to this scheduler run. */
  readonly atMs: number;
  readonly time: number;
  readonly scope: Scope | undefined;
  readonly generation: number | undefined;
  readonly errorName?: string;
}

export interface PulseTaskContext<Scope = unknown> {
  /** Cancellation is cooperative. Never use task completion as write authorization. */
  signal: AbortSignal;
  /** Private Map of declared direct dependencies; treat values as immutable. */
  results: Map<string, unknown>;
  scope: Scope | undefined;
  generation: number | undefined;
}

export interface PulseTask<Result = unknown, Scope = unknown> {
  id: string;
  deps?: readonly string[];
  priority?: PulsePriority;
  estimateMs?: number;
  run(context: PulseTaskContext<Scope>): Result | PromiseLike<Result>;
}

export interface PulseSchedulerOptions<Scope = unknown> {
  /** Positive integer, maximum in-flight tasks per run. Default 4. */
  concurrency?: number;
  /** Monotonic clock returning milliseconds. */
  clock?: () => number;
  /** Strict mode (default) defers all noncritical work until critical closure. */
  strictReadiness?: boolean;
  /** Telemetry only; callback return values and failures do not affect a run. */
  onEvent?: (event: PulseEvent<Scope>) => unknown;
}

export interface PulseReadySnapshot<Result = unknown, Scope = unknown> {
  /** A read-only Map view of completed effective-critical tasks and their prerequisites. */
  readonly results: ReadonlyMap<string, Result>;
  readonly elapsedMs: number;
  readonly scope: Scope | undefined;
  readonly generation: number | undefined;
  /** Check immediately before applying an async result to UI state. */
  isCurrent(): boolean;
}

export interface PulseRunOptions<Result = unknown, Scope = unknown> {
  signal?: AbortSignal;
  /** Same scope makes runs exclusive (latest wins). Use an opaque non-secret key. */
  scope?: Scope;
  /** Optional non-negative safe integer; otherwise auto-increments within scope. */
  generation?: number;
  /** Fires once at critical closure completion; no critical tasks means immediate empty snapshot. */
  onReady?: (snapshot: PulseReadySnapshot<Result, Scope>) => unknown;
}

export interface PulseRunResult<Result = unknown, Scope = unknown> {
  results: Map<string, Result>;
  events: readonly PulseEvent<Scope>[];
  elapsedMs: number;
  /** Check immediately before applying a result; new scoped run may supersede this one. */
  isCurrent(): boolean;
}

export class PulseStaleGenerationError extends Error {
  readonly code: 'PULSE_STALE_GENERATION';
  constructor();
}

export class PulseScheduler<Scope = unknown> {
  constructor(options?: PulseSchedulerOptions<Scope>);
  releaseScope(scope: Scope): boolean;
  run<Tasks extends readonly PulseTask<unknown, Scope>[]>(
    tasks: Tasks,
    options?: PulseRunOptions<Awaited<ReturnType<Tasks[number]['run']>>, Scope>,
  ): Promise<PulseRunResult<Awaited<ReturnType<Tasks[number]['run']>>, Scope>>;
}
