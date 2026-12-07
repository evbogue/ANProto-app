# Shared ANProto App runtime

ANProto App uses this package for the HTTP handler and Git gateway, public
share rendering, signed records, browser sync, and media.

- `server/` owns HTTP handling, public share routes, and the APDS adapter.
- `client/` contains browser protocol, media, and shared UI primitives.
- `vendor/` contains pinned dependencies.

The former Wiredove embed packages and widget entry points are available in
Git history. See the [runtime runbook](../docs/RUNTIME_OPERATIONS.md#shared-runtime)
for setup and verification.
