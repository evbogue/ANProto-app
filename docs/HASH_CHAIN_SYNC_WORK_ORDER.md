# Work order: Sync from author heads and reply links

Sync the Wiredove / ANProto App feed by starting at author chain heads, walking backward through signed `previous` links, and following signed reply links out to the posts they reference. Finish acceptance before consolidating or replacing the relays used by existing readers. See the [domain consolidation work order](DOMAIN_CONSOLIDATION_WORK_ORDER.md).

## Reader behavior

1. Ask available peers for candidate heads for the authors the reader follows, including the reader’s own author and an author whose profile is open when applicable. Merge candidates across peers. Walk every verified head, including forks, and reuse traversal already completed where chains meet.
2. Fetch each record by ID and verify its original signed bytes. A `previous` link on a supported author record must resolve to the same author. Apply link semantics by record type so Git ancestry and edits keep their existing meaning.
3. When a post is a reply, fetch its signed parent by ID, even if the parent author is outside the follow list. Verify the parent’s identity when the reply declares an author, and honor an exact signed revision reference when present. Follow the parent’s reply links toward the thread root. A parent fetched for context does not add its author to the followed set or start a walk of that author’s full history. Use existing reply parsing for historical posts.
4. Persist verified IDs and bytes, known heads, and unresolved links on the reader. Mark traversal progress only after the corresponding records are durable. Bound work per refresh, prioritize the visible feed or thread, and resume unfinished walks later. Retry a missing predecessor or reply parent through other peers or after reconnecting. Deduplicate fetches and display entries by record ID.
5. Derive feed membership from the selected author histories and use reply parents to render conversation context. Keep display ordering deterministic across relay switches and verify existing profile, edit, and reply behavior.

Peers advertise candidate heads and serve exact records. An empty response leaves previously verified heads intact. The reader’s verified records and pending links survive relay switches, restarts, and offline reloads. Discovery of new authors and recovery of historical records outside the reachable graph are separate work. Keep existing inventory and public lookup paths available for their current consumers and legacy migration. A relay-local cursor cannot drive the new reader’s progress or be carried across relay inventories.

## Implementation and acceptance

Start from the existing author-tip and reverse-chain reader. Identify where the active feed also uses inventory discovery, then make head and reply traversal sufficient for the in-scope feed. Use the [APDS verification handoff](APDS_VERIFICATION_HANDOFF.md) for shared verifier and poll measurements.

- In a disposable two-relay fixture, derive the expected reachable IDs independently from the selected heads, same-author predecessors, and recursive reply parents. Assert the reader retrieves those exact signed bytes with inventory discovery disabled. Include two heads for one author, a shared ancestor, an unfollowed reply parent and thread root, and unrelated records outside the graph.
- Hold back a predecessor and a reply parent. Switch relays, restore connectivity, and verify the reader fills both gaps without dropping cached posts or duplicating entries. Include different relay arrival orders, a restart during traversal, and offline reload. Verify a tampered record, wrong predecessor author, or mismatched declared reply author cannot satisfy a link.
- Verify the visible feed and thread render progressively, with a bounded first refresh and a way to continue into older history. Measure initial catch-up, an unchanged poll, and one new reply. Record requests, bytes, verification work, and timing.
- Before a relay cutover, test old browser tabs, inventory checkpoint migration, and rollback against different relay orderings. Retain usable legacy endpoints and protect existing writes, exact record lookups, public shares, profiles, media, notifications, and Git announcements. Record which versions and configurations passed.

The checks below preserve earlier implementation evidence. They establish reverse-chain and relay-switch behavior in the scenarios they cover. The reply-link graph acceptance above is the completion criterion for this order.

## Opt-in browser implementation

Set `ANPROTO_RECORD_SYNC=heads` on a standalone test app to use head and reply traversal for the regular site feed. The author-specific bootstrap timeline retains its existing path. The graph reader has its own verified browser store and reconstructs pending links by replaying signed records. `ANPROTO_RECORD_SYNC=1` retains the inventory-backed reader for comparison and rollback.

