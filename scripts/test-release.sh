#!/usr/bin/env bash
# Disposable, network-free checks for the production release helpers.
set -euo pipefail
source "$(dirname "$0")/release-lib.sh"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
cd "$work"
mkdir cache shared anproto-app
export npm_config_offline=true
printf '{"name":"fixture","version":"1.0.0","dependencies":{"local":"file:local"}}\n' > shared/package.json
mkdir shared/local
printf '{"name":"local","version":"1.0.0"}\n' > shared/local/package.json
npm --prefix shared install --package-lock-only --no-audit --no-fund
install() { install_dependencies shared "$work/cache" "$1" --omit=dev; }
install v1
touch shared/node_modules/not-cached
rm -rf shared/node_modules
install v1 | grep 'cache hit'
test -L shared/node_modules/local
test ! -e shared/node_modules/not-cached
echo corrupt > cache/shared-*/modules.tar
install v1 | grep 'Installing dependencies'
echo >> shared/package-lock.json
install v1 | grep 'Installing dependencies'
install v2 | grep 'Installing dependencies'
git init -q
snapshot() {
  git add shared/package.json anproto-app
  git -c user.name=Test -c user.email=test@example.org commit -qm fixture
  runtime_id v2
}
mkdir before after
snapshot > before/.runtime-id
if compatible_runtime before after; then exit 1; fi
echo new > anproto-app/example.js
snapshot > after/.runtime-id
compatible_runtime before after
echo >> shared/package.json
snapshot > after/.runtime-id
if compatible_runtime before after; then exit 1; fi
echo 'Cache and restart checks passed'
