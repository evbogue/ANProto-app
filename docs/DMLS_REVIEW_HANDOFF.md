# Independent DMLS review and release checks

Review the source at the commit supplied with this handoff. Use [draft-02](https://www.ietf.org/archive/id/draft-xue-distributed-mls-02.html) and [RFC 9420](https://www.rfc-editor.org/rfc/rfc9420.html) as the references. The [implementation map](DISTRIBUTED_MLS.md) describes the application’s choices and known limits.

## Independent review

- Compare draft-02 §4.1.2 with the remove-and-add operation in [the MLS wrapper](../anproto-app/src/private-mls.js) and the update selection in [the session client](../anproto-app/src/private-thread-client.js). Assess whether the application can claim the same guarantees for this adaptation.
- Review how membership authorization, manual removal, automatic retirement, and rejoin interact. Verify that recovery keeps local history and that a new enrollment only grants access from that enrollment onward.
- Record findings with severity, affected code, the relevant specification section, and the checks required before closing each finding. Report any claims that need to be narrowed.

### Germ's copied leaves and the app's KeyPackage flow

| Step | Germ's sending groups | ANProto App |
| --- | --- | --- |
| Authenticate the replacement | `LeafReplacement` identifies a roster seat and broadcast epoch. Each receiver takes the leaf from its own view of the broadcaster's group and checks its signature using that group's ID and leaf index 0. It checks that the broadcast is newer than the one that supplied the existing leaf and that the replacement meets the destination group's compatibility and key uniqueness rules. | The device advertises a fresh KeyPackage in its own Send Group. The app checks that the package's signing key matches the authenticated sender, then installs the package through MLS Remove and Add proposals. |
| Link the replacement to a PSK | The destination group must have imported a PSK from that seat at the indicated epoch or later. | The replacement package must come from the same update as the imported PSK. The sender checks that every destination member was present for that update. |
| Handle the Welcome | `LeafReplacement` updates a leaf in place. At group creation, `LeafAdd` sends a Welcome encrypted to the copied leaf's KEM key. | The replaced device rejoins using the Welcome in the same log row. It matches the Welcome to a locally held KeyPackage and checks the group ID and existing owner key. |

See [Germ's update proposals](https://github.com/germ-network/mls-sessions/blob/e6a21915e69b4cf52c057541ebf51f52548371f8/docs/03b-incorporating-updates.md), the [closed-roster rules](https://github.com/germ-network/mls-sessions/blob/e6a21915e69b4cf52c057541ebf51f52548371f8/docs/03a-closed-roster.md), and [RFC 9420 §7.2](https://www.rfc-editor.org/rfc/rfc9420.html#section-7.2). Assess credential continuity and interoperability before drawing conclusions about equivalent guarantees.

**Open review question.** What key-retirement guarantees does the app provide when multiple Send Groups reuse a conversation KeyPackage and the device keeps retired private package keys for up to 30 days to process delayed Welcomes? Compare the lifecycle with [RFC 9420 §16.8](https://www.rfc-editor.org/rfc/rfc9420.html#section-16.8). Trace when active and retired keys become ineligible for new use, when they are removed from persisted state, and how those boundaries affect delayed Welcome acceptance.

## Physical-device test

Use disposable accounts and an isolated relay. Record browser and OS versions, device models, tested commit, and the observed result for each step.

| Flow | Expected result |
| --- | --- |
| Find a person on a phone, send, accept on a desktop, then reply | Both sides reach the same private conversation. The phone keyboard leaves the composer and Send button usable. |
| Reverse the sender and recipient | The desktop Enter key sends. Touch Enter adds a newline and tapping Send submits. |
| Toggle airplane mode while writing and while sending | The draft or pending message remains available. Reconnect and confirm one copy arrives. |
| Simulate a missing or rejecting relay on the isolated test setup | The original text is still available in the conversation. Recover it and paste it into a new private message. |
| Add a second device, then remove it | Device labels and confirmation identify the affected device. Saved history stays readable. New messages stop after senders sync. |
| Exercise retirement with a controlled test clock | A retired device rejoins with its saved history when a sibling checks in. Messages sent while retired stay unavailable. |

The browser checks to date used Chromium at desktop and touch-emulated mobile widths. Physical mobile coverage and the independent reviewer’s findings are pending.
