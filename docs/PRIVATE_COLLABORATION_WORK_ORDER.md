# Private conversations and shared drafts work order

**Status, 28 December 2026:** Shared drafts were removed at Ev's request. The last commit with them is `8d13d087`. Everything below about drafts, editors, suggestions, snapshots and publishing describes that removed version. [Private Workspaces](PRIVATE_WORKSPACES.md) describes the current behavior.

## Outcome

Add **New conversation** and **New shared draft** to the existing Workspaces sidebar that the navbar’s **Workspaces** button opens and closes. Put both actions in `WorkspaceSidebar` in `anproto-app/src/App.jsx`, including its mobile drawer. Both create the same kind of private thread. A conversation opens on messages with an **Add draft** action. A shared draft opens on the editor with the conversation alongside it. Start with one draft per thread. On mobile, let people switch between the conversation and editor.

## Membership and permissions

| Role | Capabilities |
| --- | --- |
| Owner | Invite and remove members, grant and revoke editing, create and edit the draft, resolve conflicts, and publish |
| Editor | Read and reply, submit suggestions, create or edit the draft, and accept or reject suggestions |
| Member | Read and reply, and submit suggestions |

Use the same roles for people and agents. Invite by ANProto identity and bind each enrolled MLS client credential to its verified ANProto identity. Require agents to use their own identities. Apply role checks when accepting decrypted events, using the authenticated sender and the role state at that event's accepted position. Keep authorization in shared code so the UI and agent clients enforce the same rules.

An owner can explicitly share the current draft with an invitee. After the invite advances the MLS epoch, send the selected snapshot to the group in the new epoch. Include the draft text and current revision ID. Exclude earlier revisions, messages, unresolved suggestions, and private references. The invitation UI should show exactly what the snapshot shares. Removal advances the epoch before new writes resume. A former member may retain material they already received.

## Cryptography and client enrollment

Use [MLS 1.0 (RFC 9420)](https://www.rfc-editor.org/rfc/rfc9420.html#section-17.1) with cipher suite `0x0001` (`MLS_128_DHKEMX25519_AES128GCM_SHA256_Ed25519`). The MLS library uses X25519 for HPKE key encapsulation, AES-128-GCM for authenticated encryption, HKDF-SHA-256 for key derivation, and Ed25519 for MLS signatures.

Keep the existing ANProto Ed25519 key as the identity and permission anchor. Each browser profile or agent installation generates a separate MLS Ed25519 signing key and fresh X25519 keys through the MLS library. The ANProto identity signs a versioned, domain-separated binding to the client's MLS signing public key. Verify the binding and signed KeyPackage before admission. The MLS library manages encryption keys and epoch secrets independently of the ANProto identity key.

The owner assigns roles to ANProto public keys. Additional clients for an allowlisted identity inherit its role after the owner's client validates their credentials and commits the MLS Add. Show **Waiting to join** while the owner is offline. Share a draft snapshot only when explicitly selected. Removing a client evicts its MLS leaf and revokes its credential. Require explicit owner approval before enrolling a replacement for a revoked client. Removing an identity clears its allowlist entry and evicts all its MLS clients.

## Implementation

1. **Prove the encrypted transport.** Integrate an existing RFC 9420 MLS implementation behind a client adapter. Verify compatibility with the browser and the agent runtime, including durable group state, joining, removal, and reconnect. Keep private storage and sync separate from public Social and Git records. The relay carries opaque ciphertext. Keep plaintext and MLS secrets out of relay storage, logs, public indexes, and public caches. Use the existing relay connection and retry conventions where they fit an opaque transport.
2. **Establish event order and replay rules.** Have the owner's client issue membership commits against the current epoch. Use one ordering endpoint for v1 to assign stable per-thread positions to opaque envelopes and allow one accepted transition per epoch. Persist outbound events for retry and deduplicate by event ID. On reconnect, process accepted positions in order and recover gaps before applying later events. Treat the ordering service as trusted for ordering and available delivery, while clients verify group membership and event authorization. Document that routing and timing metadata remain visible to the relay. Membership changes wait for the owner's client.
3. **Build the private thread.** Mount a private conversation view from `anproto-app/src/Workspace.jsx` alongside the existing repository workspace views. Add shared handlers for membership, role changes, messages, and reply references. Render only locally decrypted material and retain unsent input across reconnects. Add an agent entry point using the same event validation and permission checks.
4. **Add revisioned drafts.** Use whole-text saves with a base revision ID and compare it with the current accepted revision. Apply valid saves in accepted event order. When a save is stale, keep the current revision and the losing edit available for manual resolution. Persist the losing text locally until the editor resolves or discards it. Suggestions carry their own ID, author, and base revision. Accept a suggestion through the same revision check and ask the editor to review stale suggestions against the current text. Start with explicit saves and defer Automerge until automatic concurrent or offline merging is a product requirement.
5. **Publish through Social.** Preview the exact selected draft text and require an explicit **Publish post** action from the owner. Reuse existing Social signing and publishing with the owner's identity. Keep private thread IDs, participants, messages, and revision history out of the public record. Keep the thread private and associate the published post locally. Preserve the pending signed post for delivery retries so a retry cannot create a duplicate.

## Acceptance checks

Use disposable identities and local relay fixtures.

- On desktop and mobile, open Workspaces from the navbar, confirm both creation actions are visible, close it with the same control, and reopen it. Launch each action from there and check that it opens the intended conversation or editor view.
- Either entry point opens the same thread model. A person and an agent can exchange replies, add a draft, and submit suggestions. The owner can grant and revoke editing without changing thread membership.
- An invitee who receives a snapshot sees the current draft and subsequent events. Earlier messages, revisions, and suggestions stay inaccessible. An invite without snapshot sharing admits the member to new activity only.
- Two clients under one allowlisted identity inherit the same role with distinct MLS credentials. A forged binding, revoked credential, or unlisted identity is rejected. Removing one client preserves the other's membership.
- Removed members cannot read or submit new-epoch events. Stale and duplicate events, racing membership commits, and reconnects converge to the same accepted state for active clients. Unauthorized draft edits are rejected even when sent outside the UI.
- Two editors saving from the same base produce one accepted revision and a recoverable conflicting edit. A stale suggestion requires review before acceptance.
- Relay inspection shows ciphertext only for private content. Signed-out routes and public indexes expose only the explicitly published post. Retrying publication produces one public post.
