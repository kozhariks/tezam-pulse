# Pulse Journey Selector (v0.7)

The optimizer runs an explicitly declared finite set of candidate plans through isolated application fixtures. It does not invent code, auto-patch arbitrary websites, infer safe reads from identical URL names or activate anything on a real account. It uses no AI. The integration owns the candidate implementations and clean test environments.

1. Use Journey Audit to nominate repeatable observations, and Action Compiler or application logic to construct safe candidate plans.
2. Provide test fixtures covering each selected case and network profile. A distinct holdout case cannot appear in training. Each fixture supplies a trusted, synchronous oracle over server-authoritative result/effect receipts, not only UI text.
3. Call `selectJourneyOptimization` with predeclared IDs, replay adapter, checks, and `isolation: 'test-fixtures-only'`.
4. Each candidate gets paired runs against baseline; order alternates. Invalid actions, errors, baseline drift, insufficient p50 gain or p95 regression reject the plan. Rank eligible plans by their worst training group improvement (minimum of the two median gain metrics). Tie-break by ID.
5. The single winner is rechecked on independently run training and holdout cases. If it fails, do not use holdout feedback to pick a replacement. Timeout or abort stops the entire selection. The result is a recommendation for review, not auto-activation; there's no proof outside the declared fixture coverage.

Default 5 training pairs and 30 confirmation pairs per case/profile; default required gain 5%, p95 tolerance max(50ms,5%). Budget is checked before any run; no excessive replay or replacement after confirmation failure. Adapter responsibilities: actual fixed build, fixture reset and fresh browsers, profile enforcement, action completion, capture of all unexpected HTTP/application errors, isolated mutation ledger. The API only receives static scenario IDs, timings, schema-limited outcomes and fixture context; no outcomes or raw exceptions are returned. It never writes to the original application.

Run the included real browser/HTTP synthetic fixture selector using `node bench/action-browser.mjs <playwright index.mjs> <Chromium executable> --journey-select`. This is a local isolated demo with artificial resource sizes, not a result on TEZAM or third-party production. The fixture demonstration deliberately uses three pairs per case instead of the default 30.

## Isolated browser smoke benchmark
Windows Edge headless, modeled Slow 4G (150 ms / 200 kB/s download), local fixture with synthetic resource sizes. One run: 20 browser replays; incomplete unsafe candidate rejected, compact candidate selected and rechecked on independent fixtures. Three paired trials per confirmation case. Cart action p50: original 2702 ms -> compact 1665 ms (38.37% less) on normal; original 2693 ms -> compact 1676 ms (37.75% less) on held-out case with different SKU/price/currency. Server fixture receipts and exact line effects matched. No p95 regressions under configured tolerance. These are small-sample local demo results, not measured gains on TEZAM or arbitrary sites.
