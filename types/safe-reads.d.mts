import type { JsonValue } from './verify.mjs';

declare const safeReadScopeBrand: unique symbol;
/** Opaque handle returned by createScope. Not an auth credential. */
export type SafeReadScope = object & { readonly [safeReadScopeBrand]: true };
export interface SafeReadContext<AuthContext extends object = object> {
  readonly tenant: string;
  readonly authContext: AuthContext;
  readonly generation: number;
}
export interface SafeReadScopeOptions<AuthContext extends object = object> extends SafeReadContext<AuthContext> {
  /** Stable distinct identity per independently mounted surface. Generations strictly increase within lane. */
  lane?: object;
}
export interface SafeReadExecutionContext<AuthContext extends object = object> {
  args: JsonValue;
  context: SafeReadContext<AuthContext>;
  signal: AbortSignal;
}
export interface SafeReadOperation<AuthContext extends object = object> {
  method: 'GET';
  /** Explicit opt-in; deduplicate in-flight calls only within this scope. */
  dedupe?: boolean;
  /** Trusted adapter must validate runtime arguments and use authoritative server ACLs. */
  execute(context: SafeReadExecutionContext<AuthContext>): unknown;
}
export interface SafeReadClientOptions<AuthContext extends object = object> {
  operations: Readonly<Record<string, SafeReadOperation<AuthContext>>>;
  forbiddenFields?: readonly string[];
  maxInFlight?: number;
}
export interface SafeReadDescriptor {
  operation: string;
  method: 'GET';
  args?: JsonValue;
}
export interface SafeReadOptions { signal?: AbortSignal; }

export class SafeReadError extends Error {
  readonly code: string;
  constructor(code: string);
}
export class SafeReadClient<AuthContext extends object = object> {
  constructor(options: SafeReadClientOptions<AuthContext>);
  createScope(context: SafeReadScopeOptions<AuthContext>): SafeReadScope;
  invalidate(scope: SafeReadScope): boolean;
  isCurrent(scope: SafeReadScope): boolean;
  read(scope: SafeReadScope, descriptor: SafeReadDescriptor, options?: SafeReadOptions): Promise<JsonValue>;
  /** Results follow input descriptor order; this is not necessarily a single HTTP request. */
  batch(scope: SafeReadScope, descriptors: readonly SafeReadDescriptor[], options?: SafeReadOptions): Promise<JsonValue[]>;
}
