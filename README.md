# ANProto App

ANProto App is the source of truth for the shared ANProto experience. It brings Social and Workspace together in one application. It runs on anproto.com and has a demo instance on wiredove.net. The same app is intended to power evbogue.com in a later rollout.

**ANapp** for short, especially when it needs a nap.

## Start here

- [ANProto App development and features](anproto-app/README.md) covers setup, Social, Workspace, and configuration.
- [Private Workspaces](docs/PRIVATE_WORKSPACES.md) covers conversations, shared drafts, client enrollment, and the agent interface.
- [Runtime and releases](docs/RUNTIME_OPERATIONS.md#anproto-app-runtime) covers the standalone app server and the existing rollout environment at shadcn.anproto.com.
- [Shared runtime](shared/README.md) covers the server and browser modules used by ANProto App and its public share pages.

Current development starts in `anproto-app/`. The production cutovers for anproto.com, wiredove.net, and evbogue.com are separate rollout steps.
