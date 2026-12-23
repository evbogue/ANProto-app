# Cleanup and loading-speed work order

Written 23 December 2026 against `863e552`, which removed the unused code left
over from the Wiredove embed. Line numbers refer to that commit. Search for the
quoted code if they have moved.

Part A contains small, independent tasks suitable for a smaller model. Part B
needs a stronger model or a decision from Ev. Do one Part A task per commit.

| Task | Result | Size |
| --- | --- | --- |
| A1 | Load the Git viewer only when needed | Small |
| A2 | Let browsers cache hashed assets and media blocks | Small |
| A3 | Stop logging full gossip messages | Very small |
| A4 | Fix the shadowed `authors` variable | Medium |
| A5 | Read the bootstrap author in one place | Very small |
| A6 | Correct the notification guide | Small |
| A7 | Run the forgotten tests in CI | Small |
| A8 | Remove leftover paths for the retired site | Very small |

A5 must follow A4 because both can touch feed code. The others can be done in
any order. A1 has the largest effect on loading time.

## Rules for every task

1. Read the root `AGENTS.md` first. Run `git status` and
   `git fetch --all --prune`, and read incoming commits before editing.
2. Other sessions use this checkout. Leave changes you did not make alone.
   Stage files by name. Never use `git add -A`, `git stash`, `git checkout -- .`,
   `git reset --hard`, or a force push.
3. Change only the files listed in the task. If another file seems necessary,
   stop and ask.
4. Never print or commit `config.json`, `vapid.json`, identity files, or backups.
5. Do not deploy, publish test posts, or run tests against a public server. The
   listed tests start their own temporary servers.
6. Keep signatures, signed content, and historical image support unchanged.
7. The app and signed-out share pages must match. If a task changes something
   visible on both, update both and test both. No Part A task should do so.
8. If a check fails, run it on an unmodified copy of the starting commit. Report
   a failure that was already there. Do not weaken a test to make it pass.

### Checks

Run these from the repository root. Install dependencies first if needed with
`npm --prefix shared ci` and `npm --prefix anproto-app ci`.

```sh
npm --prefix shared test
npm --prefix shared run test:media
npm --prefix shared run test:server
npm --prefix shared run check
npm --prefix anproto-app run lint
npm --prefix anproto-app run build
```

At `863e552` these passed with 37, 16, and 37 tests. Lint prints existing ref
warnings for `Feed.jsx`. Add no new warnings.

Browser tests need a completed build. Run a named test like this:

```sh
node anproto-app/scripts/test-record-sync-browser.mjs
```

All nine `anproto-app/scripts/test-*-browser.mjs` files and all three
`shared/tests/*.browser.cjs` files passed at `863e552`.

### Finishing a task

Commit only that task's files. Follow `AGENTS.md` to push to GitHub, git-ssb,
and the `publish` remote. Sign the announcement with your own ANProto identity:

```sh
ANPROTO_ANNOUNCE_IDENTITY="/path/to/your/identity-directory" git push publish
```

If you have no identity, ask Ev. Do not create one or use another agent's.
Verify each remote with `git ls-remote`, then delete the task's section and table
row from this file in the same or a following commit. Delete this file when
nothing remains.

---

## Part A: tasks for a smaller model

### A1. Load the Git viewer only when needed

**Why:** the main JavaScript file is 795 kB (253 kB gzipped). Much of it is the
Git viewer, which most visitors never open. A trial of this change reduced the
main file to about 115 kB gzipped, plus a 39 kB shared file.

**Files:** `anproto-app/src/App.jsx`, `anproto-app/src/PostCard.jsx`

1. In `App.jsx`, delete `import { Repository } from './Workspace'` (line 23).
2. Beside the existing `const Peers = lazy(...)` (line 28), add:

   ```js
   const Repository = lazy(() => import('./Workspace').then(module => ({ default: module.Repository })))
   ```

