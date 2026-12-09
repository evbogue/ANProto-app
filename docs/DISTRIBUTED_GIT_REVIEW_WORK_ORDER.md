# Work order — Publish and review Git changes on ANProto

Opened 8 December 2026. Start with a review between two nodes using disposable identities and stores. A reviewer should be able to discover a proposal, fetch its exact commit, inspect the diff, and share a working Anproto link while the canonical branch stays at its original commit.

## What failed

The APDS writer-permissions review was published from `codex/owner-git-writers` at `443e2aa26b5e9ee572f494618c048c8216919603`. The local APDS-backed clone recovered the exact commit and passed `git fsck`. Public APDS advertised the review repository `Dtl7SqSdXBYwsPhaXD2JeJVz-dgphpi0DHTdn0_1mhM` and returned its signed update. The same public relay returned 404 for the update's AndFS bundle manifest, and Anproto's Git gateway returned 404 for the repository. The local canonical APDS writer still served `b01328c` on `master`.

The configured APDS peer successfully carried the signed records in that test. The relay's Git bundle scanner follows configured repository IDs, and the Git gateway serves repositories through configured readers. Check these two points independently when reproducing the failure. A signed update, a retrievable bundle, a cloneable Git ref, and a delivered feed announcement each have their own verification step.

## Proposed first slice

Use a dedicated review repository for each proposal. The contributor signs its creation and update with their own key. Start with the existing Git and AndFS formats, the APDS CLI's repository discovery, and a read-only replica. Keep the repository ID stable across revisions of the same review. Each review link pins a specific commit so comments still refer to the revision that was reviewed.

1. **Publish intent and snapshot.** Require the source branch and verify its tip before publishing. Record the canonical repository ID, target ref, base commit, review repository ID, and proposed commit. Start with this metadata in the review handoff. Add a structured signed review record only after the two-node flow proves what readers need to associate the proposal with the target. Treat an association made by a contributor as a proposal. Advancing the canonical ref remains a separate authorized action.
2. **Replicate the bundle on a review reader.** In staging, enroll the exact review repository on a receiving node with a configured peer that serves both its signed records and AndFS blocks. Try the existing repository-aware APDS WebSocket sync first. Compare it with APDS gossip for a configured watched repository. Verify the manifest and all chunks, reconstruct the bundle, and check the signed ref, exact commit, and Git object integrity before making it available. Retry by repository and update ID when a peer is offline or a block is absent.
3. **Make the commit available through the Git gateway.** Start with a single staging route for the review reader. Follow the [multi-repository Git work order](MULTI_REPOSITORY_GIT_WORK_ORDER.md) for the common implementation. Prefer an isolated reader selected by full repository ID with a shared verified block store. After the staging proof, add on-demand recovery from configured peers for admitted repositories. Keep limits on concurrent recoveries, bundle size, cache use, and retry rate. A missing review must leave existing repositories readable.
4. **Verify before announcing.** Record the signed update ID and distinguish discovery, missing blocks, verified Git serving, and announcement delivery. Publish one signed review announcement after the exact commit and a file at that revision are readable through Anproto. If delivery fails, retry the original signed record byte for byte. Keep a stable link to the original revision when another push updates the review.

## Other approaches

- **Repository allowlist as a bridge.** A staged operator can configure a watched review ID and its Git reader to prove the existing transport works end to end. This is also useful for long-lived project review repositories. On-demand recovery removes the need for a service and routing change for every individual review.
- **Review refs in the canonical repository.** This gives a familiar Git branch workflow and one clone URL. It also requires multi-ref selection, ref-scoped permissions, and a rule for exposing review refs without changing the default branch. Evaluate it after the separate-repository flow works, alongside the APDS CLI's multi-writer work. Keep review availability independent of canonical write access.

## Acceptance

- With two independent nodes and different keys, publish a fresh review from a non-default branch. Verify that the canonical branch tip is identical before and after publishing, downloading, and opening the review.
- Reproduce an advertisement and signed update arriving before the bundle. Anproto should show that the review is waiting for blocks. After the blocks arrive, clone through the public-style gateway and verify the exact commit, a file at that commit, and the comparison against the recorded base.
- Publish a second review revision. Verify both exact commit links and that the first revision's comparison still resolves. Stop the publishing node after replication and confirm that the receiver can still serve both revisions.
- Simulate an offline peer, a missing or corrupt block, a mismatched signed ref, and two requests for the same review. Verify retry, rejection of invalid content, deduplicated recovery, and continued service for the canonical repository.
- Confirm that the reviewer can follow the review from the signed announcement without GitHub or a manually copied bundle. Prove that a failed announcement can be retried without creating another signed record.
- Document staging commands, expected states, and release and rollback checks. A production trial with the APDS review needs the applicable release authorization. Verify the exact public commit and work-order file before sharing a public link.

## Ownership

APDS CLI owns Git snapshots, verification, and peer sync. APDS and AndFS own durable records, blocks, and verified transfer. ANProto App owns repository routing, exact commit and comparison pages, and review availability states. The first deliverable is one review that a second node can clone and open, with evidence for every stage.
