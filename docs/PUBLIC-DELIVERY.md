# Pulse Public Delivery (v0.10 alpha)

A new lossless application representation for explicitly public, immutable
flat tables, plus revision deltas and cost-based delivery selection. Pulse
does not invent a gzip/Brotli replacement or modify TCP/IP packets. It
removes structural repetition **before** standard HTTP compression, and
can avoid retransmitting unchanged public rows. It is not a generic
compression service for arbitrary sensitive data.

## Public table contract

    import {
      packPublicTable, unpackPublicTable, createPublicTableDelta,
      applyPublicTableDelta, hashPublicTable, createPublicSnapshotStore
    } from '@tezam/pulse/public-packet';

    const contract = {
      classification:'public-static',
      schemaId:'public-catalog-v1', scopeId:'public-collection',
      revision:'build-42', key:'id',
      fields:[
        {name:'id',type:'integer',nullable:false},
        {name:'name',type:'string',nullable:false},
        {name:'priceCents',type:'integer',nullable:false},
        {name:'currency',type:'string',nullable:false}
      ]
    };

    const packet=packPublicTable({contract,rows});
    const exactRows=unpackPublicTable({contract,packet});

Contract fields are ordered, closed, and scalar (string, safe integer,
finite number, boolean, nullable). Row identity is unique and must be a
non-null integer or string. Object key order and -0/0 follow JSON
semantics; array/row order, Unicode, price numbers and all fields survive
roundtrip. For exact monetary arithmetic prefer integer minor units with
explicit currency. This is semantic lossless, not byte-identical JSON.
Bounds: 32 columns, 10,000 rows, 60,000 cells, 4,096 UTF-16 code units per
string, 4 MiB normalized JSON character limit and 512 dictionary entries.
Use bounded pages for larger datasets.

The encoder removes repeated row keys and chooses per-column raw vectors,
run-length sequences, dictionary indices or safe integer delta runs by
actual serialized representation size. The decoder verifies the exact
contract and expansion limits. Unknown/malformed encoding fails closed;
there is no speculative loss of fields, rounding, lossy image processing,
or reordering.

## Revision updates

    const delta=await createPublicTableDelta({
      baseContract, targetContract, baseRows, targetRows
    });
    const updated=await applyPublicTableDelta({
      baseContract, targetContract, baseRows, delta,
      expectedTargetDigest: trustedResponseDigest
    });

A delta carries removals, changed/new rows (the same packed table format)
and explicit order only when the natural retained/appended order would
be wrong. Includes SHA-256 of exact base and target contract + ordered
rows. Different schema, public scope, stale/corrupt base, duplicate keys,
bad ordering or mismatched target checksum cannot produce a new snapshot.
Hashes detect content mismatch; not origin authentication. Serve via
authenticated deployment transport, and obtain the expected digest from
the trusted response/manifest.

Use createPublicSnapshotStore for client update races:

    const store=createPublicSnapshotStore({contract});
    const ticket=store.beginUpdate(); // call BEFORE the network request
    // ticket.baseHint is revision + digest or null. No private records.
    // Ask the authorized public endpoint for a negotiated representation.
    const result=await ticket.acceptDelta({targetContract,delta,expectedTargetDigest});
    if(result.reason==='FULL_REQUIRED'){
      // Fetch full conventional or packed snapshot; same current ticket.
      const fullRows=unpackPublicTable({contract:targetContract,packet:fullPacket});
      await ticket.acceptFull({contract:targetContract,rows:fullRows,expectedDigest:expectedTargetDigest});
    }

The store is memory-only, per public domain. New requests and reset
invalidate older tickets, and a late asynchronous response cannot overwrite
a newer snapshot. Failure leaves the existing immutable state untouched;
do not display stale information if the app requires freshness. A revision
is an opaque version, not a numeric sequence; trusted endpoint still
decides which version is current. No offline writes, global cache, identity
tokens or authorization decisions.

## HTTP preparation and negotiation (server adapter)

Node-only subpath (the browser root does not import Node zlib):

    import {preparePublicDelivery,choosePublicDelivery}
      from '@tezam/pulse/public-delivery';

    const prepared=await preparePublicDelivery({
      contract:targetContract, rows:targetRows,
      base:{contract:baseContract,rows:baseRows},
      mode:'precomputed'
    });

    const response=choosePublicDelivery({
      prepared,
      acceptedEncodings:['br'], // only actual negotiated HTTP encodings
      acceptedFormats:['json','table','delta'], // client capability
      enabled:devFeatureFlag,
      approvedVariantIds:verifiedProfileVariants, // trusted app/CI policy
      clientBase:{revision:baseRevision,digest:baseDigest},
      network:{downKbps:128},
      decodeMs:measuredTargetDeviceCosts
    });

The preparation job materializes concrete identity/gzip/Brotli variants,
checks exact roundtrip and records actual body sizes and preparation cost.
Precompute/cache by immutable revision; avoid creating all formats for each
production request. Dynamic mode includes the entire measured preparation
cost for novel candidates versus conventional own preparation, but is a
cost-analysis mode, not a recommendation to recompress every request.

