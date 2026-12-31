import type { JsonValue } from './verify.mjs';

/** Closed JSON shape; object keys required; a one-element tuple describes a homogeneous array. */
export type CapsuleSchema = 'string' | 'number' | 'integer' | 'boolean' | 'null' | readonly [CapsuleSchema] | { readonly [key: string]: CapsuleSchema };
export type CapsuleServerErrorCode = 'ABORTED'|'INVALID_CONFIGURATION'|'INVALID_REQUEST'|'INVALID_ARGS'|'INVALID_OUTPUT'|'FORBIDDEN_FIELD'|'CAPACITY'|'UNAUTHENTICATED'|'ACCESS_DENIED'|'STALE_GENERATION'|'READ_FAILED'|'EXECUTION_FAILED';
export class CapsuleServerError extends Error { readonly code: CapsuleServerErrorCode; constructor(code: CapsuleServerErrorCode); }
export interface CapsuleAuthContext<Principal extends object = object> {
  readonly tenant: string;
  readonly route: string;
  readonly generation: number;
  /** App-owned verified session/principal identity, never included in the response. */
  readonly principalContext: Principal;
}
export interface CapsuleDetails<Principal extends object = object> {
  readonly context: CapsuleAuthContext<Principal>;
  readonly signal: AbortSignal;
}
export interface CapsuleMapDetails<Principal extends object = object> extends CapsuleDetails<Principal> {
  readonly dependencies: Readonly<Record<string, JsonValue>>;
}
export interface CapsuleReadDetails<Principal extends object = object> extends CapsuleMapDetails<Principal> {
  readonly args: JsonValue;
}
export type CapsulePredicate<T> = (value: JsonValue, details: T) => boolean | Promise<boolean>;
export interface CapsuleOperation<Principal extends object = object> {
  /** Both declarations required; callbacks must be app-owned and truly side-effect-free. */
  readonly method: 'GET';
  readonly readOnly: true;
  readonly argsSchema: CapsuleSchema;
  readonly outputSchema: CapsuleSchema;
  readonly validateArgs?: CapsulePredicate<CapsuleReadDetails<Principal>>;
  /** Enforce normal app ACL and row/field permissions in the authenticated tenant. */
  readonly authorize: (details: CapsuleReadDetails<Principal>) => boolean | Promise<boolean>;
  /** Use context.tenant instead of untrusted input for tenant-bound queries. */
  readonly execute: (details: CapsuleReadDetails<Principal>) => unknown | Promise<unknown>;
  readonly project?: (raw: unknown, details: CapsuleReadDetails<Principal>) => unknown | Promise<unknown>;
}
export interface CapsuleMember<Principal extends object = object> {
  readonly id: string;
  readonly operation: string;
  readonly deps?: readonly string[];
  readonly mapArgs?: (args: JsonValue, details: CapsuleMapDetails<Principal>) => JsonValue | Promise<JsonValue>;
}
export interface CapsuleAggregate<Principal extends object = object> {
  readonly route: string;
  readonly argsSchema: CapsuleSchema;
  readonly validateArgs?: CapsulePredicate<CapsuleDetails<Principal>>;
  readonly members: readonly CapsuleMember<Principal>[];
}
export interface CapsuleServerConfig<RequestContext = unknown, Principal extends object = object> {
  /** App verifies its actual session using requestContext, never client tenant/generation. Reject/return noncontext on auth failure. */
  readonly authenticate: (details: {requestContext: RequestContext; signal: AbortSignal}) => CapsuleAuthContext<Principal> | null | Promise<CapsuleAuthContext<Principal> | null>;
  /** Optional live session/route-generation predicate before each read and final response. */
  readonly checkCurrent?: (details: CapsuleDetails<Principal>) => boolean | Promise<boolean>;
  readonly operations: Readonly<Record<string,CapsuleOperation<Principal>>>;
  readonly aggregates: Readonly<Record<string,CapsuleAggregate<Principal>>>;
  /** Shared server-wide and per-DAG concurrency cap, default 4. */
  readonly concurrency?: number;
  readonly maxQueued?: number;
  readonly maxActiveRequests?: number;
  readonly maxMembers?: number;
  readonly forbiddenFields?: readonly string[];
}
export interface CapsuleRequest {readonly aggregate:string; readonly args:JsonValue;}
export interface CapsuleExecuteOptions<RequestContext = unknown> {
  readonly requestContext:RequestContext;
  /** Client freshness marker only; MUST equal the app-authenticated generation. */
  readonly expectedGeneration:number;
  readonly signal?:AbortSignal;
}
export interface CapsuleResponse {
  aggregate:string; tenant:string; route:string; generation:number; members:Record<string,JsonValue>;
}
/** Local in-process adapter, not an HTTP endpoint/proxy. */
export class CapsuleServer<RequestContext = unknown, Principal extends object = object> {
  constructor(config: CapsuleServerConfig<RequestContext,Principal>);
  execute(request:CapsuleRequest,options:CapsuleExecuteOptions<RequestContext>):Promise<CapsuleResponse>;
}
