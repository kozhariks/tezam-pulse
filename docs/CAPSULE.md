# TEZAM Pulse Capsule — v0.2 experimental action compiler

The goal is to reduce the work *before* an authorized user action, not merely reorder the same work. Capsule is a prototype for applications with explicit dependency and authorization descriptions. It is not a transparent optimizer for any arbitrary URL or browser runtime. In particular, it does not automatically cut a monolithic bundle into new valid chunks or infer server permissions from observed network traffic.

## Layers

1. **Declared action graph.** For a given action (first catalog interaction, choosing a booking interval), compute its backward dependency closure. Keep all static/data dependencies necessary to produce the action. Defer unrelated work; do not silently drop it. The scheduler retains its strict readiness barrier and cancellation.
2. **Asset frontier.** Analyze Vite/Rollup manifest entry roots and transitive static imports, CSS and assets. Dynamic edges are not critical unless explicitly necessary for this action. Missing sizes are unknown, not zero; sizes must be measured for the chosen transfer encoding. A module required by a static import is not safe to defer. Manifest analysis reports existing boundaries; it does not itself split compiled JS or prove semantic UI readiness.
3. **Request frontier.** Compare explicitly supported aggregate APIs with the individual operations. A plan must preserve original result IDs, dependencies and authorization. Cost is an estimate based on RTT, transfer sizes, service time, and constrained parallelism, not simply request count. Reject or retain original plan when no estimated improvement. Optional nodes and reads with effects cannot become an aggregate merely because they run near each other in time.
4. **Server contract.** An app-owned registry has named read-only aggregates, validation, authorizer, per-operation ACL and response projection. A client requests the name and allowed arguments, not an arbitrary set of URLs. Authentication/session verification remains mandatory. The server independently checks user/tenant/route access, runs only approved independent reads, and rejects the whole aggregate if a required member fails. A stale UI generation is never the source of authentication. No cross-tenant sharing. No payments, reservations or inventory mutations in a read aggregate.
5. **Observe + Verify.** Compare output using exact canonical JSON and trusted business/authorization predicates. Observability sends sanitized graph/timing; no token, raw payload, URL query or customer information. Generation check before UI commit. A passing test is not a formal security proof; authoritative server enforcement remains mandatory.

## Research hypothesis and baseline

The earlier Pulse scheduler improved first-action latency ~4% over a well-optimized manual dependency schedule on one modeled Slow 4G profile; it ties a strong manual baseline on 2G and good network. Lowering network and compute work is the next lever.

A *synthetic what-if* conducted 31 Dec 2026 changed a fixture with 128,000 transferred bytes of startup runtime into 32,000 bytes critical plus 96,000 deferred, keeping total runtime work. It also replaced six authorized read/session stages with a developer-declared server bootstrap, holding the original logical outputs. This hypothesized aggregate uses 33,600 bytes and 228 ms modeled server service time. Across 30 deterministic virtual trials the model gave 2G p50 7,376→4,304ms (−41.6%), Slow 4G 1,782→1,150ms (−35.5%), good 421→344ms (−18.4%). 9→4 pre-action transfers; 203,600→107,600 pre-action payload bytes. These numbers assume a valid critical-only runtime and valid aggregate implementation. They are NOT a measurement on deployed TEZAM or a promise of universal acceleration. Capsule's new executable benchmark must separately confirm results from the actual compiler, not assume them.

## Next validation on real TEZAM

- Obtain a DEV build with Vite manifest, pre-compressed asset sizes and actual browser waterfall for the identical route. First create observe-only baseline, record named current first-action targets (authorized category listing, booking interval selection).
- For the app's critical shell, confirm the frontend can render actual controls and complete the action with the smaller graph. Check static imports, provider stack, route lazy-loading, CSS stable paint, auth status, translations and error recovery. Restrict admin prefetch to critical shell; preserve POS/kitchen offline experience independently.
- Server aggregate only after mapping dependencies and per-operation authorization, tenant scope, transaction consistency, and failure semantics. Measure independently on a fixed database snapshot; do not bypass Telegram authorization or reuse credentials from a different context. Do not rely on client `audience` or role booleans. Asset and response bytes measured using actual compression.
- Three real variants: current; manually optimized equivalent using valid chunks/parallel/aggregate; Capsule automatic planner. Same mobile, network, cache state, tenant, route and action. 30 repetitions each, cold/warm separated. p50 and p95 to first *actionable* screen, total transfer, CPU, request count, server load. Record regressions and preserve fallback. Do not claim 40% until replicated vs a strong baseline.

