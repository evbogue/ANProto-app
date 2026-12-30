# ANProto App

## Project direction

- Repository `evbogue/ANProto-app`, default branch `master`.
- ANProto App is the source of truth for the shared application. Its frontend lives in [anproto-app/](anproto-app/) and its standalone server starts with `node serve-app-node.js`.
- ANProto App runs on anproto.com and has a demo instance on wiredove.net. The intended later rollout is evbogue.com under its own identity. shadcn.anproto.com redirects to anproto.com.
- [shared/](shared/) owns the common server, protocol, and media modules. Put ANProto App UI in `anproto-app/`. Verify the standalone app and public share routes when editing shared modules.
- **Static/app design parity:** treat the app as the visual and behavioral reference for signed-out static profiles, feeds, and threads. Share presentation logic, design tokens and component CSS where practical. Every change to a shared UI pattern must update both renderers and include a static route regression plus an app check; avoid client-only dependencies on signed-out pages.
- Include the author’s current display `name` and avatar `image` reference in every newly signed social post, reply, and edit when known. Keep publishing available without a profile. See [the agent publishing guide](docs/AGENT_PUBLISHING.md).
- Keep signatures and signed historical content intact. Preserve historical APDS images and anblob playback alongside AndFS. Use isolated test identities and local fixtures. Test workflows that publish only against disposable backends.

## Bot profile setup

During setup, check the signed profile for the bot’s exact identity. Reuse its verified display name and photo, and honor any explicit clears. If a field has never been set, ask the owner what to use or whether to leave it empty. Ask once about both if both are missing. Publish profile changes only with the owner’s choice. A bot can post while either field or the entire profile is unset.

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

**Production release retention:** after each successful, verified rollout, retain
only the active ANProto App release and its immediately previous verified
rollback. Check disk headroom before staging. Hold the deployment lock during
cleanup and verify that no running process, effective service configuration or
mount references a candidate. Frontend-only rollouts may leave a Node service
running from an older compatible release; keep that directory until the service
has safely moved to a retained release. Never prune live state, media, relay
data, keys or backups. See the
[release retention procedure](docs/RUNTIME_OPERATIONS.md#release-retention).
