/** Vite's output manifest or an equivalent Rollup manifest. Import references
 * are exact manifest keys, not guessed output paths. Additional metadata is
 * ignored. The manifest must be JSON-like, with safe relative keys and files. */
export interface ViteManifestChunk {
  readonly file: string;
  readonly imports?: readonly string[];
  readonly dynamicImports?: readonly string[];
  readonly css?: readonly string[];
  readonly assets?: readonly string[];
  readonly isEntry?: boolean;
  readonly isWorker?: boolean;
  readonly isWorkerEntry?: boolean;
  readonly [metadata: string]: unknown;
}
export type AssetManifest = Readonly<Record<string, ViteManifestChunk>>;
export type AssetKind = 'script'|'style'|'font'|'image'|'media'|'wasm'|'asset';
export type DeferredClassification = 'dynamic'|'unrelated';
export type AssetReasonType = 'module-file'|'stylesheet'|'module-asset'|'entry-root'|'action-root'|'static-import'|'dynamic-import';
export interface AssetReason {
  readonly type: AssetReasonType;
  readonly module: string;
  readonly from?: string;
}
export interface RequiredAsset {
  readonly path: string;
  readonly kind: AssetKind;
  /** Explicitly measured encoded body size, or null when unknown. */
  readonly encodedBytes: number | null;
  readonly reasons: readonly AssetReason[];
}
export interface DeferredAsset extends RequiredAsset {
  /** Candidate only; a manifest cannot prove safe runtime deferral. */
  readonly classification: DeferredClassification;
}
export type PreloadHint = Readonly<{path:string;rel:'modulepreload'} | {path:string;rel:'preload';as:'style'}>;
export interface AssetByteSummary {
  readonly fileCount: number;
  readonly knownEncodedBytes: number;
  readonly unknownFileCount: number;
  readonly totalEncodedBytes: number | null;
}
export interface AssetFrontierConfig {
  readonly manifest: AssetManifest;
  /** Defaults to every entry marked isEntry:true. Explicit [] allows action-only analysis. */
  readonly entryKeys?: readonly string[];
  /** Additional explicit roots; never inferred from dynamic imports. */
  readonly actionRoots?: readonly string[];
  /** Measured byte counts using one consistent body encoding profile. */
  readonly encodedSizes?: Readonly<Record<string,number>> | ReadonlyMap<string,number>;
  readonly budgetBytes?: number;
}
export interface AssetFrontierReport {
  readonly modules: Readonly<{
    entryRoots: readonly string[];
    actionRoots: readonly string[];
    /** Dependency-first deterministic traversal (not a topological ordering in cycles). */
    required: readonly string[];
    deferred: readonly Readonly<{key:string; classification:DeferredClassification}>[];
    /** DFS back edges, not an enumeration of every possible static cycle. */
    staticCycleEdges: readonly Readonly<{from:string;to:string}>[];
  }>;
  readonly required: readonly RequiredAsset[];
  readonly deferred: readonly DeferredAsset[];
  /** Metadata only; excludes worker bundles. CSS still must be applied in existing order and the normal ESM loader retained. */
  readonly preload: readonly PreloadHint[];
  readonly bytes: Readonly<{
    required: AssetByteSummary;
    deferred: AssetByteSummary;
    all: AssetByteSummary;
  }>;
  readonly budget: Readonly<{limitEncodedBytes:number;status:'within'|'exceeded'|'unknown'}> | null;
}
export class AssetFrontierError extends Error {
  readonly code: string;
  readonly details?: Readonly<Record<string,string>>;
  constructor(code: string, details?: Record<string,string>);
}
/** Relative build asset path; rejects absolute/schemed URLs, traversal,
 * query/fragment/percent escapes, unsafe characters and ambiguous segments. */
export function isSafeAssetPath(value: unknown): value is string;
/** Static inventory only; no fetch, source splitting, automatic defer or
 * completeness guarantee for runtime requests. Missing manifest refs fail. */
export function analyzeAssetFrontier(config: AssetFrontierConfig): AssetFrontierReport;