## Distinction from prior art

A manifest dependency graph and batching are established engineering approaches (Polaris, Haxl, Relay; see RESEARCH.md). The research element is automated action-specific, policy-constrained plan selection, exact outcome verification and eventually inferred minimal state/representation. The current prototype uses developer declarations, not automatically proven action semantics. Novelty requires further study and independent evidence.

## Executable compiler experiment

`node bench/capsule-benchmark.mjs` now uses the actual `compileCapsule` + PulseScheduler on the previous virtual shared-link fixture. It considers the declared authenticated read bundle and accepts it only if the modeled first-action cost improves. 30 paired, fixed-seed trials/profile; all original result IDs and total payload (471.29 KiB) checked for equivalence. The previous benchmark's manually optimized variant knows the original graph and gates optional work; it does not have the new split/aggregate transformation. The result is not proof of superiority over a developer who manually implements the same transformations.

| Profile | Strict Pulse p50 | Aggregate only | Split only | Combined Capsule p50 | Combined p95 | Improvement vs strict |
|---|---:|---:|---:|---:|---:|---:|
| Good | 421.44 ms | 353.63 ms | 420.64 ms | 353.63 ms | 388.76 ms | 16.1% |
| Slow 4G model | 1782.07 ms | 1630.31 ms | 1691.88 ms | 1140.92 ms | 1230.61 ms | 36.0% |
| 2G model | 7389.65 ms | 7389.65 ms (rejected) | 4788.57 ms | 4314.40 ms | 4494.57 ms | 41.6% |

An aggregate deliberately estimated at 20 seconds of server processing was rejected in all 90 cases; it reproduced baseline readiness instead of making it worse. Before first action, 9 reads / 198.83 KiB became 4 / 105.08 KiB. Full workload remained 471.29 KiB, 19→15 transfers. Full completion p50 in the 2G model was slightly worse (16.704→16.767 s), because optional bytes were deferred; first-action latency is the objective, not every metric. All numbers are simulated and depend on declared equivalent representation and server aggregate costs. Real integration not yet done.

## Read-only TEZAM local build evidence

Static import closure reconstructed from local dist HTML and es-module-lexer (Vite manifest absent), not current deployed network payload. Local gzip6 measurements before HTML, external fonts/images, API, route chunks: admin 1,142,415 B JavaScript + ~117 KB CSS; Mini App 1,083,378 B JS + ~89 KB CSS; webclient 461,766 B JS + 42,126 B CSS. Builds predate newest commits (admin and Mini App 30 Dec, webclient 29 Dec). Admin static entry is itself almost the entire 4.5 MB uncompressed JS. This is evidence for separating startup work, not a proof of a particular percentage saving.

`examples/tezam-webclient-dist-sample.json` contains the derived Vite-shaped static graph for the 29 Dec webclient build. With measured local gzip6 sizes, Asset Frontier reports all six listed script/style files as required, totaling 503,758 B; it properly refuses to defer the static i18n or React dependency just because they are large. The sample also includes the derived dynamic catalog route: explicitly choosing that action adds seven JS files (48,994 bytes), yielding 552,752 bytes for 13 script/style files. That route statically imports the existing main entry; it cannot bypass it. The sample is not a whole-app inventory. Build explicit real entry/action boundaries before applying optimization.

