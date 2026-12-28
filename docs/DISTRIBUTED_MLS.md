# Distributed MLS for private conversations

**Status, 28 December 2026:** proposal. Nothing here is implemented. [Private Workspaces](PRIVATE_WORKSPACES.md) describes what runs now.

## Source

M. Xue, J. W. Lukefahr and B. Hale, *Distributed MLS*. Ev chose it as the source document, starting from [draft-xue-distributed-mls-00](https://www.ietf.org/archive/id/draft-xue-distributed-mls-00.html) (March 2025). The latest revision found is [-02](https://www.ietf.org/archive/id/draft-xue-distributed-mls-02.html) (October 2025), and section numbers below refer to it. It is an individual Internet-Draft, a work in progress that expired on 23 April 2026, not a standard.

## What it changes

| | Now | Distributed MLS |
| --- | --- | --- |
| MLS groups | One per conversation | One Send Group per member (§3) |
| Who sends in a group | Every member | Its owner only (§4.1) |
| Who can change keys | The one device that started the conversation | Each member, in its own Send Group (§4.1.1) |
| Order | One relay position for everything, with races rejected | Each owner orders its own group, so commits cannot collide (§3.1) |
| A member that is away | If it is the owner's device, nobody can be added or removed | Others continue. Long absences are handled by dropping that member (§5) |

The third row is what multi-device needs most. Today a new phone waits for the device that started each conversation.

## Mapping to the app

- A DMember is a device, not a person. Each device has its own MLS credential bound to the ANProto identity, as now.
- The DGroup is every enrolled device of everyone in the conversation.
- Any device can introduce a sibling. It sends the signed approval used today, and every other device checks it and adds the newcomer to its own Send Group. The newcomer creates its Send Group and adds everyone.
- A device sends in its own Send Group and reads all the others. The relay stores one ordered log per Send Group.
- Before sending, a device imports updates it has seen as PSKs from the other Send Groups (§4.1.1.2).

## Left open by the draft

- **Membership authority.** The application defines the DGroup (§4.2.1). Without a single committer, two members can disagree about who was removed. Proposed rule: only the conversation owner's identity, from any of its devices, admits or removes people, and each person admits or removes their own devices.
- **Removal takes effect per sender.** Each Send Group must drop the member before its next message. A sender that has not seen the removal still encrypts to them.
- **Returning members.** Reintroducing a dropped member is out of scope (§5). The draft suggests a new DGroup.
- **Leaf replacement.** A commit copies another member's new leaf into the sender's group (§4.1.2). RFC 9420 signs updated and committed leaves over their group ID and leaf index (§7.2), so a leaf from one group does not validate in another. This needs an answer from the authors, or a fresh KeyPackage per update.
- **Display order.** There is no shared sequence. Replies and reactions need explicit references, and the app must pick a stable order.
- **Cost.** A conversation of *n* devices needs *n* groups, and each new device consumes a KeyPackage for each of them.

## Suggested order of work

1. Prove in Node that ts-mls can export a secret from one group and import it as an external PSK in another, and settle leaf replacement.
2. Replace the thread client with a session of Send Groups, tested with devices offline, reordered delivery and concurrent changes.
3. Give the relay one log per Send Group, with the owner's writer credential.
4. Move the app over and delete the old format. Ev has approved dropping backward compatibility for a rewrite, so existing private conversations would not carry over.
