# APDS browser runtime

Source: evbogue/apds commit `895ffe1f07868fe9737cde316b684717ed7dedeb`, the revision used by existing browser identities. The app bundles the upstream browser runtime, storage adapters and helpers. `apds.forget` comes from the later revision that added relay delete requests. The only source changes are import paths: YAML, ANProto signing and Base64 reuse the identical modules under `shared/vendor`, and IndexedDB uses the locked npm release of `idb` 8.0.3.
