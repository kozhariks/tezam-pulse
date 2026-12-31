# v0.9: Execution Witness and Signed Release

## Real task evidence

Use createWitnessedJourneyRunner from the browser-compatible
@tezam/pulse/execution-witness export instead of createJourneyStageRunner
in the real test adapter. It wraps the actual runner, records monotonic
start/end of each declared task and stage, and returns a bounded immutable
receipt with aliases/status/timestamps only.

    const runner = createWitnessedJourneyRunner({graph,plan,runTask,signal});
    try {
      await runner.runStage('catalog-visible');
      // real application rendering + actual user interaction
      await runner.runStage('cart-confirmed');
      // after checking actual UI and persisted server receipt:
      return {...measuredJourneyResult,execution:runner.receipt()};
    } finally { runner.dispose(); }

Pass the adapter to searchWitnessedJourneyGraph, not searchJourneyGraph,
when preparing a signed release. Every baseline and candidate must provide
a complete matching receipt. Missing, duplicate, early/late, failed or
misordered tasks block the replay. A shorter declared checkpoint than
observed stage duration fails. The actual user action still needs an
independent outcome oracle; do not generate expected outcomes in the test
instead of exercising the UI.

The report includes a SHA-256 digest of ordered per-replay witness hashes,
verified training/confirmation counts, and rejected witness count. CI can
retain the sanitized individual receipts in its approved evidence store to
recheck the digest. The digest is a commitment, not an external attestation;
without those receipts it is not an independently reconstructible proof.
No raw observations, business payloads or fixture values are included in
the signed summary.

## Build and sign (trusted CI only)

    import {hashPulseBuild} from '@tezam/pulse/build-fingerprint';
    import {signJourneyRelease} from '@tezam/pulse/release-certificate';

    const manifest = await hashPulseBuild({
      root: outputDirectory,
      buildId: graph.buildId,
      paths: completePublicBuildAllowlist
    });

    const certificate = await signJourneyRelease({
      graph, selection: witnessedSelection,
      buildDigest: manifest.buildDigest,
      scopeId: 'staging-storefront', keyId: 'ci-key-2027',
      privateKey: configuredP256SigningCryptoKey,
      expiresAtMs: Date.now() + 24*60*60*1000
    });

Node-only hashPulseBuild reads explicitly named files (strict relative paths,
size and count bounds, no traversal or symlink aliases, file-change checks).
SHA-256 includes canonical sorted paths, lengths, file hashes and build ID.
CI must supply all public build files relevant to the tested app, not secrets
or private source. The build directory must be immutable during hashing and
publish. Never put a private key inside the app or certificate. The signing
function refuses an un-witnessed or under-sampled selection and binds
actual verified confirmation counts. The CI is the trusted authority;
this is not a remote attestation scheme.

## Verify at runtime (browser-compatible, no network)

    import {verifyJourneyRelease} from '@tezam/pulse/release-certificate';

    const {plan,applied,reason} = await verifyJourneyRelease({
      graph, certificate, enabled: featureFlag,
      expectedBuildDigest: trustedDeploymentManifest.buildDigest,
      expectedScopeId:'staging-storefront',
      expectedKeyId:'ci-key-2027',
      publicKey: pinnedP256VerificationCryptoKey,
      minIssuedAtMs: keyRotationFloor
    });

ECDSA P-256/SHA-256 via WebCrypto, strict canonical JSON; expiry limited to
30 days. The expected digest/scope/key originate in trusted configuration.
A missing signature, modified artifact, rotated key, stale build, expired
certificate or absent WebCrypto returns baseline. Verification does not
itself authorize a business action. Keep the existing server authorization,
data freshness constraints and application-level kill switch. Start DEV
only; no automatic production rollout.

The root export remains browser-safe. The Node filesystem hashing tool is
a separate subpath, not re-exported by the browser root.

## Language-neutral interface

Run node bin/pulse.mjs plan < graph.json (or the pulse package binary).
verify-execution and fingerprint-build are additional commands with JSON
input and output. No HTTP, source rewriting, AI, external identities or
automatic deployment. Nonzero exit for invalid input or failed witness.
See examples/python-plan.py for a working Python subprocess adapter.
Other languages can call the same versioned JSON interface, but must
implement their actual application/fixture adapters.

## Reproduce

    node --test test/*.test.mjs
    python examples/python-plan.py
    node bench/journey-graph-browser.mjs <playwright-index> <chromium-exe> --witnessed
    node bench/release-browser.mjs <playwright-index> <chromium-exe>

The latter verifies an ephemeral real Node-generated key/signature in
Chromium, rejects a tampered certificate, changed expected digest and
expiration. Its 30-pair replay uses synthetic timings to exercise the
release gate, not to certify real system performance. The witnessed browser
journey uses real Chromium and an actual cart button/server ledger but
artificial resource sizes and backend latency, with three pairs only.
It cannot produce a production release certificate.

## 31 December 2026 witnessed smoke result

24 real Chromium replays, 12 training and 12 confirmation receipts verified,
zero rejected witnesses. The automatically selected plan was shift-heavy-half.
The actual cart operation and all declared reads completed with equal server
ledger/visible price/currency/quantity. Artificial local fixture, not TEZAM.

| Group (3 confirmation pairs) | End-to-end p50 baseline | Candidate p50 | Gain | First checkpoint gain |
| --- | ---: | ---: | ---: | ---: |
| Normal product | 3726.0 ms | 3210.3 ms | 13.84% | 21.30% |
| Unseen product | 3706.2 ms | 3206.4 ms | 13.49% | 22.18% |

No group or step p95 regression in this small smoke sample. Transcript
commitment: f3fe1cfe6b3abcf36747e87ab5440ce8a0bb2b29299d6fa789e5874e1ca1de05.
Not a release certificate: the actual browser sample uses 3 pairs, below
the required 30 confirmation pairs per group.