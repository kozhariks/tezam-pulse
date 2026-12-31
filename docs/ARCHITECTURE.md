# Pulse architecture — verified application acceleration

## Product thesis

Pulse is a language-neutral control plane for reducing the time to a usable
business action without changing its externally observable outcome. It is
not a new compression codec, reverse proxy, browser replacement, or a
universal automatic code rewriter. The goal is to make optimization a
repeatable compilation, measurement, and verified release process.

Today the implementation is JavaScript/TypeScript plus an offline JSON CLI;
a Python process can call the exact same planning core. Client and server
adapters remain explicit. "Any project" is a target, not a current guarantee.
A well-optimized application may have no legal opportunity for further gain.
The correct result in that case is an unchanged baseline.

## Layers and ownership

| Layer | Responsibility | Current status |
|---|---|---|
| Application adapter | Declares tasks, authorized dependencies, release windows, real action checkpoints and fixture oracle | Application-specific; TEZAM adapter in development |
| Pulse Scan | Repeated trace analysis and build closure audit, identifies candidates, never infers causality from request order | Journey/Build Delivery Audit APIs |
| Pulse Engine | Deterministic plan generation, protected roots, stage constraints, bounded dependency execution | Action Compiler and Journey Planner |
| Pulse Verify | Paired experiments, unseen cases, independent outcome check, task execution witness | Implemented, isolated fixtures |
| Pulse Release | Hash immutable build files; sign tested graph/plan + evidence + scope with CI key; runtime rejects stale/tampered evidence | Implemented in v0.9 |
| Integration protocol | Portable JSON graph / verification / build hash, no dependency on app framework | CLI + Python example; Node runtime required |
| Service / dashboard | Project onboarding, build connector, comparison visualization, evidence storage | Roadmap; not implemented |
| Runtime observability | Opt-in aggregate field telemetry, profile-specific degradation detection, kill switch and rollout | Future implementation |

No AI is required in the core. Search is bounded and deterministic; the
same declared graph produces the same legal candidates. Actual selection
may differ by measured environment and fixture.

## Pipeline

1. Capture the user's real journey, not just page navigation. Separate
   asynchronous data dependencies from UI/action boundaries and obtain
   authorization for every read. Do not treat HTTP GET as necessarily safe.
2. Create the graph IR using stable aliases, not raw URLs or personal IDs.
   Declare legal stage windows explicitly. Protected auth, pricing,
   inventory, checkout writes and permission checks may not be moved by
   speculation. Build closure and data contracts are input evidence.
3. Generate distinct legal schedules. Never skip a task or move it beyond
   the final checkpoint. Other modules can propose approved asset capsules
   or projected DTOs; each transformation has its own contract.
4. Execute the whole journey on the isolated same build with actual UI
   actions and independently verified persisted effects. Witness the stage
   execution and check every expected task, timing and dependency.
5. Train with paired baseline/candidate measurements. Confirm exactly one
   winner on distinct holdout fixture(s). For release: at least 30 pairs
   per group, 5% median gain and p95 guard on the overall action and each
   checkpoint. Add appropriate profiles (cold/warm, Wi-Fi/Slow 4G/2G),
   roles, failure cases and large datasets. Do not hide expensive work by
   ending the measurement earlier.
6. Hash the exact public build artifacts in trusted CI; sign only the
   witnessed accepted plan, with a scope/key identifier and expiry. The
   signed execution transcript digest joins the experiment and the release.
7. App supplies trusted expected digest, graph/build/contract, scope and
   public key, and explicitly opts in. If anything is unavailable, expired,
   inconsistent or unauthorized, run the original baseline. The backend
   still independently enforces ACL, state freshness and all writes.

## Trust boundaries and limitations

- The app/CI supplies the task graph and fixture oracle. A malicious
  adapter can lie about what its callback actually did; a local witness
  cannot establish arbitrary application semantics or remote attestation.
  The independent server ledger and actual UI actions are essential.
- Never grant access based on a client plan or signature. Pulse's signature
  authenticates a release artifact from a configured signer, not a user,
  payment, identity, authorization, transport, or business operation.
- Keep the private key in CI/KMS. Pin public keys and expected build
  metadata via trusted boot configuration, not certificate-provided keys.
  Expiry and minimum issuance time are protection against accidental
  stale/replayed releases under a trusted runtime clock, not a replacement
  for proper key revocation or server-side security.
- Hash a complete, explicitly supplied immutable set of built artifacts
  before publishing; the hash proves the selected bytes, not that the
  allowlist included the whole app. Bind the digest in a detached trusted
  manifest to avoid self-referential hashing. The browser does not
  automatically re-hash all network responses. Use the existing deployment
  integrity system, CSP/SRI where appropriate and secure transport.
- Do not upload source, HARs, request bodies, tokens, cookies or receipts
  to a shared analytics service. The CLI works offline. Signed summaries
  contain bounded numeric evidence and aliases, not business state.
- The complete plan remains disabled on unsupported platforms (including
  WebViews lacking secure-context WebCrypto). No duplicate writes in a
  fallback. An in-progress failing stage stops, does not automatically retry,
  and cannot undo already completed effects.

## Route to a multi-stack product

First prove the core on actual TEZAM workflows (catalog/cart, bookings,
admin client details, POS/KDS online) with matched optimized baseline.
Next prove it on an independently sourced, legally reusable application
in a different stack and implement its smaller adapter. A Python example
already exercises the planning JSON contract, not end-to-end optimization.
Then add deterministic graph extraction from supported build manifests,
typed API schemas and trace hooks. Extraction can nominate; unknown or
ambiguous dependencies must be protected or explicitly reviewed. General
URL-only Scan may report opportunities but cannot safely rewrite an
uncooperative remote application. A deployment owner must provide an
adapter, fixture oracle, consent, and trusted build context for Engine.

Release criteria for 1.0: reproducible performance against strong manual
baselines in multiple stacks, real end-to-end state equivalence, measured
CPU/memory/network overhead, test coverage for cancellations and stale
state, signed artifact and rollback integration, documented adapter
contract and stable versioned schemas. No market-first or universal speed
guarantee is asserted.

## v0.10 extension: data-plane and mobile experience
The public snapshot data plane adds lossless column encoding, exact revision deltas, a race-safe client store and measured selection against already compressed JSON. It is deliberately public-static only, not a general private-data compression layer. Waste and Mobile Usability audits are report-only and can feed approved graph candidates and release tests. The browser fixture shows a substantial 2G improvement but much smaller/negative gains for some 4G candidates; the engine must reject non-beneficial representations. See [Public Delivery](PUBLIC-DELIVERY.md), [Waste Audit](WASTE-AUDIT.md), [Mobile Audit](MOBILE-AUDIT.md).
