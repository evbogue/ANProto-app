# Shared browser modules

ANProto App imports these modules for signed records, session state,
workspace Git, profile editing, and verified media. Public share pages use
the same image gallery and media reader.

- `protocol.js`, `relay.js`, and `author-profiles.js` handle signed records,
  relay lookups, and profile metadata.
- `runtime/` supplies archive, browser storage, delivery, and workspace
  adapters used by the app.
- `andfs.js` verifies manifests and chunks before returning media.
- `ui/` houses the shared profile editor, message-body parsing, gallery, and
  public share controls.

Preserve signed bytes and historical APDS and anblob references. Use disposable
identities and relays for tests. See the [runtime runbook](../../docs/RUNTIME_OPERATIONS.md)
and [app guide](../../anproto-app/README.md) for setup.
