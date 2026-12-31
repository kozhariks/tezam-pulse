# Pulse Asset Capsule — v0.3.0-alpha.1

This adds a reusable **build-time compiler and runtime selector**, not an
automatic source-code splitter. A single statically connected entry remains
required. Vite/Rollup cannot safely infer which application behavior is
dispensable before an interaction; the application must provide an explicit
small action entry and approve its observable equivalence. The library then
does the cross-project work: conservative static closure, shared assets,
measured compressed size, route/variant budget and adaptive selection.
Existing HTML and the module loader remain unchanged. No eval or remote imports.

## Vite integration

```js
import { pulseAssetCapsuleVite } from '@tezam/pulse/vite-asset-capsule';
export default {
  plugins: [pulseAssetCapsuleVite({
    buildId: 'replace-with-this-build-id',
    encoding: 'gzip',
    routes: [{
      id: 'catalog',
      baseline: 'legacy',
      budgetBytes: 220_000,
      variants: [
        { id:'legacy', verified:true, entryKeys:['index.html'] },
        { id:'thin', verified:false, entryKeys:['src/catalog-shell.ts'],
          actionRoots:[] },
      ],
    }],
  })],
};
```

Register the actual independent entries using the application's existing Vite
input configuration. Keys must correspond exactly to Vite's output manifest.
The plugin emits `.vite/pulse-asset-capsules.json` and does not change the
existing imports, CSS application, or HTML. The plugin measures gzip level 6,
Brotli quality 5, or raw output bytes in memory. These are build-local byte
estimates; the deployed server must negotiate matching encoding and actual
transfer sizes must be measured. Files absent from the output bundle, or
over measurement limits, remain unknown; they cannot support an optimistic
switch. Source keys with monorepo traversal segments are opaque IDs;
actual served asset paths remain strictly validated.

## Runtime (framework independent)

```js
import { selectAssetCapsule } from '@tezam/pulse/asset-capsule';
const result = selectAssetCapsule({
  plan, routeId: 'catalog', buildId: RELEASE_ID,
  enabled: pulseFeatureFlag,
  network: {downKbps: 1600, rttMs: 300},
});
const loaders = {
  legacy: () => import('./legacy-entry.js'),
  thin: () => import('./catalog-shell.js'),
};
await loaders[result.variantId]();
```

The example is illustrative: build both loaders as independent dynamic
boundaries with a truly small shared bootstrap; if the selection runs after
legacy entry loading, there is no startup saving. To avoid a new RTT, embed
the small route plan or serve it with existing configuration/HTML; include
its cost in measurements. Do not fetch a large full manifest before startup.
Use trusted, build-local metadata, validated app-owned loader maps and
matching build IDs. Never treat a manifest or plan as auth or execute
arbitrary URLs from it. Default OFF. Unknown network, unknown sizes,
incompatible build, unverified variant, insufficient benefit or warm cache
favor the legacy entry. An approved variant is a developer assertion backed
by application tests, not automatic equivalence proof. Cache hints must be
confirmed for the same build and encoding; browsers do not reliably expose
HTTP cache contents, so omit them unless known. No automatic retry of
failed code execution or side effects. Preserve application auth and action
semantics, and avoid parallel competing loaders.

The selector models one RTT plus encoded body transmission, not JS decode,
server latency, CPU, preload discovery, requests already in flight or actual
user-observed speed. The baseline and candidate are evaluated under identical
cache and network assumptions.

## TEZAM-specific handoff

The TEZAM team owns minimal catalog shell, locale splitting, provider boundaries
and real browser validation. Pulse owns build graph, variant costing, budget,
feature-flag selection and conservative fallback policy. Keep the existing
TEZAM route in place. Do not mark the thin route verified until equivalent
visible state, prices, stocks, subscription gate, booking/order routes,
navigation, auth and critical user actions are demonstrated. Use the same
source version in all arms, and include the shared bootstrap and all HTML,
CSS, locale and API resources in the benchmark. A report-only compilation
does not make the application faster.

Test the actual Vite integration without downloading dependencies:
`node bench/asset-capsule-vite.mjs /absolute/path/to/vite/dist/node/index.js`
uses a synthetic fixture and a locally installed Vite. Its real build and
ESM execution check equivalence of the two declared simple actions; the
estimated savings are not real TEZAM speed or proof of arbitrary app behavior.

## Static closure versus runtime demand

The default counts all associated manifest assets. Vite can associate hundreds
of images/fonts with a static module even though many are not downloaded
before the first action. To distinguish these, both variants may explicitly
declare `criticalAssetPaths` (including an empty array if validated). Static
module files and all styles always remain required, and declared media/fonts
are added. The full conservative inventory is reported separately as
`inventoryBytes`; omitted associated files are candidates, not a proof of
non-use. No files are removed from the bundle. This is safe only when the
application confirms actual demand via browser resource traces and action
equivalence. The selector refuses to compare different demand modes.
Do not declare assets omitted merely to reach the byte budget.


For initial cold selection, the plugin also emits `.vite/pulse-asset-decision.json`.
This compact path-free metadata is designed for embedding in an existing
HTML/config response rather than fetching another blocking request. It uses
the same cold selection model as the full plan, requires explicit coldStart:true and intentionally ignores cache
hints. For warm starts use the full plan only when already available and
cache evidence is trustworthy. Do not equate browser Network Information API
estimates to a reliable measurement; leave disabled when unavailable.