The two-relay browser harness exercises both modes. Its head-mode case blocks inventory discovery and checks a cross-relay predecessor, an unfollowed parent and root, the parent's signed edit, and offline reload. Keep the broader rollout and old-client checks above open.

## Baseline regression harness

With Node 22+ and a sibling APDS checkout prepared with `npm ci`, run from
Wiredove:

```sh
node anproto-app/scripts/measure-sync.mjs ../apds 200 5
```

The script starts two independent loopback APDS processes with temporary
stores and disabled peering. It writes a signed chain through the app's
APDS adapter, gives the second relay a different arrival order and one
additional record, and checks replay against the exact signed fixture.
It measures archive response bytes, pages, client verification attempts,
time through the first verified archive page, and total reader time.
These are loopback archive measurements. Browser rendering, relay resource
usage, network latency, and candidate measurements require separate runs.
A cold reader starts from an empty checkpoint against an already-running
relay.

The initial run used Wiredove `9fafef1` and APDS `ac16ce1`. Across five
runs with 200 fixture records, resuming the first relay's cursor against
the second omitted the additional record each time. Resetting and replaying
recovered all 200 exact records but transferred 74,363 response bytes and
reverified all 200. Median reset replay was about 2.5 seconds on that
runner. Use the same fixture and runner for comparisons before drawing
performance conclusions.

Start the candidate with a verified-record ingest boundary shared by live
updates and local rebuilds. Signature-first arrivals remain pending until
the corresponding body is validated. A valid same-author child supersedes
its parent as a tip only after both records and the record-type-specific
link are verified. Treat the index as rebuildable and the exact signed
records as durable source data. Each relay owns its index and each reader
owns its verified IDs, pending gaps, and any peer-scoped resume tokens.
A relay's restart, replacement, or empty response must not erase reader
progress. Compare candidate discovery to the independently signed fixture
manifest and compare its index to a full-scan test oracle before wiring
it into either app.

## Shared sync candidate

The candidate creates one verified record index per peer. It updates author
tips and unresolved predecessors on ingest, including when children arrive
first. It retains non-chain records for ID discovery. Verification and the
caller's persistence operation complete before a record becomes visible
in the index. The caller owns the durable store and can rebuild the index
by ingesting its saved signed envelopes. Tip traversal checks the expected
author and returns a retryable position when it reaches a missing record
or the work budget. ID discovery still covers histories outside those links.

Run the conformance fixtures in Node from the repository root:

```sh
node --input-type=module -e "import('./anproto-app/scripts/peer-sync-conformance.mjs').then(m => m.runConformance())"
```

To run those same fixtures in a browser, serve the repository root on
loopback and open `/anproto-app/scripts/peer-sync-conformance.html`.

The benchmark above now also reports `candidateSwitch`. It seeds the
receiver with its own verified history, builds a separate index from the
second relay's actual inventory, and serves a static ID snapshot through
a test-only HTTP server. The receiver fetches missing envelopes from the
second relay's existing exact-record endpoint. Index construction and
receiver cache hydration happen before timing. This measures a warm
receiver switching sources and still enumerates every advertised ID.
It does not measure cold boot, browser rendering, or production overhead.

In five loopback runs with 200 signed records, the candidate recovered the
one missing record with two ID pages and one exact request. The median
was 24 ms and the combined response bodies were 9,814 bytes. Reset and
replay took a median of 2.45 seconds and 74,367 response bytes.
Each run compared the recovered exact record bytes against the fixture.

Before app integration, wire the index to completed-record events and
rebuild in APDS, validate production record classification and durable
recovery, and add incremental discovery so an unchanged peer need not
send its entire ID inventory on every poll.

## Node and browser integration

