# Independent DMLS review and release checks

Review the source at the commit supplied with this handoff. Use [draft-02](https://www.ietf.org/archive/id/draft-xue-distributed-mls-02.html) and [RFC 9420](https://www.rfc-editor.org/rfc/rfc9420.html) as the references. The [implementation map](DISTRIBUTED_MLS.md) describes the application’s choices and known limits.

## Independent review

- Compare draft-02 §4.1.2 with the remove-and-add operation in [the MLS wrapper](../anproto-app/src/private-mls.js) and the update selection in [the session client](../anproto-app/src/private-thread-client.js). Assess whether the application can claim the same guarantees for this adaptation.
- Compare [Germ's leaf-copying design](https://github.com/germ-network/mls-sessions/blob/e6a21915e69b4cf52c057541ebf51f52548371f8/docs/03-sending-groups.md#credential-evolution) with the app's remove-and-add flow. What does Germ require receivers to verify when a leaf is copied across sending groups, given RFC 9420's group and leaf-index signature binding? Document how the two approaches differ in credential continuity, Welcome handling, and interoperability. Include the [closed-roster model](https://github.com/germ-network/mls-sessions/blob/e6a21915e69b4cf52c057541ebf51f52548371f8/docs/03a-closed-roster.md) where it affects those conclusions.
- Assess the use of conversation KeyPackages across Send Groups against RFC 9420 §16.8. Review the lifecycle of live and retired packages and the handling of Welcome messages.
- Review how membership authorization, manual removal, automatic retirement, and rejoin interact. Verify that recovery keeps local history and that a new enrollment only grants access from that enrollment onward.
- Record findings with severity, affected code, the relevant specification section, and the checks required before closing each finding. Report any claims that need to be narrowed.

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
