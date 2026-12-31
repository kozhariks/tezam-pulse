# Pulse Action Compiler v0.4.0-alpha.1

## Contract-first, counterexample-guided minimization

The compiler takes a declared dependency graph of existing read/local/asset
operations, a named action and an explicit set of protected roots. It searches
for a smaller downward-closed set of tasks that need to finish before the
action can run. Everything not selected is still executed by the original
scheduler, after the critical path. No code is removed, no write is speculated,
and authorization must stay on the authoritative server.

Each case uses a fresh isolated fixture and must have an independent invariant
(e.g. correct SKU, currency/price, exactly one cart line, or zero forbidden
effects). Record the real visible state at readiness and after the action
plus a server-side effects receipt. Two full baseline replays must agree.
Observed task IDs nominate groups for removal; they are not proof.
Candidate omission is tested on training cases; a counterexample restores or
narrows the group. Final confirmation includes held-out fixtures not used in
search. Any final mismatch, abort, timeout or unstable reference blocks
activation. The bounded search produces a **best tested candidate**,
not a globally minimum program or universal semantic proof.

```js
import {compileActionGraph,applyActionGraph} from '@tezam/pulse/action-compiler';
const plan = await compileActionGraph({
  buildId, actionId:'catalog-to-cart', contractId:'cart-v1',
  nodes: [
    {id:'authorization',effect:'read',deferable:false,encodedBytes:200},
    {id:'catalog',effect:'read',deferable:true,encodedBytes:10000,deps:['authorization']},
    {id:'recommendations',effect:'read',deferable:true,encodedBytes:80000,deps:['catalog']},
  ],
  mandatoryRoots:['authorization'],
  cases, // train + independent holdout; each with a fresh fixture and check
  replay, // real browser actions against isolated backend; see bench/action-browser.mjs
});
const result = applyActionGraph({
  plan,buildId,actionId:'catalog-to-cart',contractId:'cart-v1',
  nodes,mandatoryRoots:['authorization'],tasks,enabled:featureFlag,
});
await scheduler.run(result.tasks,{onReady:showAuthorizedAction});
```

The replay callback receives the case fixture, phase, declared critical IDs
and cancellation signal; it returns completed, observation, effects and
optional observedIds. It must reset each run, use no live purchases, avoid
network to third parties, enforce the unchanged server policy, and honor the
abort signal. Do not compare screenshots alone, mark a URL change as a
completed action, or use live customer data. Test prices, stock, permissions,
denied operations, duplicate prevention, variants, locale, failures and
subsequent actions; holdout cases are a limited generalization check. Include
the same task graph in both variants, all side effects in the contract, and
validate the **full task completion** and deferred work separately.

`applyActionGraph` checks matching build, action and contract identifiers,
graph signature, mandatory closure and task dependencies. It only changes
priorities; it does not fetch files, rewrite arbitrary source or grant access.
Treat plan as trusted build output, not an external/remote authorization
token. The graph signature binds the declared graph, not JS task behavior;
invalidate on code/config/policy changes and use a real unique release ID.
Do not place secrets, URLs containing credentials, identifiers of customers or
personal data in task/case IDs. The plan does not export fixture observations.

## Real independent fixture test

`node bench/action-browser.mjs <path-to-playwright/index.mjs> <path-to-chromium>`

The runner launches an isolated loopback HTTP server and a headless browser,
uses fresh contexts/ledgers, tests in-stock purchase-to-cart, denied access,
out-of-stock and holdout currency/SKU. It compares actual DOM state and
server-observed exactly-once effect. The app is a small standalone fixture,
not TEZAM and not an independent enterprise adoption. Payloads are synthetic;
three alternating cold runs per arm at the reported network shaping are a
mechanism check, not a marketing performance claim. Full browser resource
efficiency and production behavior need independent app benchmarks.

## Next steps

For automatic identification of candidates in a real app, instrument resource
and API use, join to build manifest and explicit action boundaries, then
replay candidate plans on application-supplied fixtures. The current module
automates search and verification over an input graph; it does not infer a
sound whole-program graph, automatically refactor React/Vue code or prove
general equivalence. Treat all output as recommendations until application
contract coverage, security review and actual cold/warm timing show benefit.


## Authorized data projection

`compileActionProjection` applies the same bounded replay search to explicitly
allowlisted, closed top-level fields of an existing authorized JSON DTO.
Required fields cannot be omitted. The replay receives only the candidate
projection (and a separate trusted fixture context), and must observe the
same visible result and effects. `projectActionDTO` checks the same build,
action, contract and field graph before constructing a new DTO containing
only the selected keys. On mismatch it returns the existing authorized DTO
unchanged. Never run on raw database entities, never use as a replacement
for authentication, and never decide price or stock from stale client data.
Nested fields are atomic; field weights are additive hints, not measurements
of gzip/Brotli savings. Re-fetch other data only through authorized APIs.


### Recorded local mechanism check (2026-12-31)

Headless Edge/Playwright, loopback HTTP, alternating variants, new context
each run; CDP profile 150 ms latency and 200,000 B/s download. The compiler
tested 21 isolated browser replays (3 train and 1 held-out case), rejected
3 candidate omissions, kept auth/catalog/pricing/shell/stock and deferred
hero/recommendations/reviews. Declared task-byte weights changed from 252,200
to 2,200 before readiness (not measured total transfer).

| Timing in ms (3 runs/arm) | Full graph | Selected graph |
| --- | ---: | ---: |
| ready median | 2093 | 1142 |
| confirmed cart action median | 2687 | 1653 |

All six compared browser runs confirmed the same fixture SKU, price, currency,
quantity and exactly one server-observed cart line, and the denied/sold-out
fixture cases produced zero effects. This is a standalone synthetic
mechanism check; it is not measured TEZAM throughput or a market claim.