The chooser estimates local delivery cost: body bits / measured downlink
plus actual device decode/parse/reconstruction costs (and preparation
when dynamic). Compare with the best measured negotiated conventional
compressed JSON, not raw JSON. RTT common to the same single HTTP request
does not change the absolute modeled difference. These estimates are not
end-to-end measured user-action percentages. Feature is disabled by
default. Even when enabled, the server must supply an approved profile
variant list from an isolated paired verification, not user header values.
Absent authorization, client support, matching base, known profile,
complete baseline decode measurements, or sufficient net gain, select
conventional JSON. Unknown 2G/4G labels are not accurate speed estimates.

The adapter sends response.body byte-for-byte, normal Content-Encoding
(gzip or br, omit for identity) and explicit format/revision/digest metadata
for the opted-in client. Do not double-compress via middleware. Never
introduce a generic URL-fetching proxy. Cache by public scope, schema,
revision, actual encoding and representation format. Delta should be
no-store unless the cache key includes the exact base digest/revision and
all other dimensions. Negotiate using actual HTTP accept-encoding/q policy
and explicit client capabilities; prevent shared-cache variant confusion.
No personal/tenant-private data or secrets, no compression of secret
values mixed with user-controlled content, no security bypass. The schema
and field-name checks are defense-in-depth; a field named "name" can still
contain personal data and is the adapter's responsibility.

For private CRM flows use the existing protected read/batch scheduler and
verified graph optimization, not this public transport. Existing public
endpoint freshness rules and server-side validation of price/stock/order
still apply. Do not use a public snapshot as the authoritative purchase
ledger.

## Mobile experiment (real Chromium, artificial data)

Run:

    node bench/public-mobile-browser.mjs <playwright-index> <chromium-exe>

1200 synthetic catalogue products, 12 price changes (1%), consistent
revision order and field semantics. Chromium viewport 390x844, touch
emulation, 4x CPU throttle, Slow 4G 200,000 B/s/150ms and shaped 2G
16,000 B/s/300ms. Three paired fresh browser contexts per comparison;
warm comparisons preload the same base snapshot before measurement.
Network response is actual Brotli with identical HTTP semantics. Measure
fetch + decode + render 24 rows + actual tap/click inspect action; verify
the whole row digest and visible price/currency independently. Shell is
already loaded; this is not cold navigation or a physical phone result.

| Representation | Body bytes |
|---|---:|
| Raw JSON identity | 222,572 |
| Conventional JSON gzip | 18,250 |
| Conventional JSON Brotli | 11,072 |
| Packed table identity | 34,877 |
| Packed table Brotli | 1,665 |
| Delta Brotli (warm exact base only) | 530 |

Table + Brotli is 84.96% smaller than conventional Brotli, delta + Brotli
95.21% smaller for this specific 1% change fixture. No implication of
similar ratios on every dataset.

After eliminating redundant canonicalization, measured decode p50 fell
from ~71ms to ~32ms for table and ~157ms to ~57–63ms for delta on the
throttled synthetic profile. Correctness checks remained active.

| Scenario/profile | Conventional action p50 | Candidate action p50 | Change |
|---|---:|---:|---:|
| Cold full snapshot, Slow 4G | 386.6 ms | 354.0 ms | -8.43% |
| Warm version refresh, Slow 4G | 394.3 ms | 380.3 ms | -3.55% |
| Cold full snapshot, shaped 2G | 1185.7 ms | 652.3 ms | -44.99% |
| Warm version refresh, shaped 2G | 1190.9 ms | 595.3 ms | -50.01% |

The warm 4G delta did not clear the 5% end-to-end gain gate and had
higher observed p95 (432.4 vs 398.5ms; three samples only). Do **not**
select it for that profile just because it is smaller. Results are smoke
validation, not release acceptance; no production deployment. On fast
networks or weak CPUs, ordinary compressed JSON may be best. This is
why data-aware encoding + measured selection is preferable to a universal
"ship fewer bytes at any cost" rule.

Next: verify actual public TEZAM catalog DTO with the same rows, image and
UI state; compare against optimized compressed pagination, test real
physical phones plus Telegram WebViews, 30 pairs per profile/holdout,
stale snapshot and offline/return navigation. Use Witnessed Journey
Selector + signed release for opt-in DEV acceptance.

### Repeated final smoke with measured gate + model

A second repeat used the existing paired Journey Gate (3 pairs only, 5%
median gain + p95 guard) before passing any approved experimental variant
to the cost chooser. All whole-snapshot digests and actual visible action
outcomes matched. The result is deliberately conservative, not a 30-pair
release.

| Profile/scenario | Baseline p50 | Candidate p50 | Observed gain | Smoke gate / model choice |
|---|---:|---:|---:|---|
| Slow 4G cold | 388.5 ms | 370.1 ms | 4.74% | insufficient / JSON br |
| Slow 4G warm | 378.9 ms | 389.0 ms | -2.67% | insufficient / JSON br |
| Shaped 2G cold | 1189.3 ms | 652.1 ms | 45.17% | pass / table br |
| Shaped 2G warm | 1186.8 ms | 580.5 ms | 51.09% | pass / delta br |

2G p95 action 1192.2 -> 655.3 ms cold and 1191.6 -> 587.6 ms warm.
The cost model alone can prefer an alternative when a short experiment
finds no repeatable action gain; the gate must precede the model. On 4G
the final conservative result is conventional Brotli JSON. Production
approval still requires distinct fixtures and 30 confirmation pairs per
group. Reusing the same immutable revision for different content is also
rejected by the client snapshot store.