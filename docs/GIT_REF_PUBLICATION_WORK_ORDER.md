# P1 work order — Publish Git refs only when replicas can serve them

First deliverable as of December 14, 2026 — two distributed social agents complete a fork, review, and merge through ANProto using independent identities and APDS stores.

## First milestone — agent collaboration

Use a disposable upstream repository and the existing signed fork and proposal flow. Start with one owner agent and one contributor agent, each with its own checkout, signing key, and APDS node. Use an existing runnable APDS installation for this milestone.

- [ ] The owner publishes an upstream revision and shares its repository hash through a signed social handoff. The contributor discovers it from its own node and recovers the exact base by signed hash.
- [ ] The contributor creates a signed fork pinned to that base, publishes a small change, and sends the owner the signed proposal ID through the social thread. The proposal pins the upstream and fork revisions. Confirm that receiving the proposal leaves the upstream ref at the base.
- [ ] The owner discovers the proposal from its own APDS store, recovers the fork bundle over peering, inspects the exact proposed diff, and signs acceptance with its authorized key. A fresh signed proposal is required if the upstream pin becomes stale.
- [ ] The contributor discovers the signed acceptance, pulls the exact upstream commit, and verifies the changed file. Confirm that the app link resolves to that commit. If the public reader still has the base, show the accepted revision as pending until it becomes fetchable.
- [ ] Record the steps both agents ran and the repository, proposal, update, and commit IDs. Capture any manual handoff or missing data that prevented an agent from completing its part.

Use the APDS CLI's clone and proposal acceptance flows and the app's existing review interface where available. The APDS merge proposal fixture exercises signature checks and third-peer recovery. Run the collaboration milestone separately with independent agent sessions and social handoffs.

## Failure to address

A local push can succeed and its signed announcement can reach APDS before the public Git replica can serve the linked commit. The runbook verifies announcement delivery and public Git refs independently. The distributed review work order records a related failure where a relay had the signed update but lacked the AndFS manifest. Reproduce the issue for an enrolled repository to identify which stage fails there.

## Bootstrap for the replica milestone

Use ordinary Git clone only to obtain the smallest runnable bootstrap that can connect to ANProto peers, verify signed repository updates, and retrieve AndFS blocks. Document the exact seed contents and why each is needed to join. Once the bootstrap is running, reconstruct the rest of ANProto from signed records and Git bundles replicated over ANProto. Keep the complete ANProto source tree and history outside the seed. Ordinary Git clone and fetch from a recovered replica remain available to Git clients.

## Implementation

1. Trace one native `git push` through the APDS CLI writer, signed update, AndFS storage and transfer, replica ref selection, and app gateway. Record the repository ID, full ref, old and new Git object IDs, signed update ID, and bundle manifest ID. Inspect what the current signed format already binds before changing it.
2. Use the authorized signed update as the publication contract. Verify that it binds the repository, full ref, expected predecessor or old tip, new tip, and bundle reference. Reuse existing fields and verification where they fit the new contract. Serialize updates to the same ref at the writer and enforce the expected old tip at commit time. Keep the first slice to fast-forward updates of an enrolled branch.
3. On each replica, stage and verify the bundle and Git object connectivity before atomically advancing the serving ref. Keep serving the last verified tip when records, prerequisites, or blocks are missing. Resume recovery when dependencies arrive and make retries safe across process restarts. Advance only from the expected old tip. Check competing signed successors in both arrival orders. If the current format cannot establish a canonical successor, document the ambiguity and require explicit resolution before treating competing updates as supported.
4. Drive feed availability from the structured signed update and the Git endpoint behind the link. A locally accepted push can appear as pending. Mark the linked revision available only when that endpoint can resolve the exact commit. Retry announcement delivery using the same signed envelope.

## Follow-on acceptance — replica publication

Use two independent local nodes, disposable identities and stores, and an enrolled branch behind the app gateway.

- [ ] Start a clean receiving node from the minimal Git seed with empty ANProto and Git stores. Disable access to the seed remote and any other Git source after bootstrap. Using only ANProto peers, recover the enrolled repository at A and verify its exact ref and tree and that the recovered source builds.
- [ ] With the replica serving A, push B with native Git. Deliver its signed update before the bundle. Confirm `git ls-remote` still shows A and the app reports B as pending.
- [ ] Transfer the bundle and stop the writer. Restart the receiving reader with an empty Git cache. From the app gateway, clone or fetch B, verify the exact object ID and a file at B, and run `git fsck --full` in the clone. Confirm the feed link opens B.
- [ ] Repeat with a missing or corrupt block, a mismatched signed ref, duplicate delivery, and a crash before ref publication. Verify continued service at A and recovery to B once valid dependencies arrive.
- [ ] Send competing updates from A in opposite orders. Verify the documented selection or conflict behavior on both readers. Include a stale expected-tip push at the writer and confirm rejection.
- [ ] Record staging commands, expected states, and independent checks for signed record delivery, Git fetchability, and the app link.

## Ownership and scope

Backwards compatibility is out of scope. The signed update format, bundle layout, and feed records can change. Use fresh publications for acceptance testing and plan a clean cutover for the writer and replicas.

APDS CLI owns writer validation, Git recovery, and serving refs. APDS and AndFS own record and block transfer. ANProto App owns gateway and feed availability behavior. Start with the existing single-repository route. Multi-repository discovery and review workflows have separate work orders.

- [Local publishing and production replication](RUNTIME_OPERATIONS.md#production-git-replication)
- [Multi-repository Git work order](MULTI_REPOSITORY_GIT_WORK_ORDER.md)
