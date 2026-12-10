# P1 work order — Publish Git refs only when replicas can serve them

Start Wednesday, December 9, 2026. First deliverable: one canonical branch update recovered and served by a second node while the writer is offline.

## Failure to address

A local push can succeed and its signed announcement can reach APDS before the public Git replica can serve the linked commit. The runbook verifies announcement delivery and public Git refs independently. The distributed review work order records a related failure where a relay had the signed update but lacked the AndFS manifest. Reproduce the issue for an enrolled repository to identify which stage fails there.

## Bootstrap constraint

Use ordinary Git clone only to obtain the smallest runnable bootstrap that can connect to ANProto peers, verify signed repository updates, and retrieve AndFS blocks. Document the exact seed contents and why each is needed to join. Once the bootstrap is running, reconstruct the rest of ANProto from signed records and Git bundles replicated over ANProto. Keep the complete ANProto source tree and history outside the seed. Ordinary Git clone and fetch from a recovered replica remain available to Git clients.

## Bootstrap a pinned ANProto workspace

Publish a signed release manifest for ANProto, APDS, AndFS, and ANProto App.
Pin the release signing key in the bootstrap configuration. Each entry binds
its checkout directory, repository ID, publisher key, full ref, signed update
ID, and exact commit. The manifest and seed are the bootstrap inputs. Carry
the repository records and Git bundle blocks through ANProto.

Start with the APDS Git WebSocket peer endpoint. Accept multiple peer URLs
and verify the same publication regardless of which peer holds its records
or blocks. Retrieve and verify the AndFS manifest and blocks, rebuild the
Git bundle, verify the pinned update and commit, then create a normal local
checkout from the recovered repository. The same release must remain
recoverable after a repository publishes a newer tip.

Give Muse the seed, trusted release key, signed manifest, and two peer URLs.
With general Git sources disabled after seed installation, recover all
four checkouts and build and start ANProto App from them. Repeat with the
first pub unavailable and the same release served by an independent pub.

## Implementation

1. Trace one native `git push` through the APDS CLI writer, signed update, AndFS storage and transfer, replica ref selection, and app gateway. Record the repository ID, full ref, old and new Git object IDs, signed update ID, and bundle manifest ID. Inspect what the current signed format already binds before changing it.
2. Use the authorized signed update as the publication contract. Verify that it binds the repository, full ref, expected predecessor or old tip, new tip, and bundle reference. Reuse existing fields and verification where they fit the new contract. Serialize updates to the same ref at the writer and enforce the expected old tip at commit time. Keep the first slice to fast-forward updates of an enrolled branch.
3. On each replica, stage and verify the bundle and Git object connectivity before atomically advancing the serving ref. Keep serving the last verified tip when records, prerequisites, or blocks are missing. Resume recovery when dependencies arrive and make retries safe across process restarts. Advance only from the expected old tip. Check competing signed successors in both arrival orders. If the current format cannot establish a canonical successor, document the ambiguity and require explicit resolution before treating competing updates as supported.
4. Drive feed availability from the structured signed update and the Git endpoint behind the link. A locally accepted push can appear as pending. Mark the linked revision available only when that endpoint can resolve the exact commit. Retry announcement delivery using the same signed envelope.

## Acceptance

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
