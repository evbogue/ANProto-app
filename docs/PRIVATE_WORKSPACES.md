# Private Workspaces

Open **Workspaces** in the navbar and choose **New message**. Pick a person by name or public key, start a group, or start empty and invite by hand. Conversations use [Distributed MLS](DISTRIBUTED_MLS.md): each device writes in an MLS group of its own and reads everyone else's. People and agents take part the same way.

## Messaging from a profile

Private messages are on by default. Once someone has an identity, each of their devices uploads a pool of one-time MLS KeyPackages to this relay's inbox. On an https site, their next post or profile update also carries a signed advertisement (`private: {v: 1, accepts: "request", inbox: <origin>}`), which other sites use to find that inbox. It names the capability, never raw keys, and turning messages on by default never creates a post of its own. A copy served over plain HTTP does not advertise itself. An existing advertisement is left alone, even if it names another site. Switching the setting off and on points it at the current site.

**Settings → Let people message you** turns new conversations off or on. The relay stores the choice for the whole identity, deletes the unused packages, and refuses claims, so another device cannot reopen it. The app also publishes `accepts: "none"` at once, or with the next post if an earlier one is still pending. Existing conversations and requests already received keep working. A profile that says `none` has no **Message** button.

 Every profile shows a **Message** button (the public mention button is separate, so Message only ever means private). Someone clicking Message claims one of your device KeyPackages, creates the thread, and deposits the Welcome ticket in your inbox; it arrives under **Requests** in Workspaces. Accepting joins with this device; declining sends nothing back. Nobody copies keys. Tickets are signed but readable by the relay, so it can learn who invited whom, as well as timing and sizes. It cannot read thread content. Private threads stay undiscoverable: there is no directory of conversations to join, only invitations and requests.

### Delivery

- Each device keeps 20 packages in the pool, valid for 90 days, and tops them up whenever the app checks its inbox (on load, every minute while visible, and on reconnect). The relay hands out each package once and refuses to take a claimed one back.
- An invitation goes to the device that checked in most recently. Other devices of the same identity do not see the request, but they get the conversation once it is accepted. A pending invitation expires from the relay after 30 days.
- The relay accepts one deposit per claimed package. Clients verify the owner's signature before showing a request, and show the name from the owner's signed profile together with their key.
- A thread opens even if its invitation has not been delivered. It says so and keeps retrying.
- Messages to someone who has not opened an updated app yet, or who turned new conversations off, wait on all the sender's devices and follow the invitation once they can be reached. Whichever device gets through first delivers them, and each arrives once.
- The app fetches new activity for every thread when it checks its inbox, and shows unread counts in Workspaces.
- Workspaces mixes conversations and drafts in recent order. An incoming message moves its conversation up without changing the selected item. When you’re reading earlier messages, use the new-message button to jump to the latest.
- **Archive** hides a workspace on this device. **Undo** is available immediately, and **Archived** lists items you can restore later. A conversation returns to Recent when someone else writes or when you write in it.
- Composer drafts are saved immediately and sync between enrolled browsers using the same identity on the same site. The device-only DMLS room also carries attachments. Drafts stay **Only you** while unsent. A message waiting to send has already entered the delivery queue.
- Use the paperclip in a private conversation or its full-screen preview to attach photos, audio, or video, up to 64 MiB total per message (32 MiB per photo). The browser encrypts each file before uploading it to AndFS. The encrypted message carries the file reference, key, and filename. Recipients download and decrypt the file in their browser. Older inline attachments are still downloadable. The storage host sees the sender's upload authorization, upload timing, and ciphertext size. Attachments are available once the recipient can be invited. Shared draft workspaces accept text.
- Members can join from a different site than the owner's: the thread stays on the relay where it was created.

### Your own devices

Devices signed in with the same ANProto identity on the same site share conversations by themselves. Nothing is accepted or copied.

