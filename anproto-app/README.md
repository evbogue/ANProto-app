# ANProto App

One React and shadcn/ui application for Social and Workspace. The app runs on anproto.com and has a demo instance on wiredove.net. The eventual personal-site rollout is evbogue.com. The [shared runtime](../shared/README.md) lives in `shared/`, where this app also gets its shared protocol, media, transport, and server modules.

## Run locally

Start the local API backend from the repository root:

```sh
npm --prefix shared ci
HOST=127.0.0.1 npm --prefix shared start
```

Start ANProto App from a second terminal in the repository root:

```sh
npm --prefix anproto-app ci
npm --prefix anproto-app run dev -- --strictPort --port 5173
```

Open http://localhost:5173/. The app proxies API requests to `http://127.0.0.1:8000`. Set `ANPROTO_PREVIEW_BACKEND` when starting Vite to use another ANProto App origin.

- **About** in the header (or `/about` on the standalone server) introduces ANProto to first-time visitors. Browse the feed without a key, or choose an identity using the existing key dialog. The page is available before and after signing in.
- **Social** starts with up to 50 recent verified posts, then shows older posts in batches of 25 and can publish signed text and media posts in local archive mode. The paperclip attaches PNG, JPEG, GIF, or WebP images and one audio or video file to new posts and replies. Supported video containers are MP4, WebM, and Ogg. The app verifies AndFS bytes before playback. Read-only share pages use native players for locally available audio and video. Attachments are written to browser APDS through the AndFS adapter before the signed post enters the local outbox. Retry delivery resumes missing uploads to the configured server before sending the exact signed post. Viewed media and the verified feed checkpoint are cached in the browser. The app bundles the pinned [APDS browser runtime](src/vendor/apds/README.md) and requires choosing a public key before publishing. Identity startup no longer requires esm.sh; existing IndexedDB and legacy Cache API identities keep their keys and database names. Confirmed publication shows a short toast with a link to the post. Failed deliveries stay beside the composer with Retry delivery and survive reload in the signed outbox.
- The inline composer stays above the main feed. The bottom-right **New post** button opens the same draft in a popup from any writable screen. On phones, the popup fits above the keyboard.
- New posts, replies, public messages and edits go through **Preview** before **Publish**. **Back to editing** keeps the current text and attachments. The draft and preview show your message avatar, display name, and a Now timestamp. Preview and Publish have visible labels. The other composer controls use icons with accessible names. The app’s question mark explains why a signed post can’t be recalled.
- Photos use a single tile or a two-column grid of square tiles. A single portrait photo is cropped to a square in the card. Galleries with more than four photos show the remaining count on the fourth tile. Open a tile to browse the full images. Composer previews use the same layout.
- In the regular public composer or distraction-free writing, **Attach media** inserts a file reference at the cursor. Move its reference line to place the media elsewhere in preview and in the post. The file list lets you edit photo descriptions or remove files.
- Reply, public-message and edit drafts save in this browser for the current identity and target. Reopen the same composer after closing it or reloading to restore its text and any reply attachments. The **Discard draft** trash icon removes it. Sending clears the draft once the signed publication has been saved.
- The workspace Git gateway resolves new repositories by their full signed IDs. Existing per-repository routes override the default reader. A branch conflict shows both signed update IDs.
- **Open by hash** accepts a signed repository ID or update ID. A repository opens at its current head. An update opens at its verified commit and pins the bundle download to that update. Full bundle downloads cache their verified chunks and try enabled APDS peers for missing chunks. Reopen the link in the same browser profile and choose **Download bundle** to resume. For incremental updates, the Git gateway exports a standalone bundle at the pinned signed revision. Clone that bundle directly with Git.
- **Clone** offers HTTPS for standard Git and `anproto://` for the APDS remote helper. The question mark beside it explains signed pushes, peer replication and offline clones. Commit pages show the file list first, then the first patch and line counts. A browser worker computes diffs where available. Historical links can skip later increments in the same bundle chain.
- **Git is read-only in the app.** Use the APDS CLI for repository creation (`init` or `publish`), writer grants (`writers`), updates (`git push` to `anproto://`), forks (`fork`), proposals (`propose`) and fast-forward acceptance (`publish --accept-proposal`). Commit discussions are ordinary social posts. If an older version queued a Git record, **Save Git record** downloads the signed envelope and archives it locally so social posting can resume.
- **Git activity** appears in Social when an APDS Git gateway is configured. A signed repository card opens the repo by its record hash. Initial publication and push cards also link to the exact revision. The app reads the Git record stream and verifies the pusher's signed announcement inside each push receipt. Revision cards show up to three commit subjects at first, each with a link to the exact commit. Expand the list for the rest of the signed receipt, which contains up to 20 commits. The commit link opens inline file diffs. For a multi-commit push, **Compare push** beside the commit count compares the exact before and after commits when both updates are available. The repository card shows the branch tracked by the publication.
- Older posts in the feed and author views load as you approach the last card. **Load more posts** also works with the keyboard. When you're reading farther down the feed, newer arrivals wait behind **Show new posts**.
- **Message cards** use ANProto App’s shared Markdown renderer for formatted text and links. The app gallery and public share pages recognize the same signed AndFS image references in Markdown and show alt text when an image is unavailable. Cards offer replies, thread and author views, shareable links, edits, edit history, and **Raw**. That dialog shows the signature and content of the displayed version. Hide, mute, and block apply to this browser’s preview. These controls are reversible and leave the archive intact. Author and message links use a bare `#<id>`. The app uses verified archive records and the current identity to resolve the destination. With `ANPROTO_PREVIEW_SHARE_BACKEND` configured, the Share dialog and Share profile issue short public links from that server. The [runtime guide](../docs/RUNTIME_OPERATIONS.md#enable-public-share-pages) covers setup and alias storage.
- **Workspace** uses the same feed and adds a sidebar and a repository page with files, paged history, branches and tags, commit details, per-file diffs, and comparisons. **Copy repository hash** shares the permanent repository address. Files and diffs scroll within the page. File links and **Copy commit link** pin the exact revision. **Refresh** reads the current publication on an unpinned page. An unpinned page first shows the newest verified version stored in this browser, then steps forward as newer pushes download and verify. A panel counts the saved pieces and waiting pushes, and estimates the time left from the measured download speed. **Discuss this commit** appends the pinned link to the existing Social draft and opens the popup from the commit page when publishing is enabled. Use the Workspaces button in the navbar to open or close the sidebar; on phones it opens as a drawer. Start ANProto App with `WORKSPACE_GIT_UPSTREAM` pointing to an APDS Git gateway to browse repositories by hash.
- **Source code** opens the anproto-app/ folder of the published ANProto App repository from the Git folder icon beside Peers and Settings. Set `ANPROTO_GIT_REPO` to the full URL-safe repository hash from its APDS Git clone URL. The link opens the repository by hash inside ANProto App in either layout. Set `ANPROTO_PREVIEW_GIT_BACKEND` if Git reads come from a separate APDS Git origin.
- **Peers** opens from the header in either layout. Its question mark explains how ANProto App verifies the same signed post from different connections. It shows WebSocket relay URLs and connection status, plus the IDs of peers currently connected in the Trystero room. When a WebSocket is unavailable, the client polls and sends through the relay's HTTP gossip endpoints, retrying failed sends while the connection remains enabled. Missing images and AndFS blocks can also be fetched over HTTP, verified by hash, and stored locally. Add relay addresses and connect or disconnect them individually. Join or leave the room and pause or resume sync with a connected peer. The browser uses the same pinned npm Trystero release and Nostr discovery backend as APDS CLI; the public room is `anproto.com/apds-sync-v1` / `wiredovev1`. The app connects to `wss://pub.wiredove.net/` and joins the Trystero room by default. Browser gossip and media actions remain separate from the CLI Git replication RPCs. It remembers if you disconnect the default relay or leave the room. Added relay addresses are saved in the browser and connect on request.
- **Public shared posts**: Use **Add writers** when composing a new post, or **Manage writers** in an existing post’s action menu. Search for people by name or paste a public key. Invited writers can then edit from the same post URL. Edit history shows each signer and retains conflicting saves.
- **Private shared messages**: Choose **Add writers** in the conversation composer or **Manage writers** on your message. The picker offers conversation members who already had access to the message. The card keeps its original byline and shows collaborators beside it. Edits and history stay inside the conversation.
- **Photo previews**: new JPEG, PNG, and WebP attachments can include an independently verified thumbnail, capped at 640 pixels and 96 KiB. Feeds and signed-out pages show the preview first; the gallery opens the original. Older photos and missing previews keep the existing full-image path.
- **Peer lookup** starts when you open a bare `#<hash>` that is missing from the feed. The existing ANProto App queue prioritizes the selected record, its signed content, and its immediate parent. Visible legacy APDS images use the normal lane. Author history follows up to 32 `previous` links per discovered head at low priority. The app checks signature and content hashes before indexing a record and caches verified records for reopening offline. Use **Retry lookup** after an unanswered request.
- **Peer media** checks the browser cache and fetches verified AndFS blocks from the signed media origin, enabled relays that serve AndFS blocks over HTTP, or a Trystero peer running the same block exchange. Origin-free references also try ANProto App’s public media store. For historical APDS photos, the app requests the hash from peers and also checks enabled relays over HTTP. It verifies the original data URL before caching it. Historical anblob media uses the existing HTTP reader. Replication depends on which records and blocks the peers hold. A thread can discover newer replies through announcements and archive polling.
- The **Workspaces** button in the navbar opens or closes the sidebar without navigating away from the current page.
- **Identity setup** starts from the key icon or the composer before the first publication. Generate or regenerate a candidate, or search for a case-sensitive, two-character Base64 prefix. **Use this key** saves the keypair in the app’s browser storage, opens the new public profile, and opens its editor. **Restore backup** opens a returning user’s profile directly.
- **Profile** opens from the avatar and shortened key in Social or the Workspace sidebar. On your own page, the pencil opens a popover for display name, bio, links, photo, and key backups. Closing the popover keeps unsaved edits in memory for that profile until you save, cancel, or reload. Saving publishes a signed profile update. Photo edits retain the original and crop. A private backup can be downloaded or restored under **Public key and backups**. Restore validates the file and requires pending signed deliveries to be retried first.
- **Post notifications** in Settings enables Web Push on this device. A new post confirmed by the local archive or through the hosted ANProto App publishing gateway can alert for five minutes from its signed timestamp. Replies and media-only posts qualify. Replaying the same post stays silent. Tapping an alert opens its post in the app. Use HTTPS or localhost and serve the app worker from the app’s own origin.
- **Settings** opens from the header gear. It controls light and dark mode and can delete the app’s local browser data after confirmation. Download a backup from your profile editor first if you want to keep your identity.
- To let visitors browse a hosted feed before choosing a key, set `ANPROTO_PREVIEW_FEED_BACKEND=https://bot.anproto.com` when starting Vite, or put it in the app’s ignored `.env.local`. The browser verifies records and polls through a GET-only proxy while the tab is visible. Saving or restoring a key switches both views to the writable backend, which defaults to the local ANProto App archive. Already-saved identities open in writable mode. The **Write a post…** composer is at the top of **Feed**.
- The **⋯** menu on video posts includes a **Direct video link** to `/media/<manifestHash>` on the media source. In Vite, the writable backend serves uploads and has priority for media reads, with the hosted feed backend available as a fallback. The source must have the media blocks to serve the file. A standalone same-origin `blob:` URL or Markdown image can display while the creating browser keeps that URL alive.
- Set `VITE_APDS_HOSTED=1` when running or building the app to use hosted APDS social delivery and separate browser storage. Use a disposable local gateway for publishing tests. The origin selected for the app keeps its own browser storage. Existing `VITE_ANBOT_HOSTED`, `VITE_WIREDOVE_HOSTED` and `WIREDOVE_PREVIEW_*` configuration still works.

Run `npm --prefix anproto-app run build` with the same feed settings to bundle the app and `npm --prefix anproto-app run preview` to serve that bundle with the same API proxy.

For a standalone build with its own API and storage, see the [ANProto App runtime](../docs/RUNTIME_OPERATIONS.md#anproto-app-runtime). Existing environment variable names remain supported.


## Preview an author homepage

Use a disposable local APDS store and a new app state directory. With APDS
listening on port 9000, run from the ANProto App checkout:

```sh
npm --prefix anproto-app ci
npm --prefix anproto-app run build
demo_state="$(mktemp -d)"
APDS_ORIGIN=http://127.0.0.1:9000 DATA_DIR="$demo_state" PORT=8794 \
  PUBLIC_SHARE_ORIGIN=http://127.0.0.1:8794 node serve-app-node.js
```

Open http://127.0.0.1:8794/. Under **Peers**, disconnect the default relay and
Trystero before publishing test posts. Create a demo identity, publish a profile and
a top-level post, then copy the public key from your profile. Stop the app and
restart it from the same shell, pointing at the same APDS store:

```sh
APDS_ORIGIN=http://127.0.0.1:9000 DATA_DIR="$demo_state" PORT=8794 \
  PUBLIC_SHARE_ORIGIN=http://127.0.0.1:8794 \
  SITE_FEED_AUTHOR='<demo public key>' node serve-app-node.js
```

The homepage shows up to 12 recent top-level posts by that author. Open it in
a separate browser profile to test anonymous reading. Disconnect its default
relay and Trystero at http://127.0.0.1:8794/app#peers before publishing a test
reply. Then use the homepage’s **Reply** or
**Follow** to open the corresponding thread or author in the same-origin app.
Set up or restore a key when prompted, then use the thread's reply composer or
the author's follow control. Follows are saved per identity on the browser.
Use a seeded local APDS replica and substitute your public key to preview your
real feed. Disable the homepage by leaving `SITE_FEED_AUTHOR` unset.


Signed-out readers opening Git links defer the hidden social feed until
they open it or compose. The browser requests repository metadata inline
when the relay supports it and accepts older ID pages. It shares verified
blocks with full bundle downloads and builds pack indexes in a worker.
If workers are unavailable or an index needs bases from another pack,
the repository reader builds that index locally.

Workspace starts with locally verified signed updates and requests Git
objects by ID from supporting relays. The relay sees the requested IDs.
The browser hashes each object with its Git header and follows verified
commit, parent and tree links. It checks cached objects again on read.
Directory views skip file contents, the overview also reads the README,
and commit pages fetch patches as files open. History requests can include
up to 64 connected commits. Older relays, unavailable objects, invalid
responses and objects over 4 MiB fall back to verified AndFS bundles.

IndexedDB stores verified objects and blocks. The first visit to a revision may need network
access to fill the local store. Once the app shell and revision have loaded,
the same pinned link can reload offline. Missing data leaves the pin pending.
Branch views report conflicting signed updates or invalid ancestry. The
server Git API and clone transport remain available during migration.

Run `npm --prefix anproto-app run build` and then
`node anproto-app/scripts/test-workspace-pending-browser.mjs` from the
repository root to check incremental bundles, pinned recovery, local diffs,
offline reload, and branch conflicts.

### Trystero browser/headless check

With APDS and the shared/app dependencies installed, run from the repository root:

```sh
APDS_TEST_CHECKOUT=/absolute/path/to/apds node shared/tests/trystero-browser-node.mjs
```

Uses a loopback Nostr signaling fixture and real Chromium and headless WebRTC peers; no production relays are contacted. Set `PLAYWRIGHT_CHROMIUM_EXECUTABLE` for an installed Chromium executable or use Playwright’s installed browser. This verifies discovery and gossip interoperability, not complete Git recovery from a browser.
