# Private Workspaces

Open **Workspaces** in the navbar and choose **New conversation** or **New shared draft**. Pick a person by name or public key, or start empty and invite by hand. Both use one MLS group. The owner can add a draft to a conversation, invite people or agents, grant editing, and publish a selected draft through Social.

## Messaging from a profile

Choose **Enable private messages** in Workspaces once. Your device uploads a pool of one-time MLS KeyPackages to this relay's inbox and publishes a signed profile advertisement (`private: {v: 1, accepts: "request", inbox: <origin>}`) — capability only, never raw keys. Every profile shows **Message** and **Draft** buttons (the public mention button is separate, so Message only ever means private). Someone clicking Message claims one of your device KeyPackages, creates the thread, and deposits the Welcome ticket in your inbox; it arrives under **Requests** in Workspaces. Accepting joins with this device; declining sends nothing back. Nobody copies keys. Tickets are signed but readable by the relay, so it can learn who invited whom, as well as timing and sizes. It cannot read thread content. Private threads stay undiscoverable: there is no directory of conversations to join, only invitations and requests.

### Delivery

- Each device keeps 20 packages in the pool, valid for 90 days, and tops them up whenever the app checks its inbox (on load, every minute while visible, and on reconnect). The relay hands out each package once and refuses to take a claimed one back.
- An invitation goes to the device that checked in most recently. Other devices of the same identity do not see it. A pending invitation expires from the relay after 30 days.
- The relay accepts one deposit per claimed package. Clients verify the owner's signature before showing a request, and show the name from the owner's signed profile together with their key.
- A thread opens even if its invitation has not been delivered. It says so and keeps retrying.
- Messages to someone who has not enabled private messages wait in the sender's browser and follow the invitation once they do. A draft saved meanwhile is shared with them when they join.
- The app fetches new activity for every thread when it checks its inbox, and shows unread counts in Workspaces.
- Archiving hides a thread on this device only and tells nobody. It returns when someone else writes, or when you write in it.
- Members can join from a different site than the owner's: the thread stays on the relay where it was created.

### Messages

- Private messages use the public post card, marked **Private**, with reply and react controls. Repost, quote and share are left out.
- Times come from the sender's clock and are for display only. The relay position decides the order. Messages sent before times were added show none.
- Reactions are encrypted group events (`type: "reaction"` with `target`, `emoji` and `active`), so the relay sees another envelope and nothing else. They do not count as unread.
- Images and YouTube links stay as text or links. Opening a private message never contacts another site.
- **Message** and **Draft** on a profile reopen the latest two-person thread of that kind, however it began.

### Groups and membership

- **Members**, at the top of every thread, shows everyone who can read it: names, owner, draft editors, device counts, and invitations not accepted yet. Everyone in the thread sees it. Only the owner's device can add, remove, rename or change editing.
- Adding someone to a one-to-one conversation starts a new group. The original conversation does not change, and nothing from it is shared. Either person can do this. The app refuses to grow a one-to-one conversation, including with a pasted code.
- Adding someone to a group keeps the group. They can read from the MLS epoch that adds them, even if they accept later. They hold no keys for earlier messages, so those stay unreadable even if the relay hands over the envelopes. In a shared draft, the owner chooses whether to share the current draft.
- Removing someone starts another epoch. They keep what they already received and cannot read anything newer. Someone added back does not get what was sent while they were away.
- Everyone sees membership changes between the messages. Group names and join notices are encrypted (`title` and `joined` events). The invitation ticket lists member keys and roles, readable by the relay. It never contains the group name.
- Members can leave a group or shared draft from **Members**. This sends an encrypted `leave` event, ends access for all their devices, and deletes the thread's MLS state from each device when it next syncs. Messages already received stay readable. The owner's device then removes their clients and starts a new epoch the next time it syncs. Until then the group's keys still include the person who left, so the protection rests on their app having deleted its copy.
- Owners cannot leave, because only their device can change membership. They can archive the thread. One-to-one conversations have no Leave control either; archive them.

## Joining and editing

The paste flow remains as a fallback: choose **Join with an invitation** and send your public ANProto identity and join request to the owner. Each browser profile or agent installation has its own MLS credential. The owner opens **Members**, then **Invite with a code**, enters the identity and join request, selects the role, and returns the invitation privately. Enter that invitation and the expected owner's identity on the device that made the request. Additional clients use the same procedure and inherit the identity's role. Membership changes require the owner device. Until someone has joined, the owner can show their invitation again in the same place.

An invitation normally starts at the membership change. The owner can explicitly include the displayed snapshot. Its text and revision are sent in the new epoch. Removing a client or identity changes the epoch. Old recipients can retain what they already saw. A replacement for a revoked client requires explicit approval.

Editors save whole revisions. A conflicting save remains available for review. Suggestions use the same base-revision check. The owner previews and publishes the selected text. Social delivery retries reuse its pending signed record. Private workspaces are specific to this installation and identity. Resetting local app data erases the local MLS state.

## Relay and agent

The standalone Node server stores ordered MLS envelopes under `DATA_DIR/private-workspaces` using Node's built-in SQLite module. One endpoint assigns positions and serializes epoch changes. Clients trust its ordering and availability, verify MLS and ANProto credentials, and apply role checks locally. The relay sees routing identifiers, positions, sizes, timing and epoch transitions. A membership invitation contains a private routing capability. Transfer it privately. The ts-mls 2.0.1 README reports that the library has not undergone a formal security audit.

Run the following from the checkout with a JSON command on standard input. Both storage locations must be owner-only. Use the agent's established identity. Standard output for a read contains decrypted thread contents, so handle it as private.

```sh
node anproto-app/scripts/private-workspace-agent.mjs "$RELAY_ORIGIN" "$PRIVATE_STATE_DIR" "$AGENT_IDENTITY_JSON"
```

- `{"action":"request"}` returns the public identity and client offer.
- `{"action":"join","owner":"…","ticket":"…"}` accepts an invitation and returns the thread ID.
- `{"action":"read","thread":"…"}` processes accepted positions and returns the local view.
- `{"action":"send","thread":"…","event":{"type":"message","text":"Hello"}}` sends a message. Include `reply` for a reply, or use a `suggest` or `save` event with `text` and `base`.
- Owner commands include `create` with `kind`, `invite` with `thread`, `recipient`, `offer` and `role`, and `remove` with `thread`, `recipient` and an optional `clientKey`. An optional invite `snapshot` must match the selected current draft exactly.

## Verification

To try it by hand, build the app and run `node anproto-app/scripts/private-sandbox.mjs`. It serves a disposable copy at `http://localhost:8820` with public relays blocked and a sample person who answers.

Run `npm --prefix anproto-app test` for disposable-identity checks covering membership changes, snapshots, interrupted writes, and conflicting saves. Build with `npm --prefix anproto-app run build`, then run `node anproto-app/scripts/test-private-workspaces-browser.mjs` from the checkout. Run `node anproto-app/scripts/test-private-delivery-browser.mjs` as well: it covers two sites, two devices for one identity, and an interrupted delivery against disposable servers. The browser fixture uses a local ordering service and disposable Social backend. It exercises the navbar panel at desktop and mobile widths, a separate agent process, and an interrupted public post delivery.