- Each device learns of the others from the relay's signed `poll`, and claims one of their packages with a signed `claim-own`. Only the identity itself can do either. Devices not seen for 30 days are skipped.
- Any device already in a conversation adds its siblings. The device that started it does not have to be around.
- A device joins without asking only when the invitation is signed by its own identity. Everything else stays a request.
- A new device can write at once. It reads each person from when their app next checks in. Earlier messages are shared with it only after the owner authorizes the device: it shows up under **Workspaces → Requests** on an existing device, and choosing **That's my device** sends the private history through an encrypted room limited to the sending device and the approved device. The sender retries until the approved device has saved the history to the conversation and returned a receipt. Choosing **Not mine** shares nothing. The decision syncs between the owner's devices, so it is made once per device. Receipts cover individual batches. A message recovered later can still reach an approved device.
- **Workspaces → Devices** lists your own devices — this device, ones waiting for authorization, authorized and turned-away ones — with how many private conversations each is in, when it was last seen, and whether the other device confirmed receipt of history from this device or this device saved incoming history. Pending devices can be authorized there too. A device already added to conversations shows up even if the relay no longer lists it, for example when its KeyPackage pool is empty.
- In **Workspaces → Devices**, choose **Suspend** on another authorized device to pause private sync. **Resume** allows it back and shares missed history. Suspending a device keeps messages already saved there. Changes take effect as senders sync.
- **Not mine** stops sharing. Choose **Remove** to hide the declined device without clearing the denial. To correct a mistake, choose **That’s my device** on the declined entry, or use **Request review** on the denied device. Its signed request brings it back for review without restoring access. Compare the 12-character device IDs on both screens before choosing **Approve again** on another active device.
- These controls apply to private delivery for this installation and identity. They do not erase another browser, revoke the ANProto identity key or sign out other sessions.
- A device removed on purpose from an individual conversation is not added again by itself. When a person is removed and later invited again, their devices follow.
- Turning new conversations off does not stop this. The relay keeps refusing claims from other people.
- Devices using different sites do not find each other yet. Each checks only the inbox of the site it is on.
- Anyone holding the identity key can add a device this way. **Members** shows the number of devices for each person.

### Activity across your devices

Signed-in devices on the same site automatically share read and archive
status for public Activity. Activity uses its own DMLS room, whose membership
is limited to devices of the same identity. The relay stores the room ID and
device IDs for enrollment and encrypted operations for delivery. It does not
receive the notification IDs or read and archive values in plaintext.

Changes made offline apply immediately and sync after reconnecting. Read and
archive are independent per notification. Undo sends a restore operation. A new
device gets current status when an enrolled device checks in and adds it.
Existing local read and archive flags seed the room without overriding actions
already made in it. Devices using different sites have separate Activity state.

### Messages

- Private messages use the public post card, marked **Private**, with reply and react controls. Repost, quote and share are left out.
- Times come from the sender's clock and are for display only. Each message's time is pushed past anything its sender had already seen, so replies always follow what they answer and every device shows the same order.
- Messages written offline show **Waiting to send** and follow when the relay answers.
- Reactions are encrypted group events (`type: "reaction"` with `target`, `emoji` and `active`), so the relay sees another envelope and nothing else. They do not count as unread.
- Images and YouTube links stay as text or links. Opening a private message never contacts another site.
- **Message** on a profile reopens the latest two-person conversation, however it began.

### Groups and membership

- **Members**, at the top of every thread, shows everyone who can read it: names, owner, device counts, and invitations not accepted yet. Everyone in the thread sees it. The owner can add, remove or rename from any of their devices, and everyone can remove their own devices.
- Adding someone to a one-to-one conversation starts a new group. The original conversation does not change, and nothing from it is shared. Either person can do this. The app refuses to grow a one-to-one conversation, including with a pasted code.
- Adding someone to a group keeps the group. The inviting device shares its saved history from the first message, including replies, revisions, reactions and attachment references. Messages marked as shared by the owner come from that device’s copy. Start a new group for a fresh history.
- Removing someone changes the keys of every member who hears of it. They keep what they already received and cannot read anything newer. Adding them back shares the saved history again, including messages sent while they were away.
- Everyone sees membership changes between the messages. Group names and join notices are encrypted (`title` and `joined` events). The invitation ticket lists member keys and roles, readable by the relay. It never contains the group name.
- Members can leave a group from **Members**. This tells everyone, ends access for all their devices, and deletes the thread's keys from each device when it next syncs. Messages already received stay readable. Every other app stops encrypting to them once it hears.
- Owners cannot leave, because only their identity can admit or remove people. They can archive the thread. One-to-one conversations have no Leave control either; archive them.

## Joining and editing


Old recipients can retain what they already saw. A replacement for a revoked client requires explicit approval.

Private workspaces are specific to this installation and identity. Resetting local app data erases the local MLS state.

## Relay and agent

