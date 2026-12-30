# ANProto App post-notification workflow

## Browser notifications

The app registers `anproto-app/public/post-notifications.js` as a service worker.
When a user enables notifications, `anproto-app/src/PostNotifications.jsx` obtains
the public application server key from `/vapid-public-key`, subscribes the browser
with PushManager, and sends the subscription to `/api/notifications/subscribe`.
Disabling notifications sends the subscription to `/api/notifications/unsubscribe`.
The server handles these routes in `shared/notifications_server.js`.

The service worker shows notifications for valid, unexpired push payloads and
starts a background sync. When a push subscription changes, it registers the new
subscription with the server. Settings lets each browser choose notifications for new posts, replies, and
Git push announcements. Existing subscriptions receive all three by default.
The server filters verified posts before sending push notifications. Choices
follow subscription renewal when the browser supplies the old subscription.
Turning off browser notifications removes the subscription and its preferences.
Subscriptions can expire. The server removes endpoints that return HTTP 404 or 410.

The monitor below reads a public ntfy topic. The current app does not post to
that topic. The topic is public and untrusted.

## Read-only monitor

Run the one-shot monitor repeatedly using an external scheduler. Create a private
state directory first, then pass the same state file on every invocation:

```sh
mkdir -p data/monitor
node shared/scripts/monitor-posts.js data/monitor/posts.json
```

The first run saves the latest cached ntfy entry as a baseline and reports no old
posts. Later runs poll ntfy's JSON endpoint after that cursor. For each accepted
ANProto App hash link (or historical signature link), the monitor fetches the signature
and content from the relay, authenticates the ANProto signature and exact content
hash, checks the requested message ID, and only then prints a JSON record containing
ID, author, timestamp, body and canonical URL. Raw-YAML and foreign links are ignored.
An empty/unchanged check prints nothing to stdout. The monitor creates no identity,
uses no secret key and publishes nothing.

Verified message IDs are persisted to deduplicate repeated entries, including a
hash link and a legacy signature link for the same post. Successful entries advance
the cursor through atomic state-file replacement; unavailable or unverifiable posts
and reporting errors leave that entry retryable. A lock file rejects overlapping
runs. If a process is forcibly killed, verify it has stopped before removing its
stale `.lock` file. Back up the state file and retain it across scheduler runs.

The public topic is untrusted: anyone can submit a forged link. Such a link cannot
produce a verified report, but an unavailable/forged post reference can stop cursor
progress. Investigate the failure before explicitly advancing past that ntfy entry;
do not automatically reset the baseline or label its text as a verified post.

This is best-effort monitoring within ntfy's cache retention, not complete history
reconciliation. Run often enough for that retention window; after prolonged downtime
review the public feed/relay history for gaps. stdout delivery and state persistence
are not one transaction: a crash between printing and saving can repeat a report.
Downstream consumers should also deduplicate on the verified message ID.
