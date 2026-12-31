import type {PulseTask, PulseTaskContext} from './scheduler.mjs';

export type CapsuleEffect = 'read' | 'local' | 'asset';
export type CapsuleNodeKind = 'task' | 'aggregate' | 'alias';
export type CapsuleDecisionReason = 'OUTSIDE_CRITICAL_CLOSURE' | 'OVERLAP' | 'COMBINED_CYCLE' | 'ESTIMATED_IMPROVEMENT' | 'NO_ESTIMATED_IMPROVEMENT';
export interface CapsuleNetwork {
  /** Declared estimated RTT in milliseconds; not a measured resource timeline. */
  readonly rttMs: number;
  /** Declared estimated shared download rate, decimal kilobits/sec. */
  readonly downKbps: number;
}
export interface CapsuleMetrics {
  /** Declared expected transferred byte count. Must be zero for local tasks. */
  bytes: number;
  /** Declared server processing (or local execution) time in milliseconds. */
  serverMs: number;
}
export interface CapsuleTask<Result = unknown, Scope = unknown> extends PulseTask<Result, Scope>, CapsuleMetrics {
  /** Trusted app annotation; the compiler cannot verify callback purity. */
  effect: CapsuleEffect;
}
export type CapsuleBundleOutput = Readonly<Record<string, unknown>> | Map<string, unknown>;
export interface CapsuleBundle<Scope = unknown> extends CapsuleMetrics {
  id: string;
  /** At least two distinct original read task IDs. */
  members: readonly string[];
  /** Trusted authenticated aggregate adapter; receives direct external dependencies and same scope. */
  run(context: PulseTaskContext<Scope>): CapsuleBundleOutput | PromiseLike<CapsuleBundleOutput>;
}
export interface CapsuleConfig<Scope = unknown> {
  tasks: readonly CapsuleTask<unknown, Scope>[];
  /** Explicit action target IDs; the compiler derives their backward dependency closure. */
  targets: readonly string[];
  bundles?: readonly CapsuleBundle<Scope>[];
  network?: Partial<CapsuleNetwork>;
  concurrency?: number;
  maxCandidates?: number;
}
export interface CapsuleCompiledTask<Scope = unknown> extends CapsuleTask<unknown, Scope> {
  readonly id: string;
  readonly deps: readonly string[];
  readonly priority: 'critical' | 'background';
  readonly effect: CapsuleEffect;
  readonly bytes: number;
  readonly serverMs: number;
  readonly estimateMs: number;
  readonly kind: CapsuleNodeKind;
  readonly bundleId?: string;
}
export interface CapsuleManifestNode extends Readonly<CapsuleMetrics> {
  readonly id: string;
  readonly deps: readonly string[];
  readonly priority: 'critical' | 'background';
  readonly effect: CapsuleEffect;
  readonly estimateMs: number;
  readonly kind: CapsuleNodeKind;
  readonly bundleId?: string;
}
export interface CapsuleBundleDecision {
  readonly id: string;
  readonly status: 'selected' | 'skipped';
  readonly reason: CapsuleDecisionReason;
  readonly individualMs?: number;
  readonly combinedMs?: number;
}
export interface CapsuleManifest {
  readonly version: 'pulse-capsule/v1';
  readonly targets: readonly string[];
  readonly criticalIds: readonly string[];
  readonly deferredIds: readonly string[];
  /** Includes aggregate transport nodes introduced during compilation. */
  readonly executionCriticalIds: readonly string[];
  readonly selectedBundles: readonly string[];
  readonly nodes: readonly CapsuleManifestNode[];
  readonly bundleDecisions: readonly CapsuleBundleDecision[];
}
export interface CapsuleEstimates {
  readonly model: 'fluid-shared-downlink-v1';
  readonly network: CapsuleNetwork;
  readonly concurrency: number;
  readonly baselineMs: number;
  readonly selectedMs: number;
  readonly baselineBytes: number;
  readonly selectedBytes: number;
  readonly improvementMs: number;
  readonly evaluatedCandidates: number;
}
export interface CapsulePlan<Scope = unknown> {
  readonly tasks: readonly CapsuleCompiledTask<Scope>[];
  readonly manifest: CapsuleManifest;
  readonly selectedBundles: readonly string[];
  readonly estimates: CapsuleEstimates;
}
export class CapsuleError extends Error {
  readonly code: string;
  constructor(code: string);
}
/** Compile explicitly declared read/navigation tasks. No authorization or live measurements are performed. */
export function compileCapsule<Scope = unknown>(config: CapsuleConfig<Scope>): CapsulePlan<Scope>;
