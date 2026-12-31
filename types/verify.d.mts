/** Strict finite JSON values (validated at runtime); no binary, undefined, Dates or class instances. */
export type JsonValue = null | boolean | number | string | readonly JsonValue[] | { readonly [key: string]: JsonValue };

export type VerificationSide = 'reference' | 'candidate';
export interface CanonicalLimits {
  maxDepth?: number;
  maxNodes?: number;
  maxChars?: number;
}
export interface CanonicalOptions {
  forbiddenFields?: readonly string[];
  limits?: CanonicalLimits;
}
export interface VerificationOptions<Context = unknown> extends CanonicalOptions {
  /** Trusted synchronous policy; must return exactly true for both independent JSON snapshots. */
  policy?: (value: JsonValue, details: { side: VerificationSide; context: Context | undefined }) => boolean;
  context?: Context;
}
export interface VerificationIssue { code: string; side?: VerificationSide; }
export interface VerificationResult { ok: boolean; issues: VerificationIssue[]; }

export class CanonicalDataError extends Error {
  readonly code: string;
  constructor(code: string);
}
/** Canonical JSON includes input values; never log/export it. */
export function canonicalJSON(value: unknown, options?: CanonicalOptions): string;
export function verifyEquivalent<Context = unknown>(reference: unknown, candidate: unknown, options?: VerificationOptions<Context>): VerificationResult;
