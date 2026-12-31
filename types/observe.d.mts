import type { PulsePriority } from './scheduler.mjs';

export type ResourceInitiatorType = 'audio' | 'beacon' | 'body' | 'css' | 'early-hint' | 'embed' | 'fetch' | 'frame' | 'iframe' | 'icon' | 'image' | 'img' | 'input' | 'link' | 'navigation' | 'object' | 'ping' | 'script' | 'track' | 'video' | 'xmlhttprequest' | 'font' | 'other';
export interface ResourceLabelContext { readonly origin: string | null; readonly initiatorType: ResourceInitiatorType; }
export type ResourceLabeler = (context: ResourceLabelContext) => string | null | undefined;
export interface ResourceRecordOptions { labelResource?: ResourceLabeler; }
export interface ResourceSanitizerOptions extends ResourceRecordOptions { includeOrigin?: boolean; }
export interface SanitizedResourceEntry {
  type: 'resource'; origin: string | null; initiatorType: ResourceInitiatorType;
  timingBasis: 'performance-time-origin'; startTimeMs: number; durationMs: number;
  transferBytes: number | null; encodedBodyBytes: number | null; decodedBodyBytes: number | null;
  label?: string;
}
/** Structural constructor supports native or synthetic PerformanceObserver. */
export interface PerformanceObserverLike {
  observe(options: {type?: string; buffered?: boolean; entryTypes?: string[]}): void;
  disconnect(): void;
  takeRecords?(): readonly unknown[];
}
export interface PerformanceObserverConstructorLike {
  new (callback: (list: {getEntries(): readonly unknown[]}) => void): PerformanceObserverLike;
  supportedEntryTypes?: readonly string[];
}
export interface ObserveResourcesOptions extends ResourceRecordOptions {
  PerformanceObserver?: PerformanceObserverConstructorLike;
  buffered?: boolean;
}
export interface PulseObserverOptions {
  clock?: (() => number) | {now(): number};
  maxEvents?: number;
  includeResourceOrigin?: boolean;
}
export interface ObservedTaskDeclaration { id: string; deps?: readonly string[]; priority?: PulsePriority; }
export interface ReadyMarkerOptions { dependsOn?: readonly string[]; atMs?: number; }
export type ObservedEventType = 'declare' | 'queued' | 'start' | 'complete' | 'error' | 'abort' | 'skip' | 'run-start' | 'run-complete' | 'run-error' | 'run-abort';
export type ObservedTaskStatus = 'planned' | 'queued' | 'running' | 'complete' | 'error' | 'abort' | 'skip';
export type GraphCoverage = 'declared-plan' | 'observed-tasks-only';
export interface ObservedEvent {
  type: ObservedEventType; id?: string; timeMs?: number;
  priority?: PulsePriority; effectivePriority?: PulsePriority; deps?: string[]; depsComplete?: boolean;
}
export interface ObservedTask {
  id: string; priority: PulsePriority; effectivePriority: PulsePriority | null;
  deps: string[]; dependenciesDeclared: boolean; status: ObservedTaskStatus;
  queuedMs: number | null; startMs: number | null; endMs: number | null;
  durationMs: number | null; queueDurationMs: number | null;
}
export interface DependencyEdge { from: string; to: string; }
export interface DeclaredDependencyEdge extends DependencyEdge { source: 'declared'; }
export interface PulseObservedGraph {
  coverage: GraphCoverage; valid: boolean; complete: boolean;
  missingDependencies: DependencyEdge[]; unknownDependencyTasks: string[];
  timingViolations: DependencyEdge[]; cycleOrBlockedTasks: string[];
  declaredEdgeCount: number; inferredEdgeCount: 0;
}
export interface MeasuredPath {
  taskIds: string[]; durationMs: number | null; targetReached: boolean;
  source: 'declared-dependencies-measured-durations'; valid: boolean; complete: boolean;
}
export interface CriticalPath extends MeasuredPath {
  coverage: GraphCoverage; excludes: string;
}
export interface PulseReadyMarker {
  label: string; timeMs: number; source: 'declared-milestone' | 'observed-marker';
  dependsOn?: string[]; criticalPath?: MeasuredPath;
}
export interface ObservationAnomaly {
  type: 'dependency-change' | 'duplicate-start' | 'start-after-terminal' | 'duplicate-terminal' | 'nonmonotonic-task-timing' | 'terminal-without-start';
  id: string;
}
export interface PulseObservationReport {
  version: 1;
  timingBasis: 'observer-elapsed-ms' | 'scheduler-elapsed-ms'; elapsedMs: number;
  events: ObservedEvent[]; waterfall: ObservedTask[]; edges: DeclaredDependencyEdge[];
  graph: PulseObservedGraph; criticalPath: CriticalPath; readyMarkers: PulseReadyMarker[];
  resources: SanitizedResourceEntry[];
  observed: {
    taskCounts: Partial<Record<ObservedTaskStatus, number>>; maxConcurrency: number;
    runAborted: boolean; runError: boolean; resourceCount: number;
    reportedResourceTransferBytes: number | null;
  };
  diagnostics: {
    droppedEvents: number; droppedResources: number; droppedDependencies: number; ignoredEvents: number;
    invalidLabels: number; anomalies: ObservationAnomaly[]; truncated: boolean; resourceTimingNote: string;
  };
}

export function sanitizeResourceEntry(entry: unknown, options?: ResourceSanitizerOptions): SanitizedResourceEntry | null;
export class PulseObserver {
  constructor(options?: PulseObserverOptions);
  declareTasks(tasks: readonly ObservedTaskDeclaration[]): number;
  /** Bound callback, safe to hand directly to PulseScheduler. */
  readonly onEvent: (event: unknown) => boolean;
  markReady(label?: string, options?: ReadyMarkerOptions): boolean;
  recordResource(entry: unknown, options?: ResourceRecordOptions): boolean;
  observeResources(options?: ObserveResourcesOptions): (() => void) | null;
  stopResources(): void;
  /** Fresh JSON-safe local snapshot. */
  report(): PulseObservationReport;
}
