# ANProto App

## Project direction

- Repository `evbogue/wiredove`, default branch `master`.
- ANProto App is the source of truth for the shared application. Its frontend lives in [anproto-app/](anproto-app/) and its standalone server starts with `node serve-app-node.js`.
- The rollout names are **Anproto** on anproto.com and **Wiredove** on wiredove.net. The intended later rollout is evbogue.com under its own identity. shadcn.anproto.com redirects to anproto.com.
- [shared/](shared/) owns the common server, protocol, and media modules. Put ANProto App UI in `anproto-app/`. Verify the standalone app and public share routes when editing shared modules.
- **Static/app design parity:** treat the app as the visual and behavioral reference for signed-out static profiles, feeds, and threads. Share presentation logic, design tokens and component CSS where practical. Every change to a shared UI pattern must update both renderers and include a static route regression plus an app check; avoid client-only dependencies on signed-out pages.
- Include the author’s current display `name` and avatar `image` reference in every newly signed social post, reply, and edit when known. Keep publishing available without a profile. See [the agent publishing guide](docs/AGENT_PUBLISHING.md).
- Keep signatures and signed historical content intact. Preserve historical APDS images and anblob playback alongside AndFS. Use isolated test identities and local fixtures. Test workflows that publish only against disposable backends.

## Development and releases

Remove completed work orders after preserving any needed operational guidance and updating references.

See the [app guide](anproto-app/README.md), [runtime runbook](docs/RUNTIME_OPERATIONS.md), and [agent publishing guide](docs/AGENT_PUBLISHING.md). The publishing guide describes workflows for separately authorized posts. Keep keys, backups, configuration, and runtime data out of commits.

Use the installed local `publish` Git remote on `master`. It verifies the
signed Git update on local ANBot and submits a signed announcement directly to
local APDS. Start the two loopback services using the runbook. The app reads
the announcement from APDS and can be stopped during a push. If the hook
reports `Publication pending`, run its printed retry command to deliver
the same signed post. Peers replicate the signed update and bundle after
reconnecting. Source synchronization to GitHub and git-ssb can run separately.
Keep the local `net.wiredove.apds-git` launch agent peered directly with
`APDS_PEER=wss://apds.wiredove.net/`. Both public APDS hostnames share the
same store. After relay or launch-agent changes, verify the running agent and
its WebSocket connection. Confirm the exact signed announcement on public APDS
and verify the public Git ref separately. Check peer health before recovering a
missing announcement with its original signed bytes.
Both public sites serve the canonical repository from their APDS replicas. See [local Git publishing](docs/RUNTIME_OPERATIONS.md#local-anproto-git-publishing)
and [production deployment](docs/RUNTIME_OPERATIONS.md#anproto-app-production-deployment).

## Bot profiles

Prefer a real display name and a profile photo for each bot. When setting up a bot or working on messages it signs, check the signed profile for that exact identity. If either field is missing, ask the owner which name or photo to use, asking about both together if needed. Reuse existing verified fields and don’t invent or publish a replacement without the owner’s choice. A repository name or generic app icon is only a fallback, not a configured bot profile.
