# TEZAM DEV — proposed integration contract

This standalone repository contains no copied proprietary app sources. The following is a plan for the TEZAM team, not a deployed patch.

## Scope and rollout
- Add package to monorepo via private Git dependency after review; no public registry publication. Start in an instrument-only feature flag on one DEV tenant. Do not change PROD or credentials.
- Objective: same visible state and authorized action outcomes, lower first-action latency. Do not enable a global fetch interceptor. Each route declares only its own operations, dependencies, priority and trusted transport.
- In a React route, keep a stable opaque lane object, advance generation on route/auth/tenant change, create an AbortController for each navigation, invalidate prior read scope and abort prior controller during cleanup. Never use auth token, URL, phone, tenant identifier, or account ID as a scheduler event/telemetry label. Export only the sanitized PulseObserver report.
- Render public shell independently where safe. Protected data must remain behind existing Telegram/session authorization gates. Never bypass Telegram initData exchange. For authenticated UI, commit only under current generation, verified read scope, and active route. All server writes and availability/price/permission decisions must remain authoritative.

## Proposed pilot graph

| Node | Dependencies | Priority | Existing area |
|---|---|---|---|
| `auth-ready` | — | critical for protected route | Current Telegram/session verification |
| `route-shell` | — | critical | minimal code, CSS, no private data |
| `public-company` | — | critical where needed | existing verified public bootstrap |
| `catalog-categories` | company if required | critical or visible | existing category bootstrap |
| `products-page` | auth if protected; selected category | critical | existing paginated endpoint |
| `action-ready` | shell, relevant auth/data | critical | actual usable screen/target, not just spinner |
| `visible-images` | product data | visible | media; don't block button readiness unless essential |
| `optional-prefetch` | route ready | background | next route chunks, nonessential widgets |

For guest web pages, omit the protected auth dependency only where the existing application explicitly permits it; use an allowlisted public DTO. Never mix private response data with guest cache.

## Admin
Current local build config `packages/apps/admin/vite.config.ts` precaches broad file types. A local `sw.js` listed 542 assets / 31.5 MB uncompressed (not an actual transfer measure). Workbox installation can fetch resources sequentially. First separate minimal shell from optional/preparatory offline packages; preserve required offline POS/kitchen functionality and test it separately under offline mode. Do not remove service worker protections or break deployment update/rollback.

Existing API `packages/core/src/entities/admin/adminBootstrapApi/adminBootstrapApi.ts`: bootstrap already supports parallel sections. Its hook enables extended data only once core succeeds. Annotate true dependency vs unnecessary gating; let ready path finish independently. `count=20` pagination must remain default. Batch on server only where authorized, and preserve per-section failure semantics. Measure actual response time for same page, with and without background activity.

## Mini App
`packages/apps/beauty/src/index.tsx`: current launcher waits for Telegram initData before protected app boot. Keep that contract; only static safe preparation can occur in parallel. Do not log raw initData or token (the local source/build had a debug marker; remove and audit). Use the existing authenticated transport, not fake Telegram initData in production. Benchmark within Telegram Web and physical devices; not direct app URL outside the allowed host.

## Tenant web storefront
`packages/apps/webclient/src/index.tsx`: existing startup intentionally waits for company/categories data to prevent layout shift and empty first paint. Do not simply remove waits; encode necessary dependencies explicitly, use shared in-flight promises where valid, render stable shell, avoid duplicate requests. Profile Next web storefront separately. `getClientBootstrapApi` already parallelizes core/catalog/categories then company settings; assess whether settings can be returned with company or are independent. Compare to a manually improved baseline to isolate SDK gain.

## Acceptance
- 30 launches per variant/network on same device, cold/warm separated. Same route and seeded content. Measure auth, actionable paint, initial data bytes/requests, first visible image, background completion, p50/p95, CPU and server costs; use Network and Server-Timing separately.
- Exact reference vs optimized visible state + route actions; adversarial cross-tenant/auth and late-response checks; no duplicate orders or unauthorized data; no secret telemetry. Verify failed/canceled operations, loss/reconnect, offline POS + cash register and rollback.
- Keep original path and runtime kill switch. Start with observe-only, then enable strict readiness on DEV for one route. Do not claim universal speedup before independent app benchmarks.