3. Wrap `<Repository ...>` (line 297) in `Suspense`, following the `Peers`
   example at line 291. Use
   `fallback={<p role="status">Loading repository…</p>}`. Keep every prop.
4. In `PostCard.jsx`, delete the `readBrowserGit` import (line 5).
5. In the effect in `GitCardBody` (line 175), replace the start of the call:

   ```js
   import('./local-git')
     .then(({ readBrowserGit }) => {
       signal.throwIfAborted()
       return readBrowserGit({ repo, kind: 'commit', rev: commit }, { signal, localOnly: true })
     })
   ```

   Keep the existing `.then`, `.catch`, and cleanup unchanged.

Both files must change. Changing only `App.jsx` leaves about 201 kB gzipped,
because every feed card still imports the Git reader.

**Check:** run the common checks, then `test-workspace-pending-browser.mjs`,
`test-record-sync-browser.mjs`, and `test-about-browser.mjs`. In a local preview,
open a feed containing a Git card, then a repository link, and confirm both show
their details with no console error.

**Done when:** the build's main `App-*.js` file is below 130 kB gzipped and Git
cards and repository pages still work. Record before and after sizes in the
commit message.

**Stop if:** the main file stays above 130 kB. Report which static import still
reaches `local-git` or `Workspace`; do not restructure other files.

### A2. Let browsers cache hashed assets and media blocks

**Why:** neither has useful cache headers, so returning visitors repeat requests
for files whose names change whenever their contents change.

**Files:** `shared/server/static.js`, `shared/server/apds-record-store.js`,
`shared/tests/server.test.js`, `shared/tests/apds-record-store.test.js`

**Before starting:** read `shared/server/release-frontend.js`, added in
`e67251a`. It can serve `/assets/` from a newer release folder and also uses
`createStaticHandler`, so the change belongs in `static.js`. Do not edit
`serve-app-node.js` or `release-frontend.js`.

1. In `static.js`, after `headers` is created, add a cache header only when the
   request path is a hashed build file:

   ```js
   if (/^\/assets\/[^/]+-[A-Za-z0-9_-]{8}\.[a-z0-9]+$/.test(pathname)) {
     headers.set('cache-control', 'public, max-age=31536000, immutable')
   }
   ```

2. The 416 response reuses those headers. Delete `cache-control` there, before
   returning it. Missing files return earlier and need no change.
3. In `apds-record-store.js`, the `/andfs/blocks/<hash>` response always sends
   `no-store`. Send the same immutable value when `response.status === 200` and
   keep `no-store` otherwise. Do not change `/records/sync`,
   `/gossip/heads/v2`, or `/api/application`.
4. Add tests:
   - a hashed asset has the header for GET, HEAD, 304, and 206;
   - a missing hashed asset, a 416, an unhashed file, and `/` do not;
   - a found block has the header, and a missing block has `no-store`.

**Check:** run the common checks. Start the built app locally and use `curl -I`
to confirm that `/` still sends `private, no-store`.

**Stop if:** a file in `anproto-app/dist/assets` has no hash in its name.

### A3. Stop logging full gossip messages

**Why:** the browser console receives every peer message in full. This is noisy
and slows busy syncs.

**File:** `shared/gossip.js`

Delete the four `console.log` calls at lines 71, 82, 95, and 109. Keep the code
around them, including `pausedPeers.delete(id)`. Leave `console.warn` and
`console.error` calls alone.

**Check:** run the common checks. `grep -n "console.log" shared/gossip.js` must
print nothing.

### A4. Fix the shadowed `authors` variable

**Why:** in `createSiteFeedSync` in `anproto-app/src/social.js`, the outer
`authors` set (line 59) collects every author in the archive. The returned
function (line 80) has a parameter with the same name, so `new Set(authors)` in
`publish()` returns the small list passed by the caller. `Feed.jsx` uses the
result to resolve profile links, show the unknown-profile notice, choose people,
and show the follow button. This was found by reading the code and has not been
reproduced in a browser.