Further source audit: local first flight including HTML/initial JS closure/CSS (no fonts/CDN/images/API) measured raw/gzip6/br5 bytes: admin 5,465,477 / 1,260,193 / 1,098,303; Mini App 5,067,549 / 1,173,591 / 1,028,716; webclient 2,011,107 / 509,886 / 464,719. Admin Workbox 542 manifest entries resolved to 537 unique local files, 31,459,823 raw bytes; approximate cold full precache ~21.13 MB with text gzip and unchanged binary, not a live transfer. Mini App source warms nine routes (routes.tsx) when company data is ready (PageLayoutSuspense.tsx), using an idle callback timeout or timer. The union of warmup dependency closure is 48 additional static JS modules: 994,626 raw / 318,851 gzip6 / 301,934 br5 bytes, plus company image prefetch (up to 10 covers). CPU idle is not network idle. Gate these warmups until actionable first screen and an appropriate network profile; do not simply defer code necessary for first screen. This is a concrete candidate for the first real DEV pilot without weakening authentication.

### Concrete bootstrap pilot from current read-only source audit

Frontend checkout 8250c3b6, admin 31231564, Mini App edcd765, webclient b71b6af. `core/entities/admin/adminBootstrapApi/adminBootstrapApi.ts:132` already parallelizes company/modules/i18n, catalog/staff/services and categories; then awaits `company/settings?id` at line 149. In `webclient/index.html:433,487`, category and company early calls are parallel; a valid empty category list is treated as absent in `readEarlyBootCategories`, and the early promise may not yet be populated when React runs. `mergeAdminBootstrap.ts:37` chooses nonempty arrays, while omitted sections are encoded as `[]`, conflating deliberately empty and omitted. This can cause redundant fallback requests; prove using the live waterfall before claiming duplicate traffic.

Propose a versioned *public route capsule*: typed public DTO and explicit section mask/status, company/module/i18n + allowed settings + route-specific category data, deriving tenant and company on server; seed query cache once. The existing public subscription gate must retain deny/not-found semantics and can only be combined if its server validation is preserved. `user/get-by-user` and addresses/profile/roles are private; never include in public capsule. Mini App still verifies initData, and authenticated admin capsule retains staff/role ACL. Admin bootstrap core→extended gate plus fallback in `loadCompanyDataApi.ts` may issue duplicate requests while extended is pending; verify, then gate fallback on authoritative section failure/presence rather than empty arrays. Webclient sequential waits on already in-flight company/categories have each a 2.8s cap; consolidate readiness without regressing layout shift. Source translations are large (3.23MB raw); measured static i18n output ~133KB gzip6 in local webclient. Locale/action namespace separation is a future real build experiment, not yet an automatic property of Capsule.

Built webclient route-specific Vite `__vite__mapDeps` also confirms seven additional catalog prefetch JS files (48,994 gzip6 bytes) and ten product prefetch JS files (21,635 gzip6 bytes). Local initial static + known catalog route-preload minimum is 558,880 gzip6 bytes, 15 HTML/CSS/JS files; product minimum 531,521 bytes, 18 files, excluding font/image/API traffic. Not a guarantee of actual transfer or first-paint ordering.

Pilot priority: (1) webclient catalog read-only, real local minimum ~559 KB gzip/511 KB br5 including known route prefetch; build an actually separate small entry for locale/branding/category-summary/public gate then hydrate full shell, verify category usable and exact prices/actions. `webclient/vite.config.ts` excludes i18n from preload but it remains a mandatory static import; removing preload does not remove bytes. (2) Mini App: global CSS and modulepreload disabled, route warmups and covers after company; inspect `StartupDataPrefetcher.tsx` repeated prefetch after token and React Query dedupe/refetch timing. (3) Admin huge broad precache and eager JS, `cssCodeSplit:false`; separate service-specific offline kits. All changes require real DEV tests and equal functionality, not a bypass of authorization.

## Run the alpha

```sh
npm test
npm run bench:capsule
npm run bench:assets -- --manifest dist/.vite/manifest.json --asset-root dist --encoding gzip --entry index.html --budget 200000
npm run demo # then http://127.0.0.1:8765/examples/capsule-demo.html
```

Asset audit accepts the actual Vite manifest and root explicitly, measures raw or matching precompressed `.gz`/`.br` files (missing sizes remain unknown), and does not write or fetch. The example build did not have a generated Vite manifest, hence the clearly labeled reconstructed sample. Use `build.manifest=true` in a future dedicated DEV build for an authoritative manifest.