The standalone Node server stores an append-only log of MLS envelopes per sending device and conversation, plus temporary history transfers in separate logs under `DATA_DIR/private-workspaces` using Node's built-in SQLite module. Only a log's owner can write to it, and no order between logs is needed. Clients trust the relay for availability, detect gaps in a log, verify MLS and ANProto credentials, and apply role checks locally. The relay sees routing identifiers, how many devices write, positions, sizes, timing and key changes. A membership invitation contains a private routing capability. Transfer it privately. The ts-mls 2.0.1 README reports that the library has not undergone a formal security audit.

Run the following from the checkout with a JSON command on standard input. Both storage locations must be owner-only. Use the agent's established identity. Standard output for a read contains decrypted thread contents, so handle it as private.

```sh
node anproto-app/scripts/private-workspace-agent.mjs "$RELAY_ORIGIN" "$PRIVATE_STATE_DIR" "$AGENT_IDENTITY_JSON"
```

- `{"action":"request"}` returns the public identity and client offer.
- `{"action":"join","owner":"…","ticket":"…"}` accepts an invitation and returns the thread ID.
- `{"action":"read","thread":"…"}` fetches what is new and returns the local view.
- `{"action":"send","thread":"…","event":{"type":"message","text":"Hello"}}` sends a message. Include `reply` for a reply.
- Owner commands include `create`, `invite` with `thread`, `recipient` and `offer`, and `remove` with `thread`, `recipient` and an optional `clientKey`.

## Verification

To try it by hand, build the app and run `node anproto-app/scripts/private-sandbox.mjs`. It serves a disposable copy at `http://localhost:8820` with public relays blocked and a sample person who answers.

Run `npm --prefix anproto-app test` for disposable-identity checks covering membership changes, interrupted writes and simultaneous messages. Build with `npm --prefix anproto-app run build`, then run `node anproto-app/scripts/test-private-workspaces-browser.mjs` from the checkout. Run `node anproto-app/scripts/test-private-delivery-browser.mjs` as well: it covers two sites, two devices for one identity, and an interrupted delivery against disposable servers. The browser fixture uses a local ordering service. It exercises the navbar panel at desktop and mobile widths, and a separate agent process.


## Join by QR code

The group owner can open **Members → Invite with a code** to display the QR immediately. Scanning opens a request page. The owner approves or declines in the same QR dialog on the device that created the link. Approval shares the full saved history of the group. The link expires after seven days and the owner can revoke it at any time.

## Rejoin from a saved conversation

If an enrolled device can’t help you reconnect, open **Members → Request to rejoin** in the saved conversation when the device loses access. Generate a code and send it privately to the conversation owner. The owner opens **Members → Approve device recovery**, pastes the request, and chooses **Review rejoin request**. ANProto shows the saved device name and short device identifier. Confirm who sent it, then choose **Approve rejoin request**. Paste the approval back into the same conversation on the device that generated the request.

Rejoining keeps the messages already saved on the device. A fresh owner invitation to another person also supplies the saved conversation from their time away. Any unsent text from the prior session stays available under **Recover unsent messages** so you can choose what to resend. The code exchange requires a conversation owner with access to the conversation.


Name your current device under **Members → Name this device**. Set the name once for the current device. It follows the device into existing and new private conversations as they sync, where it is visible to members. You can rename the device or clear its name. Rejoin reviews and removal confirmations show a short device identifier alongside the name so you can distinguish devices with similar names.

## Draft and publish to the public feed

Choose **New draft** in Workspaces to open the same composer used for a new public post. A row appears after you write or attach a file. Opening that row resumes the same draft. Publishing or discarding moves the draft to **Archived** across your enrolled browsers.

Choose **Add writers** on a text draft to share its current text in a separate DMLS workspace. Use **Add writers** in an open shared draft to invite more people to that same draft. The app first saves the opening message with available approved devices, then invites contributors. Each new writer receives the original shared draft, revisions and discussion. Earlier private composer versions stay private. A shared draft closes for everyone when the owner closes it or publishes the draft message. **Prepare to publish** in the message menu starts the existing revision and approval flow.

Pick the version to publish in the preview. Once a draft has late writers, publication review uses the current version so every writer can see what they are approving. A message with no writers can be published from that preview. Writer access alone never adds someone to the byline. Only writers with text-changing edits in the selected version can be credited. With writers, choose the eligible public credits and request sign-off. Each current writer must approve the same review. Changes to the draft, the writer list, or the credits require a new review. Publish from the device that requested sign-off.

Publishing creates a separate public post signed by the original author. The public post carries the selected text, byline credits, and the approved current writer list. Those writers can edit the public post. The conversation, private revisions and approvals stay in the conversation. Later private edits leave the public copy as it was.