**Files:** `anproto-app/src/social.js` and one new test,
`anproto-app/scripts/test-feed-authors-browser.mjs`

1. Write the test first. Copy the setup from
   `anproto-app/scripts/test-profile-infinite-scroll-browser.mjs`, using a
   temporary relay and new test identities. Do not configure a site feed author:
   this code is skipped when a bootstrap author is set. Store posts from an
   author the browser does not follow, load the feed, and check that the author's
   profile is recognised.
2. Run the test and confirm it **fails**. Keep the output for your report.
3. In the returned function, rename the parameter `authors` to `tipAuthors`.
   Use the new name in `if (headsOnly || tipAuthors.length)` and
   `archive.refreshTips(tipAuthors, ...)`. Leave `new Set(authors)` unchanged; it
   now refers to the outer set.
4. Run the test again and confirm it passes.

**Check:** run the common checks, the new test,
`test-profile-infinite-scroll-browser.mjs`, and `test-record-sync-browser.mjs`.

**Stop if:** you cannot make the test fail before the fix. Do not commit. Report
what you tried, since the bug may be hidden by another code path.

### A5. Read the bootstrap author in one place

**Why:** the same `document.querySelector` expression appears twice.

**Files:** `anproto-app/src/bootstrap-author.js` (new),
`anproto-app/src/peer-sync.js`, `anproto-app/src/sync/use-bootstrap-timeline.js`,
`anproto-app/src/Feed.jsx`

1. Create `bootstrap-author.js` containing:

   ```js
   export const bootstrapAuthor = document.querySelector('meta[name="anproto-bootstrap-author"]')?.content
   ```

2. Delete the constants in `peer-sync.js` (line 12) and
   `sync/use-bootstrap-timeline.js` (line 8), and import this one.
3. In `Feed.jsx` (line 36), import `bootstrapAuthor` from the new file and keep
   its other imports.

**Check:** run the common checks, `test-record-sync-browser.mjs`, and
`test-profile-infinite-scroll-browser.mjs`. A search for
`anproto-bootstrap-author` in `anproto-app/src` must find one file.

### A6. Correct the notification guide

**Why:** `NOTIFICATION_WORKFLOW.md` describes code that no longer exists or no
longer runs. It says that the composer sends an ntfy broadcast, but the app does
not call that code. It also names `notifications.js`, `sw.js`, and
`tests/composer-notifications.browser.cjs`, which are absent.

**File:** `NOTIFICATION_WORKFLOW.md`

1. Keep the "Read-only monitor" section. Correct its command to
   `node shared/scripts/monitor-posts.js`, relative to the repository root, and
   run `node --check` on that path.
2. Remove the old live test, the "Local validation" section, and claims about the
   composer broadcasting to ntfy.
3. Describe how the app subscribes now, using
   `/api/notifications/subscribe` and `/api/notifications/unsubscribe`. Read
   `shared/notifications_server.js` and
   `anproto-app/public/post-notifications.js`, and include only what you can
   point to in code.
4. State that the monitor reads the ntfy topic and that the current app does not
   post to it. Keep the warnings that the topic is public and untrusted.
5. Keep the file name. `docs/AGENT_PUBLISHING.md:221` links to it.

**Check:** every file and route named in the guide must exist. Do not change
notification code or send a notification.

### A7. Run the forgotten tests in CI

**Why:** seven passing test files are not included in any npm script.

**Files:** `shared/package.json`, `anproto-app/package.json`,
`.github/workflows/media-prototype.yml`

1. In `shared/package.json`, append these to `test:media`:
   `tests/image-thumbnail.test.js tests/interactions.test.js tests/workspace-git-pending.test.js tests/release-frontend.test.js`.
   Leave `test:media:deno` unchanged; these files have not been checked in Deno.
2. In `anproto-app/package.json`, add
   `"test": "node --test src/*.test.js"`.
