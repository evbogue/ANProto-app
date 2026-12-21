# Recover missing Git blocks through Anproto gossip

In progress · Shared reader and automatic Git block recovery deployed

A publisher can push offline, reconnect, and eventually disconnect again. A fresh reader must then be able to open the exact signed commit from the server without a domain-hosted Git bundle or block origin. While data is missing, opening the page actively requests it and shows verified progress until the page renders.

## Shared Git replication rollout · 20 December 2026

Keep one dedicated Git service for the APDS bootstrap repository. All other Git synchronization belongs to Anproto’s shared replication queue. Preserve offline publishing and links to pinned commits. Do not add a polling process per repository or per domain.

On 20 December 2026 the single-vCPU host ran nine dedicated Git reader units, including two for ANapp. Five polled every 10 seconds and four every 60 seconds. Their combined resident sizes were about 514 MiB before accounting for shared pages. The relay already had local clone serving enabled, but only ANapp and APDS overlapped between the six configured queue IDs and the nine repositories routed by anproto.com. This is a plausible contributor to load. ANapp itself was already on the queue when the 503s occurred.

The eight redundant units have been retired. The APDS bootstrap reader remains. The shared relay now serves ANapp, AndFS, ANProto, Wave, evbogue.com, ssbc and Bogbook from its prepared Git snapshots. The old ANapp readers had selected different updates. The replacement serves the same verified commit across the sites. See [production routing](RUNTIME_OPERATIONS.md#production-git-replication).

- Keep all four pre-existing relay projects enrolled. For legacy seeds without a default branch, the reader can infer a sole owner-signed branch. AndFS and ANProto previously appeared empty despite having their latest blocks.
- ANBot is an exception. Its existing writer continues serving its legacy repository. The shared relay has the signed updates and all 47 chunks of the current full bundle, but four historical update edges fail Git ancestry checks. Preserve verification. Resolve those historical transitions separately before migrating that route. Avoid repeated materialization of rejected history.
- Verify cold-start behavior and queue fairness under load. The shared relay still rebuilds its prepared snapshots on restart. Measure time to first usable page separately from steady-state latency. The remaining transport, delivery and progress work below stays open.

## Why manual replay helped · 21 December 2026 UTC

The server received the signed update for ANapp `436a860` before its bundle. The manifest was still missing after publication. Later, only four of twenty chunks were present during observation, even though the publisher had all twenty. Replaying the original record over the explicit Git peer WebSocket initiated a direct transfer and confirmed all twenty-one blocks. The first rollout also required manually queuing missing hashes. This incident is separate from the earlier gateway 503.

The ordinary scan shared one recovery loop with 76 outstanding ANBot history jobs. One absent block could consume the scan budget. A manifest was processed in order, so a gap delayed requests for later chunks. Reconnecting also did not reannounce tips published while offline. The original trace cannot distinguish every timeout from a dropped connection.

APDS `b7adf21` gives the selected, authorized bundle plan two workers on the shared AndFS queue. A gap no longer stops later wants. Stalled plans rotate across repositories. The loopback publisher stores tip IDs by repository, ref and author and reannounces the original signed content on its configured gossip connection after reconnect. Both changes use ordinary APDS WebSockets.

- Run `node --test test/git-offline-gossip.mjs` in APDS. The previous receiver stalled with the same backlog. The new test verifies an offline push, publisher restart, a missing second chunk, later chunk arrival, recovery without another publication and a verified clone with the publisher offline.
- Run `sh test/git-gossip.sh` for three-peer recovery. A normal push of APDS `b7adf21` delivered its manifest and three chunks to the public relay without manual replay. Verify ordinary publication by inspecting the signed update, every required block and the exact public ref separately.
- Keep explicit publisher-side confirmation, full fallback auditing and page progress open. Reannouncing a signed tip does not prove remote storage. Never clear delivery state from a feed receipt alone.

## Evidence and limits

Source review of ANapp master bfc0eaf (also checked incoming changes through de7719e) and apds master 7f76e6c. Recheck current tips and local instructions before editing. These are code paths and failure candidates. The initial review did not reproduce a missing block. Check deployed versions and redacted configuration before attributing production failures.

| Location | Observation and consequence |
| --- | --- |
| ANapp/anproto-app/src/Workspace.jsx, verifiedBundleBlock and findGitRecord | Manual download reads /blocks/ then configured origins at /andfs/blocks/. Record lookup can use /records/sync. Incremental export requests /api/git/.../bundle. Trace separately from normal page reads. |
| ANapp/shared/client/runtime/workspace-git.js and Workspace.jsx | readWorkspaceGit recognizes 409 pending. The component retries every three seconds and shows text. The download button's progress describes a different operation. |
| apds/cli/git-read-http.mjs | One pending path depends on lastFailure.pendingRevision matching the selected revision. Test cold reads before that failure is recorded, pinned updates and missing dependencies. |
| apds/relay-server.js and lib/git-gossip.mjs | A three-second timer scans Git and retries queued blocks. Authorized bundlePayloadPlan jobs persist. recoverManifest awaits chunks sequentially, so one miss can defer later wants. complete skips finished updates during discovery. Test loss after completion. |
| apds/lib/andfs-blocks.mjs and cli/peer-git.mjs | APDS_BLOCK_ORIGINS adds HTTP providers. readPeerBlock can try HTTP after a healthy socket fails to supply a hash. A content miss does not prove WebSockets are blocked. |
| apds/cli/peer-git.mjs and lib/git-peer.mjs | pushToPeers already announces records in batches, serves requested blocks and asks for exact confirmation. Establish whether ordinary offline publication ever reaches this exchange after reconnect. |

## Field report · 20 December 2026 UTC

The public commit and file reads for `67fd5c9` returned empty HTTP 503 responses while the signed announcement was already public. Both later returned 200 for the exact commit and the file matched byte for byte. Treat this as a reader availability regression during synchronization. There is no hash-level evidence that a missing block caused this incident.

- At 23:05:56 the Anproto Git reader logged a failed local APDS request (`UND_ERR_SOCKET`) after repeatedly skipping sync ticks because a pull was still running. At 23:06:55 it logged the signed update for this commit (`9ERYSjlkFfOdSuyuu9DpBlCFjCG0OEUYFr59CI3qYyw=`). No request ID ties the failed background call to either page read.
- The deployed app (37af15d, shared/server/handler.js) returns an empty 503 on upstream fetch exceptions, including its 15-second deadline. A local gateway test with a 17-second stub and no Git data dependency reproduced a zero-byte 503 in 15.012 seconds. The deployed reader (apds bdff265, cli/git-read-http.mjs) emits JSON for its own unavailable response. The empty body suggests the gateway exception path. The exact exception was not logged.
- cli/repository.mjs can await selection and bundle materialization before answering. cli/apds-git-store.mjs permits three attempts of up to 15 seconds each for a local read after fetch errors. Even one slow read can exhaust the outer deadline. The failing operation could have been a record or a block.
- The reader also logged EACCES writing sync-status.json before and after recovery. That file was owned by root with mode 0600 while the service runs under another account. The pinned commit check relies on lastFailure.pendingRevision to distinguish 409 pending from 404 missing. A stale status can therefore suppress retries. This separate defect does not explain an empty 503 by itself.

### Reader regression tests and operational checks

1. Test a slow upstream with every block present, an interrupted local APDS connection, an unavailable chunk with healthy sockets, and an unwritable status file independently. Record gateway elapsed time, exception category, reader phase, record or block ID and queue state under a common request ID. Never log private data.
2. Return pending before the gateway deadline for known authorized work. Coalesce background recovery across repeated reads. Retry transient gateway failures with backoff and a “Reconnecting to Git reader…” status. Preserve the pinned revision and last verified count, and never infer missing hashes from HTTP status. Confirm automatic recovery without reload and no HTTP gossip downgrade on a page timeout.
3. Verify status persistence as the service user across restart and atomic replacement. In a separately authorized operations change, correct ownership of the affected state file if needed while retaining restrictive permissions. Test pending detection with absent or stale status and ensure a genuine absent path still terminates. Keep availability and block-completeness failures distinct in reports.

## 1. Reproduce before changing transport

Use isolated temporary stores, disposable test keys, a local publisher P, relay S and empty reader R. Disable public peers and external network access. Use the enrolled loopback writer and local APDS flow in ANapp/docs/RUNTIME_OPERATIONS.md with test equivalents. Do not exercise real publication hooks or send public test posts. Make a multi-chunk full bundle and an incremental successor requiring its base. Save expected commit, update ID, distinct manifest and chunk hashes, and file contents.

Trace one post, image and video alongside the Git update. Start at ANapp/anproto-app/src/peer-connections.js, ANapp/shared/gossip.js, apds/relay-server.js and the active media handlers. Record actual Trystero room, socket, scheduler, store and fallback boundaries for browser and Node. Follow the writer, local APDS, relay and Git reader separately. Distinguish loopback calls in cli/apds-git-store.mjs and internal Request objects from actual cross-host traffic.

Capture time, peer, transport, update, hash, admission, want, reply, verified write, retry reason, confirmation and import. Count network requests by route and transport. Drop the middle chunk while delivering the signed announcement. Open the pinned file. Establish where demand stops, whether subsequent chunks arrive and whether recovery needs another post. Keep a failing automated regression or a trace explaining any unreproduced symptom.

## 2. Share transport and schedule

- Use the existing Trystero peer channels and APDS WebSocket sessions used by posts and media. Route Git wants and verified replies through the shared scheduler. Reuse existing framing, storage and peer preferences. Avoid a separate Git room, polling downloader or competing socket fleet.
- Audit browser downloads, record lookup, CLI readers, Git materialization, relay origins and runtime defaults. Remove cross-host static block, bundle and Git mirror reads from synchronization. Preserve local storage access, structured page APIs and explicit user exports or clones. An export must derive from verified local data and cannot silently fetch missing bytes from a web host.
- Permit HTTP gossip only after the shared connection manager establishes WebSocket unavailability, such as repeated failed upgrades on a restricted network. Use configured gossip peers, identical validation and bounded retries. If existing HTTP gossip cannot carry a required operation, extend shared gossip and test both ends. Never downgrade on a missing hash, busy peer, invalid bytes or isolated request timeout. Probe for recovery and stop HTTP gossip when sockets return. Test with a healthy socket and a deliberately configured HTTP origin trap.
- On authorized announcement, page demand, reconnect and peer availability, wake the queue. Persist requests across restarts. Prioritize visible reads with fair background capacity for media and publication. Deduplicate by hash across jobs, cap concurrency and bytes, rotate providers and back off with jitter. Admit later chunks despite an earlier gap. Retry without a new log revision. Reopen completed jobs on verified local loss. Avoid full-log rescans per page poll.
- Derive all dependencies from verified authorized records, including incremental bases. Validate manifest bounds, each hash and expected length, complete bundle and resulting commit before serving. Keep repository policy, quotas and conflict handling. Reject arbitrary hash amplification and corrupt data. Retry valid missing content from another peer.

## 3. Confirm offline publications

1. Before acknowledging local success, ensure the signed update and all required bytes are durable locally and remote delivery can resume after a crash. Persist outstanding work by destination, repository, ref, signed update and commit. Keep local success independent of connectivity. Reuse the original signed bytes on every retry.
2. On connection or restart, reconcile outstanding updates with each configured publication server. Reuse the exact confirm operation and receiver pull where compatible with shared gossip. Ensure S can request and persist every missing manifest and chunk, including earlier batches and incremental bases. Handle policy rejection, capacity limits and disconnects explicitly. Keep unconfirmed bytes available locally.
3. Require S to verify from its own durable store with remote fetching disabled. Match repository, ref, update, commit and expected bundle, verify the entire dependency plan and reconstruct the exact commit. A record receipt, count or advertised tip alone cannot clear work. Retry lost acknowledgments idempotently. Never rewind a newer ref to confirm an older update.
4. Expose local acceptance, server confirmation, feed receipt and reader readiness separately. Record last failure and next retry per destination. Verify the public ref and announcement independently during an authorized real rollout.

## 4. Make the Git page wait productively

Extend the reader's pending response, shared client parser and Workspace component together. A valid unresolved read must enqueue repair on the peer that will render it. Bind status to the requested repository and revision. Preserve 409 pending versus conflict. Cover overview, tree, file, history, commit, compare and update links. Never substitute an older tip for a pinned revision.

- Show a continuous spinner and accessible status immediately. While discovering manifests show indeterminate progress and “Finding Git blocks…”. Never display a guessed total.
- Count distinct required AndFS blocks across the full selected plan, including manifests and shared bases once. Count only locally verified, present blocks. For example, one manifest and three unique chunks with one missing gives “3 of 4 Git blocks” and a 75% progress bar. Recheck cached data. For comparisons use the union of both sides.
- Keep progress visible across retries. At full count show “Verifying commit…” until import succeeds. Render automatically. Keep waiting indefinitely through offline periods and transient failures, with bounded network activity. Wake on arrival and reconnect. Retain a bounded-rate status refresh for missed events.
- Abort subscriptions and timers on navigation, ignore stale replies and respect reduced motion. Preserve genuine errors for invalid links, definitive absent paths, unauthorized revisions and conflicts. Do not turn a temporary missing dependency into a permanent 404.

## 5. Acceptance gates

| Exercise | Required evidence |
| --- | --- |
| Offline push, restart P, reconnect, interrupt midway, restart S, lose final acknowledgment | One signed update, durable resume, only missing data retransferred after reconciliation, exact confirmation. Disconnect P and open the pinned file on empty R through S. Compare bytes and commit. |
| Hide a middle chunk for several scheduler passes | Later chunks arrive. Progress stalls accurately. Restore the source without another announcement. The page renders without refresh. |
| Delete a previously completed block in the fixture, then serve corrupt bytes from one peer | Demand reopens repair, rejects bad bytes, recovers from another peer and never falsely confirms. |
| Healthy sockets with misses, then blocked upgrades, then restored sockets | Zero legacy origin reads throughout. Zero HTTP gossip while sockets work. Restricted mode completes via HTTP gossip alone and returns to sockets. |
| Incremental chain, duplicate chunks, large transfer, simultaneous image and video requests | Accurate distinct counts, all dependencies accepted within limits, bounded queues and continued media progress. |
| Unknown total, prolonged offline wait, reconnect, route switch, invalid path and competing tips | Browser assertions cover spinner, counts, automatic render, cleanup, correct errors and no stale content. |

Extend apds/test/git-gossip-link.mjs, test/git-gossip-scan.mjs, cli/test/block-queue-failover.mjs and cli/test/publish-peer.sh. Extend ANapp/shared/tests/workspace-git-pending.test.js and anproto-app/scripts/test-workspace-pending-browser.mjs. Inspect fixture isolation before running. Run existing media and full/incremental Git regressions too.

Hand off each numbered implementation stage with changed files, exact test commands, results, redacted traces and remaining gaps. Coordinate compatible server and client changes before removing fallback defaults. Keep deployment and any real publication tests separate from this work order.
