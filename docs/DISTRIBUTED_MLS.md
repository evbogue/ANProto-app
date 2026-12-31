# Distributed MLS in private conversations

Private conversations use Distributed MLS: every device owns one MLS group, its Send Group, and is the only one to write or commit there. A conversation is the set of Send Groups of everyone's devices.

## Source

M. Xue, J. W. Lukefahr and B. Hale, *Distributed MLS*, [draft-xue-distributed-mls-02](https://www.ietf.org/archive/id/draft-xue-distributed-mls-02.html) (October 2025). Section numbers refer to it. Ev chose it as the source document, starting from [-00](https://www.ietf.org/archive/id/draft-xue-distributed-mls-00.html). It is an individual Internet-Draft that expired on 23 April 2026, not a standard. **Our choices** below fill what it leaves open. They have had no outside review.

## Related design from Germ Network

Germ's [Sending groups](https://github.com/germ-network/mls-sessions/blob/e6a21915e69b4cf52c057541ebf51f52548371f8/docs/03-sending-groups.md) shares the one-writer MLS group model and uses PSK injection across groups. It also binds each sending group to a bundle and an owner seat. The [closed-roster extension](https://github.com/germ-network/mls-sessions/blob/e6a21915e69b4cf52c057541ebf51f52548371f8/docs/03a-closed-roster.md) fixes the seats at creation and allows the roster to shrink. ANProto App's membership model allows new people and devices to join an existing conversation.

The [independent review handoff](DMLS_REVIEW_HANDOFF.md) asks how Germ's leaf copying compares with our KeyPackage replacement and Welcome flow. Wire-format adoption is deferred.

## How the draft maps to the app

| Draft | App |
| --- | --- |
| DMember | A device, with its own MLS credential bound to the ANProto identity |
| DGroup | Every enrolled device of every member (`enrolled` in `private-events.js`) |
| Send Group identifier (§4.2.1) | SHA-256 of a random secret held by its owner. It is also the name of the owner's log on the relay |
| Initial key package (§4.2.1) | One KeyPackage per device and conversation, used by every other sender |
| Update (§4.1.1.1) | A commit renewing the sender's keys, then an encrypted `update` event with a fresh KeyPackage. Sent before a message when the last was over a day or 100 messages ago, and at least every 30 days while the app is used |
| Commit (§4.1.1.2) | Before a message, the sender imports each new update as an external PSK, with the draft's label and `epoch ‖ group ID` identifier |

## Our choices

**Replacing leaves.** §4.1.2 copies a member's new leaf into other Send Groups. RFC 9420 signs an updated or committed leaf over its group ID and leaf index (§7.2), so the copy would not verify. Instead the update publishes a KeyPackage, and the importing commit removes the old leaf and adds the new one along with the PSK. The replaced device enters through the Welcome in the same row. The replacement uses standard MLS operations, but the resulting leaf differs from the exact leaf required by draft-02. A sender imports an update only when the current usable KeyPackage was announced with that update.

**Which updates may be imported.** Everyone reading a commit must know its PSKs. A sender imports an update only if every member of its Send Group was present for it and was added before it. Otherwise it waits for the next one.

**Membership.** People and devices are registers where the latest write wins, and removal wins a tie. Only the owner's identity, from any of its devices, admits and removes people. Everyone adds and removes their own devices, and can take themselves out. Receivers check this against the credential at leaf 0. A device counts only if it was added after its person was last removed.

**Time.** Each event carries a hybrid clock: the sender's clock, pushed past anything they have seen. Messages sort by it, then by ID, so every device shows the same order. Events more than a day in the future are ignored.

**Rows that arrive early.** Each log is read in its own order. A row that needs another log's update, or whose sender nobody has vouched for yet, waits without holding up the others.

**Waiting messages.** While someone cannot be reached, only the sender's own devices are in the conversation. Messages wait there as encrypted `queue` events. They are sent as ordinary messages after the person is added, so the drafts, and any that were cancelled, are never readable by them. Each has a fixed key. Its ID is derived from the author and that key, so two devices sending the same one produce one message.

**Room history.** When inviting another person, the owner queues a separate two-device Send Group after the membership snapshot. The signed ticket binds its log ID. The receiver checks the owner credential, enrollment, conversation ID and destination device before merging the saved transcript by message ID. These copies carry the owner’s attribution of past messages, without a new signature from each original author. No past epoch keys, pending drafts, membership changes or publication approvals are imported. Both endpoints need the updated client. The transfer costs one extra log per invitation with history.

Same-identity devices use the approved device-history room. Receipts identify batches by content so a later sync can supply earlier messages. A device needs a peer with a saved copy to recover missing history.

**Returning members.** The draft leaves this out (§5). Someone added back starts a new Send Group with a new KeyPackage.

## Limits

- Removal takes effect per sender. Someone who has not heard of a removal still encrypts to the removed device. Every open app applies a removal at its next check, without waiting for a message.
- Healing after a compromise needs the compromised device to send an update, and others to write after it.
- A previous KeyPackage is kept for 30 days in case someone used it meanwhile.
- After 120 days without a conversation key update, a recently active device can retire another device of the same identity. The returning device gets a fresh invitation when both devices check in and keeps the history it already saved. This policy does not retire other people’s devices or automatically reverse a manual removal.
- A device away for over 90 days cannot be added to new Send Groups until it returns and announces a new KeyPackage.
- Setup traffic grows with the square of the number of devices. A message is one envelope whatever the size. In a local test, 16 devices uploaded about 1.3 MB of setup in total.

## Code

`private-mls.js` wraps ts-mls. `private-thread-client.js` is the session. `private-events.js` holds membership and message rules. `shared/server/private-order.js` stores the logs. `private-thread.test.js` covers offline writing, shuffled logs, concurrent membership changes, a stolen old state and a member with a modified client.