3. In the workflow's `anproto-app` job, run
   `npm --prefix anproto-app test` before the build. This job installs only the
   app's packages. If a test needs packages from `shared/`, stop and report it.
4. In the `node-server` job, add `npm test`. It currently runs only
   `test:server` and `test:media`.

**Check:** `test:media` should grow from 16 to 24 tests, and the app should
report 12. Run each on Node 22 and Node 24 if both are available; otherwise read
the CI result after pushing.

### A8. Remove leftover paths for the retired site

**File:** `.gitignore`

Confirm that `git ls-files legacy-wiredove` prints nothing and that the local
folder does not exist. Delete the "State from the retired standalone site"
comment and its five `/legacy-wiredove/` lines. If the folder exists, stop: it
could contain private configuration that these lines keep out of Git.

---

## Part B: stronger model or Ev

### B1. Verify signatures with the browser's native Ed25519

This has the largest effect on sync time. In a Node trial, one verification fell
from 5.1 ms to 0.17 ms, and a cold sync of 300 records fell from about 1,650 ms
to 97–141 ms. No browser has been tested.

The code is `an.open` in `shared/vendor/anproto/lib/record.js`. It is a pinned
copy, so make the change upstream in `anproto` and then update the copy and
`vendor-pins.json`. Keep the JavaScript verifier as the fallback when WebCrypto
lacks Ed25519. An invalid signature must be rejected without trying the fallback.

Before release, test that both verifiers return the same result for valid,
changed, truncated, malformed, wrong-key, and non-canonical signatures. Also
compare low-order public keys, where implementations can differ. Test Chrome,
Firefox, and Safari.

### B2. Bundle APDS with the app

`anproto-app/src/social.js:20` loads APDS from esm.sh. It is about 93 kB and took
180–520 ms in measurements. Bundling a pinned copy would remove that connection
and an outside dependency. Check that the app and its tests use the same version
and that offline startup works.

### B3. Reduce duplicate sync code

- Use one client for `/gossip/heads/v2` and retire the older `/gossip/heads`
  reader in `peer-sync.js` after checking which relays still need it.
- Combine the two paths that verify, store, and display records.
- Share one paging loop for `/records/sync`.
- Keep the route list in one place. It is currently split between
  `serve-app-node.js` and `shared/server/handler.js`.
- Measure before changing media flushes in `artifact-session.js` or repeated
  indexing in `Feed.jsx`.

Processing record batches in parallel was considered and is not worthwhile.
Verification is limited by the processor, so B1 should come first.

### B4. Decisions for Ev

Do not remove any of these without Ev's answer:

| Item | Question |
| --- | --- |
| `shared/serve.js`, `shared/serve-node.js`, Docker files | Does anyone still run the server this way? CI does. |
| `/push-now`, `/subscribe`, `/unsubscribe` | Do older installed clients still call them? |
| `shared/client/feed.js` | It is used only by tests. Is it still a supported module? |
| `shared/ntfy.js`, `announceConfirmedPost` | Should new posts be sent to ntfy again, or should this go? |
| `WIREDOVE_*` environment fallbacks | Do the live hosts still set the old names? |

`apds/cli/test/wiredove.sh` and `anbot/test/wiredove.sh` are in other
repositories. The second defaults to `ANapp/legacy-wiredove`, which has no source.

---

## Do not remove

These look unused in a simple search:

- `legacyImageURL`, `missingImages`, and `retryImages` in `artifact-session.js`:
  documented recovery support in `docs/SECOND_NODE_RECOVERY.md`.
- `shared/client/relay.js`: used by the post monitor.
- `readWorkspaceGit`, queue controls (`resumeQueue`, `pauseQueue`, `clearQueue`,
  `getQueueSize`), and `stopNetwork`.
- `shared/public-share.css` and `anproto-app/src/lib/utils.js`.
- Unused exports in `anproto-app/src/components/ui/`: the build already drops
  them.
- Support for historical APDS images and anblob playback.
