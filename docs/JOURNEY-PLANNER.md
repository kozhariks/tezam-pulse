# Journey Planner (0.8 alpha)

Pulse can now generate deterministic, bounded release schedules from an
application-owned dependency graph. This is the next layer above Journey
Selector: instead of providing a list of already implemented plan IDs, an
adapter supplies legal release windows; Pulse enumerates alternatives and
selects a winner by replaying the actual isolated business journey.

## What it does (and does not do)

- Each node is a declared **asset, read or local** task. Writes, access
  checks and mutations must not be speculative. Keep guards, unique reads
  needed for correctness, and invariant-bearing tasks at their original
  stage unless explicitly justified.
- A stage begins immediately before its named business checkpoint.
  All its tasks must complete by that checkpoint. Every plan includes every
  node exactly once; total declared encoded bytes are conserved.
- Dependencies are closed. If an earlier consumer needs a prerequisite,
  it cannot be pushed later. Missing/cyclic dependencies, invalid windows,
  unsafe effects and inconsistent plans are rejected.
- The planner enumerates up to 16 distinct alternatives, default 6:
  full legal shift, one-stage shift, repeatable trace-nominated shift,
  heavy half, individual refinements. It does not infer causation from a HAR,
  promise a global optimum, or auto-remove requests.
- A trusted training-only trace can rank legal candidates. Time and bytes
  never authorize broadening a window. A holdout trace is rejected in the
  search entry point. The holdout is reserved for confirmation.
- The selector measures both the entire journey and individual checkpoints,
  rejects wrong outcomes/errors and p95 regressions, and rechecks the winner
  on unseen fixtures. No fallback search on failed holdout.
- createJourneyStageRunner provides bounded concurrency, dependency values,
  explicit milestone barriers and cooperative cancellation. It does not
  automatically retry failed work, intercept connections or schedule writes.
- resolveJourneyReleasePlan is disabled by default and checks exact build,
  journey, contract, graph, candidate membership, a trusted confirmation
  artifact, at least 30 pairs per group, at least 5% median gain and the
  default p95 guard (max 5% or 50ms per group and checkpoint). Otherwise
  it returns the original schedule. It is not a signature verifier; protect
  artifact provenance in your CI. Do not fetch it from an untrusted client.

## Example graph

    import {
      generateJourneyPlans, searchJourneyGraph,
      createJourneyStageRunner, resolveJourneyReleasePlan
    } from '@tezam/pulse/journey-planner';

    const graph = {
      journeyId: 'purchase', buildId: 'build-014', contractId: 'purchase-v1',
      checkpoints: ['catalog-visible', 'cart-confirmed'],
      nodes: [
        { id:'auth', effect:'read', deferable:false, baselineStage:0,
          latestStage:0, encodedBytes:300, deps:[] },
        { id:'catalog', effect:'read', deferable:false, baselineStage:0,
          latestStage:0, encodedBytes:20000, deps:['auth'] },
        { id:'price', effect:'read', deferable:false, baselineStage:0,
          latestStage:0, encodedBytes:1000, deps:['catalog'] },
        { id:'recommendations', effect:'asset', deferable:true, baselineStage:0,
          latestStage:1, encodedBytes:60000, deps:['catalog'] }
      ]
    };

    const candidates = generateJourneyPlans(graph);
    // Inspect hypothetical stage schedules; no network calls are made.
    const result = await searchJourneyGraph({
      ...graph,
      isolation:'test-fixtures-only',
      cases:[
        {caseId:'known',profileId:'slow4g',split:'train',fixture:knownFixture},
        {caseId:'unseen',profileId:'slow4g',split:'holdout',fixture:unseenFixture}
      ],
      trainPairs:5, confirmationPairs:30,
      replay: async ({plan, fixture, signal}) => {
        // Use the SAME built application, isolated backend state and browser
        // script on EVERY arm. Apply plan using the adapter or stage runner.
        // Click the actual UI button and verify server-side ledger/receipt.
        // Wait for ALL scheduled work before the final checkpoint.
        return await runIsolatedBrowserJourney({plan, fixture, signal});
      },
      check: (actual, {fixture}) => verifyIndependentReceipt(actual, fixture)
    });

