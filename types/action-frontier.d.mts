import type { JsonValue } from './verify.mjs';

export type ObservationPrimitive = 'string' | 'number' | 'integer' | 'boolean' | 'null';
export type ObservationSchema = ObservationPrimitive | readonly [ObservationSchema] | { readonly [key: string]: ObservationSchema };
export interface FrontierState<Data = unknown> { id: string; data: Data; }
export interface FrontierAction<Data = unknown> {
  id: string;
  kind: 'read';
  /** Trusted pure authorization decision: exactly boolean. */
  authorize(data: Data): boolean;
  /** Trusted pure transition to an existing server state ID. */
  transition(data: Data): string;
}
export interface FrontierLimits {
  maxStates?: number;
  maxActions?: number;
  maxHorizon?: number;
  maxCells?: number;
  maxObservationBytes?: number;
  maxSnapshotBytes?: number;
}
export interface FrontierCompileConfig<Data = unknown, Observation = JsonValue> {
  states: readonly FrontierState<Data>[];
  actions: readonly FrontierAction<Data>[];
  observationSchema: ObservationSchema;
  /** Trusted pure projection; runtime validates exact schema. */
  observe(data: Data): Observation;
  horizon: number;
  version: string;
  /** Opaque server-side identity; never serialized in the wire snapshot. */
  scope: object;
  limits?: FrontierLimits;
}
export interface FrontierContext { scope: object; version: string; }
export interface FrontierEquivalentContext extends FrontierContext { horizon?: number; }
export interface FrontierReadContext {
  /** Trusted current data and policy version, never inferred from wire. */
  version: string;
}
export interface FrontierStats {
  readonly stateCount: number;
  readonly actionCount: number;
  readonly horizon: number;
  readonly classCounts: readonly number[];
  readonly classCount: number;
  readonly observationBytes: number;
}
export interface FrontierWireNode<Observation = JsonValue> {
  readonly observation: Observation;
  readonly edges: readonly (readonly [action: string, child: number])[];
}
export interface FrontierWire<Observation = JsonValue> {
  readonly format: 'pulse-action-frontier/v1';
  readonly version: string;
  readonly horizon: number;
  readonly root: 0;
  readonly nodes: readonly FrontierWireNode<Observation>[];
}
export interface CompiledActionFrontier<Observation = JsonValue> {
  readonly stats: FrontierStats;
  equivalent(a: string, b: string, context: FrontierEquivalentContext): boolean;
  snapshot(stateId: string, context: FrontierContext): FrontierWire<Observation>;
}
export type FrontierReadResult<Observation = unknown> =
  | { status: 'ok'; observation: Observation; remaining: number }
  | { status: 'denied'; at: number }
  | { status: 'needs-refresh' }
  | { status: 'stale' };

export class FrontierError extends Error {
  readonly code: string;
  constructor(code: string);
}
/** Compile a finite, trusted, read-only snapshot; not authorization for real commits. */
export function compileActionFrontier<Data, Observation>(config: FrontierCompileConfig<Data, Observation>): CompiledActionFrontier<Observation>;
export function readFrontier<Observation>(wire: FrontierWire<Observation>, actionTrace: readonly string[], context: FrontierReadContext): FrontierReadResult<Observation>;
/** Unknown wire is accepted but not deeply runtime-validated; verify its trusted source. */
export function readFrontier(wire: unknown, actionTrace: readonly string[], context: FrontierReadContext): FrontierReadResult;