Use a Node APDS relay with `GET /records/sync` and start the standalone
application with `ANPROTO_RECORD_SYNC=1` and `APDS_ORIGIN` pointing to that
loopback relay. The application proxies discovery and exact-record batches
through `/api/record-sync`. Leave the flag off to use the previous feed
paths while validating the new pairing.

The relay's discovery token identifies an offset in that running relay's
inventory. An unknown generation causes a scan from the beginning of the
new inventory. The browser keeps signed envelopes in its own IndexedDB
store, reverifies them on reload, and uses tokens only during the current
reader session. It can render cached data before contacting the relay.
An empty reader requests a bounded recent batch before walking the
inventory. An unresolved envelope leaves its discovery page retryable.
The browser and a Node consumer can run the same reader with different
storage adapters.

Build the app and install the legacy server dependencies before running
the integration check from the Wiredove checkout:

```sh
npm --prefix anproto-app ci
npm --prefix anproto-app run build
npm --prefix shared ci
npm --prefix shared exec playwright install chromium
node anproto-app/scripts/test-record-sync-browser.mjs ../apds
```

The test uses two disposable Node APDS relays and blocks browser WebSocket
traffic to isolate the archive path. It checks the unchanged poll, a
switch between differently ordered inventories, a subsequent publication,
and browser reload with the relay offline. It also checks that a Node
reader's local records change only when that reader refreshes.

Legacy readers, public share views, and the original gossip endpoints
retain their existing interfaces. Keep production cutover and domain
consolidation gated on wider performance, compatibility, and rollback
rehearsal.

## Author-tip gossip

Node APDS serves `GET /gossip/heads/v2` for up to eight repeated `author`
parameters. Each result returns up to 16 local candidate tips and a
`more` flag. Supply the last tip ID as `after` with one author to
continue. The relay builds the index on first use, updates it from
completed inventory records, and rebuilds it after a local purge.
The standalone Node app proxies the route at `/api/record-sync/tips`.

The browser prioritizes the open author or thread and followed authors.
It can query the site's relay and one additional enabled relay per poll.
The shared browser and Node reader treats tips as hints and follows
verified same-author links within a work budget. It retains independent
retry positions and stops at an ancestry it has already checked. The
archive's ID pages still cover non-chain records and undiscovered authors.

The browser integration test holds the archive discovery request until
a post renders via tip gossip. Its Node reader also merges separate
branches, fetches a late predecessor from another relay, and checks
that an unchanged settled chain needs only the tip request. After a
new descendant arrives, it checks that tip discovery fetches exactly
that one envelope. These are request-count checks on loopback.

## Relay and reader state ownership

Each APDS relay owns its signed records, inventory, author-tip index, and
cursor generation. Each browser or Node reader owns its verified local
copies, author indexes, pending requests, and pagination position. The
standalone server forwards sync GET requests over HTTP. It uses no client
database, filesystem mount, or signing key to answer them. Sync requests
carry no cookies or referrer. Publishing remains a separate operation
that sends a signed envelope.

A relay restart, replacement, or purge can invalidate the reader's
pagination token. The reader starts discovery again from the relay's
replacement generation and retains its own verified records. A purge is
local to the relay. Local reader deletion requires its own explicit
operation. The integration test checks that readers can see the union of
two histories while each relay retains its own history.

## Follow-up: retire the legacy Deno relay

Make Node the only supported server runtime for Wiredove and APDS; keep
the shared sync code runnable in browsers and Node. The new sync passed
the Chromium and Node two-relay tests. The legacy Node↔Deno checks could
not start the Deno relay because this environment could not download its
startup dependencies. That is a reason to remove the extra runtime from
the supported setup, not evidence of a sync regression.

Before removing the Deno entry points, document and rehearse migration
of any remaining Deno deployments to Node. Verify exact signed-record
preservation, publishing and lookups, relay gossip and reconnect, and
rollback. Once the migration is verified, remove Deno-only setup and CI
steps and keep equivalent Node and browser coverage.
