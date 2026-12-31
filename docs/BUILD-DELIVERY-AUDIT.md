# Build Delivery Audit (v0.5.0-alpha.1)

This report-only build contract joins a Vite/Rollup manifest, explicitly declared
entry/action roots, optional observed build-file paths and the actual precache
list. It validates the static import closure, handles monorepo source keys, and
reports missing precache files. It does not execute, rewrite, remove or load
anything. The report is local to the build, not a public browser endpoint.

```js
import {auditBuildDelivery} from '@tezam/pulse/build-delivery-audit';
const report = auditBuildDelivery({
  manifest, buildId, encoding:'gzip', encodedSizes, buildPaths,
  mandatoryPaths:['index.html', extractedGlobalCssPath],
  precachePaths:actualPrecachePaths,
  routes:[
    { id:'guests', offline:false, entryKeys:['index.html'],
      actionRoots:['src/Guests.tsx'], criticalAssetPaths:[], observedPaths:guestTracePaths },
    { id:'kds', offline:true, entryKeys:['index.html'],
      actionRoots:['src/Kds.tsx','src/PrintAction.tsx'], criticalAssetPaths:[],
      extraPaths:declaredOfflineMediaAndWorkerFiles },
  ],
});
if(report.offline.status !== 'declared-closure-covered') {
  throw new Error('Offline precache closure incomplete');
}
```

All inputs are trusted build metadata. Supply actual output paths (not URLs,
query strings, credentials, response bodies, or user/tenant data). Include
public files and global CSS explicitly, because Vite manifest may not list
global styles when cssCodeSplit=false. `criticalAssetPaths` is optional;
omitting it includes all associated media conservatively. Setting it to []
limits to static JS/CSS and module files, and must be paired with app-owned
explicit extra assets for offline workflows. Dynamic imports required for
offline actions must be supplied as action roots. Unknown sizes never imply
zero. Existing precache paths outside the declared closure are **candidates for
review**, never instructions to delete. Without buildPaths, stale files cannot
be detected. The coverage status checks the supplied declaration only, not
browser installation, auth, cache version, local data, offline mutation/replay,
printing, or availability of external scripts. Test those end to end with
isolated browser state and offline before promoting changes.

For instrumented tests record only emitted build path identities, compare
observed files to the conservative closure, and investigate unexpected
requests. Do not equate observed absence with safe removal. Body sizes are
local compressed file counts, not network timings. Preserve service-worker
versioning, auth, tenant isolation and fallback. Never put authenticated API
responses in a shared static cache.