The named callbacks/fixtures are application-provided, not built-in magic.
Use schema-limited outcomes, no tokens or PII, and independent verification of
price, currency, quantity, authorization and persisted state. Don't write a
test's expected value into localStorage, simulate a click with a direct store
mutation, or use the outcome from the proposed plan itself as the oracle.

Replay stage execution can use:

    const runner = createJourneyStageRunner({
      graph, plan, concurrency:4, signal,
      runTask: (node, {dependency, signal}) =>
        approvedReadOrAssetAdapter(node.id, dependency, signal)
    });
    try {
      await runner.runStage('catalog-visible');
      render(runner.read('catalog'), runner.read('price'));
      // The app, not Pulse, executes the user-authorized cart action.
      // Schedule the next stage at the real action boundary, await it and
      // any real application work before measuring the next checkpoint.
      await runner.runStage('cart-confirmed');
    } finally { runner.dispose(); }

Each runner is per journey, never a global cache. It exposes dependency
values only to declared consumers. Caller remains responsible for task
effect declarations, ACL, cleanup on navigation, idempotency and honoring
AbortSignal. Already started callbacks that ignore AbortSignal can finish;
do not run mutations through it. A failure stops subsequent stages and
discards its partial results; it deliberately does not replay the failed
stage. For runtime integration, use the trusted build artifact:

    const {plan, applied, reason} = resolveJourneyReleasePlan({
      graph, selection:result, enabled:devFeatureFlag
    });

Leave the flag off until isolated contract tests and real DEV acceptance
are complete. A changed graph/build/contract cannot reuse a stale plan.
The result is a structured release schedule, not a source-code rewrite.

## Reproduce the browser smoke test

    node bench/journey-graph-browser.mjs <path-to-playwright-index.mjs> <chromium-executable>

A local HTTP server serves the fixture and the real stage runner. Actual
Chromium clicks a real Add to cart button; the server enforces the product
and quantity and independently persists one line. Both arms complete all
read/asset tasks, verify the displayed price and currency and compare the
server ledger. Resource sizes and 1.4s cart response delay are artificial,
the connection is shaped (150ms RTT, 200,000 B/s download), and every run
uses a fresh context. Three training/confirmation pairs per group are only
a smoke test, insufficient for the runtime resolver. The fixture cannot
prove a speedup for TEZAM or arbitrary websites. The plan may legitimately
be rejected when measured latency or equivalence does not meet the gate.

## TEZAM integration boundary

Keep this library unchanged in the vendor tarball. The TEZAM adapter must
declare release windows around real UI checkpoints, use actual browser
actions and an authoritative isolated backend, and compare the fully
optimized manual baseline with Pulse enabled/disabled, including Wi-Fi,
Slow 4G, new and warm visits and distinct fixtures. Do not enable on PROD
until a repeatable, signed-off DEV test verifies all effects. Graph
construction from arbitrary source languages and automatic rewriting of
unrelated websites are not implemented.

## Measured smoke run: 31 December 2026

24 real Chromium replays, two generated candidates, one independent
holdout product/currency. Winner: shift-all. All six declared tasks and
one authoritative cart line were checked at every successful replay.
The controlled workload conserves 151,500 declared task bytes; the early
stage shifts from 151,200 to 1,200 declared task bytes (not a reduction in
total transfer, and not browser-measured transfer bytes).

| Confirmation group (3 pairs) | End-to-end p50 baseline | Selected p50 | Gain | End-to-end p95 baseline / selected |
| --- | ---: | ---: | ---: | ---: |
| Normal product | 3860.4 ms | 3355.0 ms | 13.09% | 3877.8 / 3364.5 ms |
| Unseen product | 3857.0 ms | 3352.5 ms | 13.08% | 3878.6 / 3361.4 ms |

First action readiness p50: normal 1997.9 to 1591.3 ms (20.35%);
holdout 1999.9 to 1557.8 ms (22.11%). No checkpoint p95 regression in
this smoke run. This remains an artificial fixture, not a production
performance claim or a 30-pair release certificate.