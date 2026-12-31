# TEZAM Pulse research roadmap — 31 Dec 2026

## Research question
Can an application-aware planner automatically derive and deliver the smallest *sufficient authorized state* for an imminent action, while reducing action readiness latency compared with an already hand-optimized implementation and preserving observable results? A dependency graph alone is not scientifically novel. This repository implements falsifiable components, not a proven breakthrough.

The first release accepts explicitly declared dependencies, priorities, and safe operations. It does NOT infer causal dependencies from timing, transparently inspect arbitrary applications, change authentication, or claim a speedup for every service.

## Prior work (primary sources)
- Polaris (NSDI 2016): fine-grained web load dependencies and dynamic scheduling — https://www.usenix.org/conference/nsdi16/technical-sessions/presentation/netravali
- WProf (NSDI 2013): web critical path analysis — https://www.usenix.org/conference/nsdi13/technical-sessions/presentation/wang_xiao
- Vesper (NSDI 2018): interactive page state — https://www.usenix.org/conference/nsdi18/presentation/netravali-vesper
- Haxl (ICFP 2014): data-fetch batching/caching and concurrency — https://simonmar.github.io/bib/papers/haxl-icfp14.pdf
- Relay compiler: component-driven data requirements — https://relay.dev/docs/tutorial/graphql/
- Swift (SOSP 2007): secure automatic code partitioning — https://www.cs.cornell.edu/andru/papers/swift.html
- Interactive compression, recent mathematical preprint — https://arxiv.org/abs/2612.20520

The proposed distinctive research direction is an *action frontier*: a bounded, explicitly authorized action model; a backward slice from required outputs, a plan with effect/dependency constraints, and semantic equivalence checks. State equivalence is related to automata minimization/bisimulation; not new by itself. Automatic extraction from heterogeneous UI/API systems and safe adaptive refinement is an open engineering/research milestone, not implemented in the scheduler.

## Risks and non-goals
- ResourceTiming and chronological order do not imply causal edges. Only instrumentation or validated static dependencies can authorize reordering.
- Browser-only code cannot reliably batch arbitrary service APIs; batching and server parallel execution require an authorized contract and per-operation authorization.
- Do not cache or coalesce private results across authenticated context, tenant, origin or navigation generation. Do not send access tokens or user data to observability backends; do not assume GET is safe without an allowlist.
- Prices, stock, booking availability, payment and permissions are authoritative only on server; recheck on mutation. Do not speculate writes; do not mint synthetic successes. Do not reduce Telegram authentication.
- Do not disable existing offline cash register/kitchen capability. Split required offline package from general optional prefetch; test offline after install, update and rollback.
- Performance can regress due to bandwidth contention or work amplification. Explicit bounds, cancellation, fallback, and telemetry matter more than maximizing request count.

## TEZAM pilot
1. Baseline actual DEV and PROD in same device/environment. Instrument navigation start, shell visible, current auth ready, authorized actionable UI, first picture and background complete. Use Network waterfall / server timing to separate resource, transport and server bottlenecks. 30 repetitions per profile, cold/warm separated. No private telemetry.
2. DEV only: admin product list, Mini App catalog, web catalog. Workbox pre-cache local manifest had 542 assets totaling 31.5 MB uncompressed; do not treat as deployed transfer size. Prior 2G DahonPavel recording showed first usable cards near 9 seconds. Slow 4G prior medians were 5.26s DEV and 5.68s PROD category readiness, different channels/tenants only sort of comparable. The actual live backend speed after batching remains a separate verification task.
3. Evaluate three variants: original; optimized conventional (lazy chunks, appropriate bootstrap, bounded parallel reads); Pulse with same functionality. Hold device, cache, database snapshot, network and content constant. Measure p50/p95 action readiness, total bytes, API count, CPU, peak memory, server time; note difference between critical path and background completion.
4. Replay allowed traces on reference/experimental versions with fixed snapshots and assert identical outputs, authorization decisions and externally visible effects. Use dedicated DEV test accounts, cross-tenant negative tests, canceled navigation and revoked session tests.
5. Release only if no correctness/security regression and meaningful latency/tail improvement vs optimized baseline. Document no gain honestly. Keep a kill switch and original path. Seek publication/novelty review only with real results.

## Business hypothesis
Developer SDK integrating with React/Next and other frameworks via adapters; a read-only observation mode is easiest to install. Optimize mode needs explicit task/effect annotations and integration. Broader automatic extraction is a potential later breakthrough, not a transparent universal plugin today. Offer proof from TEZAM first, then test on unrelated cooperating applications.
