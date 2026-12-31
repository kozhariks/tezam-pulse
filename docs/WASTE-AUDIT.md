# Pulse Waste Audit — deterministic "AI slop" review

This is **not an AI-authorship detector**. It finds measurable review signals in
declared application traces and build metadata irrespective of who authored the
code. It makes no claim that a request, asset, UI feature or graph node is
unnecessary or safe to remove. It is advisory and never modifies a build, calls
an endpoint, moves a task or executes application behavior.

## Inputs

Use the browser-safe subpath (after package export registration):

    import { auditWaste } from '@tezam/pulse/waste-audit';

    const report = auditWaste({
      buildId: 'staging-build-2027',
      journeyId: 'catalog-journey',
      runs: sanitizedJourneyCaptures, // same JourneyTrace shape as auditJourney
      minSamples: 3,
      largeTransferBytes: 64 * 1024,
      budgets: [{
        caseId:'catalog', profileId:'slow4g', checkpointId:'catalog-ready',
        maxInitiatedRequests: 20,
        maxInitiatedTransferBytes: 256 * 1024,
        maxReadyMs: 2000
      }],
      artifacts: [{
        label:'hero-script-a', sha256:encodedDigestFromBuild,
        encoding:'br', resourceKind:'script', comparisonDomain:'public-store',
        classification:'public-static', encodedBytes:32900
      }, {
        label:'hero-script-b', sha256:encodedDigestFromBuild,
        encoding:'br', resourceKind:'script', comparisonDomain:'public-store',
        classification:'public-static', encodedBytes:32900
      }]
    });

Optionally pass a closed JourneyGraphInput (without trainingRuns/maxPlans) and
workAliases entries {nodeId,workAlias,comparisonDomain} for nodes the app developer
explicitly nominates for further duplicate-work review.

Budget values are an application/device-profile policy, not universal targets.
Use the same action, dataset, authorization, cache state and network profile for
each repeat. Group IDs/checkpoint names are stable application aliases, not raw
URLs, tokens, user IDs, query strings, payloads, account IDs or names. Capture
only the metadata the adapter is authorized to collect. Alias validation cannot
detect PII encoded in a seemingly valid alias; that remains the adapter's job.

A complete capture must list every measured request once at the checkpoint where
the request was initiated, including requests finished after readiness. The
request transferBytes metric must be consistent across the captures and may
include response headers depending on the instrumentation. Unknown bytes are
represented by null, never zero. Pending/failed requests, error counts or an
incomplete run block every observation-based finding for that group. A missing
captureComplete marker or malformed timing rejects the input. The output
contains no request body, URL, content hash, raw artifact metadata or arbitrary
exception detail.

## Findings (review only)

- repeated-read-review: same declared read alias initiated more than once
  by readiness in every successful repeat. Same alias is NOT equivalence
  (arguments, ACL, freshness or side effects may differ).
- late-completion-review: a read or asset initiated by readiness finishes
  after the checkpoint in every repeat. Rendering order alone proves neither
  independence nor waste. Lag is measured after readiness, not potential
  speedup.
- large-transfer-review: known transfer total for a read/asset alias initiated
  by readiness exceeds the configured threshold in every repeat. These are
  totals for requests initiated by readiness, not bytes already received by
  readiness; some transfers may continue afterwards.
- duplicate-content-review: mutually comparable public artifacts with the
  same exact encoded-artifact SHA-256 digest, encoding, resource kind,
  comparison domain and declared byte count, each observed transferring
  nonzero known bytes in every repeat. Script execution, cache keys, CSS
  scope/precedence, CSP, URLs, decode costs or application semantics may differ.
  It is a duplicate-byte observation, not deduplication permission or a
  savings estimate. Cache hits or unknown bytes alone cannot nominate a
  duplicate. Only trusted build/capture adapters can assert the digest and
  comparison domain; the audit does not hash arbitrary resources.
- budget-breach-review: an explicit case/profile/checkpoint budget exceeded
  in every repeat. Request and transfer totals include writes because they
  impose pressure, but a write never becomes an optimization candidate.
  Unknown totals suppress a transfer-byte breach.
- same-declared-work-review: explicit work aliases, effect, comparison domain,
  baseline stage and exact dependency IDs match in a validated declared DAG.
  This is declaration-only, not evidence that the actual execution duplicated
  logic or produced equivalent output. It does not infer a graph from code.

No scores for "AI likelihood", no source-language assumptions, no summed
"estimated savings", no auto-remediation. Overlapping findings may refer to the
same requests. Findings are deterministically ordered, capped per checkpoint
(100 default; 200 hard max), and explicitly report omitted count. Input limits:
512 captures, 32 steps/capture, 4096 requests/step, 100000 requests overall,
4096 artifact and budget declarations, 256 graph nodes/work aliases. Strict
closed records and plain data-only arrays prevent unexpected extra payloads
or accessor execution in the intended trusted-adapter usage. Not a sandbox
against malicious JavaScript proxies. Invalid input fails closed.

Next step: review a specific candidate with the app owner; declare legal release
windows and permitted trace aliases, then use Pulse's isolated paired holdout,
execution witnesses, independent outcome oracle and signed release gate. Never
remove an asset or skip a business operation based on this audit alone.

## Actual browser smoke fixture

    node bench/waste-browser.mjs <playwright-index> <chromium-exe>

Three Chromium ResourceTiming captures of a deliberately redundant local
fixture on shaped Slow 4G. Exactly five declared requests observed in
each, no failures or missing captures. Detector found two repetitions of
the same read alias, two public byte-identical 65,536-byte artifacts
transferring 131,672 bytes including observed overhead, a late decoration
finishing median 571ms after readiness, and request/transfer budget breaches.
This is a controlled fixture, not evidence that any real TEZAM request
is redundant or safe to remove. A full third-party app adapter must
establish capture completeness and use explicit aliases before calling
this audit.