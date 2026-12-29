# Application runtime operations

This runbook covers [ANProto App](#anproto-app-runtime) and its shared
server runtime.

## Shared runtime

Run `npm --prefix shared ci` from the repository root. The shared server
can run independently for local fixtures and API checks. From
`shared/`, run `APDS_ORIGIN=http://127.0.0.1:9000 npm start` with a disposable
relay and a dedicated `DATA_DIR`. The main web application starts from
the repository root with `node serve-app-node.js`.

Run `npm run check`, `npm test`, `npm run test:media`, and `npm run test:server`
from `shared/`. Run `npm run test:browser` for browser recovery checks. For Deno parity, run `npm run check:deno` and
`TEST_DENO_PARITY=1 npm run test:server`. The Docker image in `shared/` uses
`/vapid-public-key` for health and retains VAPID state in its data volume.

Use a separate relay and test identity for workflows that write signed
records. See the [second-node recovery guide](SECOND_NODE_RECOVERY.md) for
test fixtures covering historical media. The read-only monitor runs with
`node scripts/monitor-posts.js data/monitor.json` from `shared/`.

The original standalone Wiredove shell and its deployment instructions are
available in Git history. The production app and rollback procedure are
documented in [ANProto App production deployment](#anproto-app-production-deployment).

## Enable public share pages

Set `PUBLIC_SHARE_ORIGIN` to the public HTTPS origin that owns
the links. Loopback HTTP works for local review. Share pages read the local
APDS inventory. Configure the local APDS to receive the public records that
the site should serve. This includes ANBot posts when the site and ANBot
share a local APDS instance.

Carry `DATA_DIR/public-share/aliases.json` forward with the data directory.
The server uses a single writer for its alias file. Back up the
alias file during releases so old links retain their destinations. The full
43-character URL-safe ID is canonical. Share reserves an eight-character
alias and extends the new prefix by one character at a time on collision.

Public pages work with JavaScript disabled. They use a locally available
signed AndFS image for the preview when eligible and use the same Lucide
bird as the prototype otherwise. The App button opens the shared post or profile
and starts local sync. Each post timestamp also opens its post in the app.
Readers can create an identity from the app.

ANProto App can use the same public share server by starting Vite
with `ANPROTO_PREVIEW_SHARE_BACKEND` set to that server's origin. Set
`PUBLIC_SHARE_APP_ORIGIN` on the share server to the prototype's
origin to send App and timestamp links to its hash routes. Configure the
prototype to read the same archive as the share server. Loopback HTTP is
supported for local review.

## Legacy APDS profile photos

Posts carry the author's profile photo in signed frontmatter, and older
photos are APDS blobs referenced by a 44-character base64 hash. The media
service serves those at `GET /blobs/<hash>` (percent-encode the hash). On
a cache miss it fetches the data URL from the APDS relay, verifies
SHA-256 of the bytes equals the hash, decodes the image, and caches the
raw bytes under `DATA_DIR/legacy-blobs/` (8 MiB per photo, 256 MiB total).
Only images are stored or served; anything else stays unavailable and the
page keeps its initials fallback. Set `LEGACY_BLOB_UPSTREAM` to the relay
origin (default `https://pub.wiredove.net`); set it empty to serve local
cache only. Share pages resolve a 44-character photo at `/media/` first,
then at this route.

## Media uploads and storage

Audio and video can be as large as AndFS allows, 4 GiB per file. Photos are
limited to 32 MiB because readers decode them in memory. The composer uploads
in 256 KiB chunks:

1. `POST /api/media/chunks` carries the AndFS manifest and a signed
   `andfs-chunks-v1` authorization. The reply lists the missing chunks.
2. `PUT /api/media/<manifest>/<chunk>` stores one chunk. The server accepts
   only bytes that match a hash in a manifest opened by step 1.
3. Repeating step 1 commits the file once nothing is missing.

An interrupted upload resumes with the chunks the server lacks. Received
chunks are logged in `DATA_DIR/media-uploads/` and count toward the quota
until the file is complete. `POST /api/media` still accepts whole files up
to 32 MiB from older clients.

| Setting | Default | Purpose |
| --- | --- | --- |
| `MEDIA_MAX_BYTES` | 4 GiB | Largest single file |
| `MEDIA_QUOTA_BYTES` | 64 GiB | Total stored media |
| `MEDIA_MIN_FREE_BYTES` | 2 GiB | Uploads stop before free disk space falls below this |

The disk check covers the volume holding the app's data directory. Set
`MEDIA_QUOTA_BYTES` to fit if APDS stores its blocks on another volume. The
APDS relay has its own `APDS_MEDIA_QUOTA_BYTES` for media copied from peers.

Readers download a small signed `poster` image until they press play. Playback
then starts from the server's `/media/<id>` while the same AndFS blocks sync to
the reader's device, where each one is checked against its hash. Later plays use
that verified copy, which also works offline and can be served to peers. Synced
media has its own browser database, limited to 4 GiB or half of the browser's
free allowance; the least recently played files are removed first. Data saver
mode skips the sync. If no site server has the file, the app syncs it from
relays and peers before playing. Run
`APDS_TEST_CHECKOUT=../apds node anproto-app/scripts/test-video-browser.mjs`
after building to check upload, resume, playback and the public page. Use
installed Chrome through `PLAYWRIGHT_CHROMIUM_EXECUTABLE` to test an MP4 or MOV
file passed as an argument.

Link previews on other services show a video's signed poster. When a post has no
usable poster, the server takes a frame with `ffmpeg` and keeps it in
`DATA_DIR/video-stills`. Install `ffmpeg` on the host or set `FFMPEG_PATH`, then
restart the app. The app shows the same still. Without `ffmpeg`, previews show the
author's photo and the app reads a frame from the video.

Browser tests take `chromium` from `anproto-app/scripts/isolated-browser.mjs`, which
makes public relays unreachable so test posts stay on this machine.

## ANProto App runtime

From the repository root, install the backend and frontend dependencies, build
the app, and start its standalone server:

```sh
npm --prefix shared ci --omit=dev
npm --prefix anproto-app ci
npm --prefix anproto-app run build
APDS_ORIGIN=http://127.0.0.1:9000 DATA_DIR=/absolute/path/to/app-data HOST=127.0.0.1 PORT=8793 node serve-app-node.js
```

Use a dedicated writable `DATA_DIR`. The application archive, media, and
notification keys use that directory. Set `SITE_TITLE` on each application service
to customize the browser tab title. Set `APDS_RELAY_URL` to the site's public
WebSocket relay URL. `VAPID_CONFIG_PATH` can point at an existing notification key
file when upgrading a deployment. On wiredove.net, set
`APDS_BROWSER_DATABASE=wiredovedbversion1` to retain same-origin browser
identities and APDS storage from the legacy site. Set
`PUBLIC_SHARE_ORIGIN` and `PUBLIC_SHARE_APP_ORIGIN` to the
site's HTTPS origin. The previous `WIREDOVE_PUBLIC_SHARE_*` names are accepted for existing installations. Set `APDS_ORIGIN` to the loopback origin of Node APDS.
Web Push is fed from relay gossip as well as app-server saves by default
(every 5s), so posts submitted directly to the relay (for example by
assistants) notify subscribers. Set `NOTIFICATIONS_RELAY_POLL_MS=0` to
disable, or another interval to tune it. `NOTIFICATIONS_RELAY_URL` defaults
to `https://pub.wiredove.net`. Notification sender lookup checks local APDS
and a signature-verified public author feed. Set
`NOTIFICATIONS_PROFILE_FALLBACK_URL` to override its default,
`https://apds.anproto.com`, or set it empty to disable the remote lookup.
All three application services require `APDS_ORIGIN`. Node APDS serves the durable
public record inventory and exact record lookup. Application and share reads
use that inventory, and new AndFS uploads store blocks and media metadata in
APDS. Existing AndFS media remains readable from the previous app directory
on an APDS miss. Retain the old state directories for historical recovery.
The browser can also replicate from configured peers.
An optional `WORKSPACE_GIT_UPSTREAM` supplies read-only Workspace Git views.

### Site feed sync

At startup, the app connects to enabled relays and requests their heads as
soon as the browser's APDS storage is ready. Browser history replay continues
in parallel. The author-first timeline checks enabled relays for the configured
author and shows newer verified records as they arrive.

The App and APDS use the same `GET /records/sync` endpoint for
complete-record inventory pages and exact signed-record batches, and
`GET /gossip/heads/v2` for optional author-head discovery. A numeric
application archive and separate Git records/blocks endpoints are no longer
served by the App. All Git records, media-bearing posts, profiles and messages
use the same signed envelope. Workspace can request `/records/sync?repo=<id>`
and fetch bundles via `/andfs/blocks/<hash>`, just like any AndFS data.

Normal feed sync uses the complete inventory by default. Set
`ANPROTO_RECORD_SYNC=heads` only for a deliberately author-focused view;
it follows verified author history and reply links. Both modes continue
using WebSocket and WebRTC gossip for live delivery and missing-hash lookup.
Git card metadata is derived from the verified record stream rather than
a separate poll in the normal feed. Author-bootstrap and heads-only views remain limited to discovered author
chains and live records; they do not launch a separate Git inventory scan.

Roll out the corresponding APDS and App commits as a pair; verify both
current masters and test the shared record and block routes before switching
the App. Native ANBot Git push/reader operations and the all-author head
lookup still serve independent callers. The App's notification and record
reads use the canonical inventory and do not fall back to numeric polling.

The head-based implementation landed in `49a0e23`. To reproduce its local
acceptance, build the app and run
`node anproto-app/scripts/test-record-sync-browser.mjs ../apds` with Chromium and
a sibling APDS checkout with dependencies installed. The harness blocks
inventory discovery for the head-based case and checks a missing predecessor
across a relay switch, an unfollowed parent and thread root, a signed parent edit,
and offline reload. See [Production APDS relay](#production-apds-relay) for the shared store and its public routes.

### ANProto App production deployment

All three domains use the verified release selected by
`/opt/anproto-app-current`. Each systemd service has that symlink as its
`WorkingDirectory` and keeps its own runtime settings and state.

| Domain | Unit | Loopback port | State |
| --- | --- | --- | --- |
| anproto.com | `anproto-app-anproto.service` | 8795 | `/var/lib/shadcn-wiredove` |
| wiredove.net | `anproto-app-wiredove.service` | 8796 | `/root/wiredove/data` |
| evbogue.com | `anproto-app-evbogue.service` | 8797 | `/var/lib/anproto-app-evbogue` |

Run `git push` through the local publishing remote. Verify the signed
announcement and that the public ANProto App Git replica serves the exact
published `master` commit. Then run from that checkout:

```sh
ssh root@evbogue.com bash -s -- "$(git rev-parse HEAD)" < scripts/deploy-production.sh
```

The command builds once in a fresh directory from the public Git replica
and reuses a release directory on repeat runs. It switches the shared
pointer, restarts services whose runtime changed, and checks the public title, JavaScript,
feed, Git commit and Web Push key. The evbogue.com check also covers its
signed-out homepage and the `/app` entry point. A failed rollout restores the previous
pointer and restarts any services already switched. The command prints
the backup path containing the previous release and unit settings.

After every check passes, the command deletes superseded release directories.
It keeps the current release, the two latest tested rollbacks, any release a
process is running from, and any release named in `/etc/systemd/system`. Services
can keep running from an older release after a compatible rollout. A release
counts as tested when a later rollout recorded it as the previous release.
Directories with local changes stay in place and are reported. If retention
fails, the new release stays live and the command prints a warning.

Run the local checks before publishing deployment changes:

```sh
bash scripts/test-release.sh
node --test shared/tests/{release-frontend,server,public-share}.test.js
npm --prefix anproto-app run build
APDS_TEST_CHECKOUT=../apds node anproto-app/scripts/test-about-browser.mjs
```

The About browser check blocks external requests, generates and reloads a new
identity, and restores existing identities from both IndexedDB layouts and the
legacy Cache API, including a configured database name. Browser APDS is bundled
from the pinned upstream revision; see [source provenance](../anproto-app/src/vendor/apds/README.md).

The production build stays on the server. It runs syntax, artifact and live
checks, without repeating the local test suites. The root-only cache at
`/var/cache/anproto-app-dependencies` retains one checksummed npm install
archive per package. Each build extracts a separate copy. Changing the
manifest, lockfile, project npm configuration, install flags or platform
invalidates that entry. Missing or corrupt archives trigger a clean install.
To force fresh installs, move the cache aside between deployments.

The first rollout restarts all services. Later releases with the same
`.runtime-id` can switch HTML and frontend assets without restarting Node.
That ID covers the platform and the Git tree except `anproto-app/`, `docs/`
and `scripts/`. Changes under `shared/` always count as runtime changes.
Restart affected units separately after systemd configuration changes.

#### Release retention

The production server is small. Keep **the active release plus one verified
rollback** rather than accumulating a release directory for every commit.
Release retention is part of completing each successful deployment:

1. Before staging, check free blocks and inodes on the release filesystem;
   leave enough space for the build, its dependency cache and rollback.
2. After the rollout has verified every site, resolve
   `/opt/anproto-app-current` and read the previous-release pointer from the
   backup directory printed by this rollout. On a repeat deployment of the
   same commit, retain the most recent distinct verified rollback instead.
   Verify both directories contain
   the expected Git commit, built assets and runtime dependencies. On a
   failed rollout, retain the restore target and do not prune.
3. Under the same exclusive `/run/lock/anproto-app-release.lock` used by the
   deployment script, recheck the current/rollback paths. Inspect running
   processes' working directories, executable/mapped files and open file
   descriptors, effective systemd paths and mount points. A frontend-only
   deployment may leave Node running from an earlier compatible release.
   Never remove that directory while it is in use. If it is older than
   the retained rollback, safely restart the affected service from the
   active release and verify it before pruning; defer cleanup if that
   cannot be done safely.
4. Remove only confirmed obsolete, commit-named release directories under
   `/opt/anproto-app-releases` with matching Git HEAD, no unique source or
   runtime data, and no live references. Do not follow symlinks or remove
   mounted directories. Leave application state, uploads, APDS/SSB data,
   keys, release metadata backups and dependency caches untouched.
5. Confirm the active and rollback directories remain intact, check free
   space, and recheck all three app services and public sites and both
   APDS relay endpoints. Record the number of releases removed and space
   recovered. Report any additional release that must remain because it
   is referenced, rather than silently deleting it.

The deployment script currently switches and verifies the release; the
operator or deploying agent must perform this retention check and cleanup.

The proxy redirects shadcn.anproto.com to anproto.com, retaining path and query.
ANProto App uses its existing VAPID configuration and media storage.

### Production APDS and SSB traffic routing

`http-redirect.service` listens on TCP port 80 and returns a 308 redirect
to HTTPS with the same host, path, and query. `reverse-proxy.service`
terminates TLS on TCP port 443 and routes by hostname using
`/root/reverse-proxy/domains.json`. Ev and the host operator own the independent proxy migration targeted before October 2027. Preserve TLS renewals, redirects and binary WebSocket forwarding, and test rollback before switching.

| Public route | Service | Backend |
| --- | --- | --- |
| HTTPS and WSS on `apds.wiredove.net`, `apds.anproto.com`, and `pub.wiredove.net` | `apds-wiredove.service` | `127.0.0.1:9001` |
| HTTPS on `ssb.evbogue.com` for the web interface and Git-over-HTTP | `ssbc.service` | `127.0.0.1:8989` |

`ssbc.service` also listens directly on the server's public TCP port
8008 for native SSB peering and binds UDP port 8008.

### Production APDS relay

`apds-wiredove.service` runs the shared Node relay on `127.0.0.1:9001`.
All three public APDS hostnames share its record and media store.
The production apps use `http://127.0.0.1:9001` for storage and
notification polling. The local publishing relay connects to production
through `wss://apds.wiredove.net/`.

On the production host, verify the service and loopback HTTP listener:

```sh
systemctl show apds-wiredove.service -p ActiveState -p MainPID -p WorkingDirectory
curl -fsS --max-time 10 http://127.0.0.1:9001/records/sync -o /dev/null
```

For delivery checks, query `/records/sync?id=<URL-encoded-record-id>` at
the loopback listener and public hostname, then compare the signed envelope.
Verify the public Git ref separately as described under
[production Git replication](#production-git-replication).

### Ask readers to delete posts

Signed posts cannot be recalled. A relay operator can delete the relay's own
copies and ask readers to delete theirs. List full record IDs and a reason in
a JSON file and set `APDS_DELETE_REQUESTS` to its path on the relay unit, then
restart the relay and the apps. The apps rebuild their public pages from the
relay at startup. The APDS README describes the file format. Its
`delete-requests.json` lists the video test posts published by accident on
December 27, 2026. Export the records first, because the relay deletes them
permanently.

`GET /delete-requests` on the relay publishes the list. The app checks its
connected relays at startup and every ten minutes. It asks only readers who
hold a listed post, shows the posts, and leaves out the reader's own. Delete
removes them from every record store in that browser and refuses new copies.
Keep records the choice and does not ask again. "Delete local data" clears
both choices. Shared video and image data is not removed.

List the same IDs on every relay you operate, including the local publishing
relay. Other operators and readers who decline keep their copies.

### Troubleshoot relay-fed Web Push in production

If posts sent from the app trigger pushes but fresh posts sent directly
to APDS do not, check the app service's relay poller first. App-server
saves trigger notifications separately. For relay posts, polling defaults
to every five seconds when `NOTIFICATIONS_RELAY_POLL_MS` is unset. An
explicit value of zero disables it. Verify polling with the service
journal and a fresh relay-only post.

1. Start with the domain installed on the phone. Confirm the app unit
   and the shared APDS HTTP port before changing anything.

   | Installed site | App unit | Notification relay |
   | --- | --- | --- |
   | anproto.com | `anproto-app-anproto.service` | `http://127.0.0.1:9001` |
   | wiredove.net | `anproto-app-wiredove.service` | `http://127.0.0.1:9001` |
   | evbogue.com | `anproto-app-evbogue.service` | `http://127.0.0.1:9001` |

2. Read the running process's poll interval without dumping the rest of
   its environment. Check that the selected relay supports polling:

   ~~~sh
   unit=anproto-app-anproto.service    # choose the installed site's unit
   relay=http://127.0.0.1:9001        # shared APDS HTTP origin
   systemctl show "$unit" -p EnvironmentFiles -p DropInPaths
   pid=$(systemctl show "$unit" -p MainPID --value)
   if [ "$pid" -gt 0 ]; then
     sudo awk -v RS='\0' '/^NOTIFICATIONS_RELAY_(POLL_MS|URL)=/{print}' "/proc/$pid/environ"
   fi
   curl -fsS --max-time 10 "$relay/records/sync?recent=1" |
     jq -e '(.ids | type == "array") and (.cursor | type == "string")'
   ~~~

   If polling is already enabled, verify the effective relay URL
   (defaults to `https://pub.wiredove.net`) and
   inspect the service journal before making changes. Do not share the
   full service environment or subscription records.

3. Record the current values. If polling is off or points at the wrong
   relay, set both of these on the selected **app** service only. If an
   existing environment file sets either variable, edit the effective
   file using plain `NAME=value` lines; it overrides `Environment=`
   assignments. Otherwise, add a named drop-in such as
   `/etc/systemd/system/<unit>.d/relay-notifications.conf`:

   ~~~ini
   [Service]
   Environment="NOTIFICATIONS_RELAY_POLL_MS=5000"
   Environment="NOTIFICATIONS_RELAY_URL=http://127.0.0.1:9001"
   ~~~

   Substitute the matching relay from the table. Reload systemd if the
   unit or drop-in changed, restart just the selected app unit, and
   verify the effective poll interval. Keep the existing VAPID keys,
   subscriptions, and relay cursor.

4. With the phone subscribed to that domain and the PWA backgrounded,
   publish one fresh signed text post **directly to the selected APDS
   relay**, not through the app. Verify that the relay serves it and
   the phone receives one notification. Then confirm an app-published
   post still alerts. Use fresh posts: notifications expire five
   minutes after the signed timestamp. If delivery fails, check whether
   `notification-relay-state.json` in the app's data directory updates,
   and review `journalctl -u "$unit" --since '10 minutes ago'` for
   `Relay notification poll failed`, `Push failed`, or
   `Removing expired subscription`. A recorded notification ID does
   not prove successful delivery; temporary push failures are not retried.

5. To roll back, restore the previous values or remove only the drop-in
   added for this change, reload systemd if needed, and restart that app
   unit. Do not delete data or rotate keys. Repeat on the other domain
   only after the first passes.

### Production Git replication

The shared Node relay, `apds-wiredove.service` on `127.0.0.1:9001`,
replicates signed Git updates and AndFS blocks through its queue. With
`APDS_SERVE_GIT_CLONES=1` it prepares verified bare repositories in a
single serialized loop.

All three production apps set `ANPROTO_GIT_UPSTREAM=http://127.0.0.1:9001`
for the APDS bootstrap repository `ED1ltVKDC7TuRI-AW32V24gOIWuQ8_gVEa_KHHe3Jsg`.
They forward clone, fetch, structured page reads, and raw downloads for
enrolled projects to the same relay. All three apps use the ANapp repository ID
`KVK0yrjwSZEeGtWjBKXw-nqnbv0jP95DzDr2u24l9Uo`.

To enroll a repository, merge its full ID into `APDS_GIT_REPOS` and map it
to `http://127.0.0.1:9001` in the app's `ANPROTO_GIT_REPOSITORIES`.
After relay startup allow for local indexing and verification. Check
`/api/git/<id>/overview` on loopback, compare the exact signed update and
commit to the publication, then check `git ls-remote`, a fresh clone,
and a pinned raw file through each app. Use
`/git/<id>/raw/<path>?rev=<commit>` for the pinned file. If a default
branch is empty, check the signed update ref and the relay's indexing
status.

Check the relay logs with `journalctl -u apds-wiredove.service`.

## Local Anproto Git publishing

Use the local signed Git writer on port 8793 and APDS on port 9000.
Start APDS before the writer so ANBot can recover the selected Git bundle.
Start the ANProto App Git writer from the APDS checkout:

```sh
ANBOT_APDS_ORIGIN=http://127.0.0.1:9000 node cli/apds.mjs serve \
  --data "$HOME/.anbot-wiredove-apds" --host 127.0.0.1 --port 8793 --enable-push \
  --trystero-room wiredove-KVK0yrjwSZEeGtWjBKXw-nqnbv0jP95DzDr2u24l9Uo
```

Start APDS from its checkout:

```sh
APDS_DATA_DIR="$HOME/.local/state/apds-wiredove" APDS_PORT=9000 node serve-node.mjs
```

To browse the feed and repository, build the app and start it from its checkout:

```sh
APDS_ORIGIN=http://127.0.0.1:9000 DATA_DIR="$HOME/.anbot-wiredove-preview" HOST=127.0.0.1 PORT=8794 \
  WORKSPACE_GIT_UPSTREAM=http://127.0.0.1:8793 \
  ANPROTO_GIT_UPSTREAM=http://127.0.0.1:8793 \
  ANPROTO_GIT_REPO=KVK0yrjwSZEeGtWjBKXw-nqnbv0jP95DzDr2u24l9Uo \
  node serve-app-node.js
```

Run `git push` from the enrolled `master` checkout. The publisher verifies
the signed Git ref, submits the announcement directly to APDS, and verifies
it in the APDS poll. Open the app on port 8794 to see the announcement and
its workspace commit link. The app can be stopped during a push. APDS stores the signed
repository records and AndFS bundle blocks. ANBot keeps the local selection,
signing identity, and rebuildable Git cache.
The app exposes read-only Git clone and fetch at
`/git/KVK0yrjwSZEeGtWjBKXw-nqnbv0jP95DzDr2u24l9Uo.git`.

On Ev's Mac, launch agents `net.wiredove.apds-git` and
`net.wiredove.anbot-git` keep the local services running. Maintain
`APDS_PEER=wss://apds.wiredove.net/` in the local APDS launch agent. Both
public APDS hostnames reach the same production store, so configure one peer.
After a reload, inspect the loaded environment and PID with
`launchctl print "gui/$(id -u)/net.wiredove.apds-git"` and check the PID's
established connection with `lsof -nP -a -p <pid> -iTCP -sTCP:ESTABLISHED`.

Query the public APDS `/records/sync?id=<URL-encoded-record-id>` endpoint
and compare the signature and content with the local record. An established
connection alone does not verify delivery of an earlier post. If a post is
missing after checking the peer, recover the exact signed envelope from local
APDS and verify public readback after replay. Verify the public Git branch tip
independently with `git ls-remote`. A delivered post can still link to a commit
that the Git replica has not fetched. See
[production Git replication](#production-git-replication) for the shared queue
and public Git routes. The Git cache can be rebuilt from APDS and the selected
revision. The source checkout is only needed for new local Git pushes.
