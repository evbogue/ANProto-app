# Remove the external APDS dependency at startup

The browser identity path in `anproto-app/src/social.js` imports APDS from esm.sh. Bundle the pinned module and its dependencies with the app. Keep the database name and existing identity behavior. Check both an existing identity and first use with the CDN unreachable.

Finish when the production build and browser tests use the same APDS version and the identity path works without a request to esm.sh.
