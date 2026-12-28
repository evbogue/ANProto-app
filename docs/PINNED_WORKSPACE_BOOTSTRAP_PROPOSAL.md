# Proposal for peer-based recovery of a pinned ANProto workspace

Use ordinary Git clone only to obtain the smallest runnable bootstrap that can connect to ANProto peers, verify signed repository updates, and retrieve AndFS blocks. Document the exact seed contents and why each is needed to join. Once the bootstrap is running, reconstruct the rest of ANProto from signed records and Git bundles replicated over ANProto. Keep the complete ANProto source tree and history outside the seed. Ordinary Git clone and fetch from a recovered replica remain available to Git clients.

## Bootstrap a pinned ANProto workspace

Publish a signed release manifest for ANProto, APDS, AndFS, and ANProto App.
Pin the release signing key in the bootstrap configuration. Each entry binds
its checkout directory, repository ID, publisher key, full ref, signed update
ID, and exact commit. The manifest and seed are the bootstrap inputs. Carry
the repository records and Git bundle blocks through ANProto.

Start with the APDS Git WebSocket peer endpoint. Accept multiple peer URLs
and verify the same publication regardless of which peer holds its records
or blocks. Retrieve and verify the AndFS manifest and blocks, rebuild the
Git bundle, verify the pinned update and commit, then create a normal local
checkout from the recovered repository. The same release must remain
recoverable after a repository publishes a newer tip.

Give Muse the seed, trusted release key, signed manifest, and two peer URLs.
With general Git sources disabled after seed installation, recover all
four checkouts and build and start ANProto App from them. Repeat with the
first pub unavailable and the same release served by an independent pub.
