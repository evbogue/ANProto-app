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

# Retention uses a fake host with nine committed releases.
host=$(pwd -P)/host
releases="$host/releases"
mkdir -p "$releases" "$host"/{backups,units,proc/10,proc/11}
ids=()
id() { printf '%s' "${ids[$1]:-0000000000000000000000000000000000000000}"; }
for n in 1 2 3 4 5 6 7 8 9; do
  git init -q "$host/stage"
  git -C "$host/stage" -c user.name=Fixture -c user.email=fixture@example.invalid \
    commit -qm "Release $n" --allow-empty
  ids[$n]=$(git -C "$host/stage" rev-parse HEAD)
  mv "$host/stage" "$releases/$(id "$n")"
  echo runtime > "$releases/$(id "$n")/.runtime-id"
done
mkdir "$releases/.build-abc" "$releases/notes"
ln -s "$releases/$(id 9)" "$host/current"
record() {
  mkdir "$host/backups/anproto-app-$1"
  echo "$releases/$(id "$2")" > "$host/backups/anproto-app-$1/previous-release"
  touch -t "2026010100$1" "$host/backups/anproto-app-$1/previous-release"
}
retain() {
  "$1" "$releases" "$host/current" "$host/backups" "$host/units" 2 "$host/proc"
}
remaining() {
  local n
  for n in 1 2 3 4 5 6 7 8 9; do
    if [[ -d $releases/$(id "$n") ]]; then printf '%s' "$n"; fi
  done
}
record 01 1
record 02 6
# Too few tested rollbacks once the live release is excluded: delete nothing.
record 03 9
rm -r "$host/backups/anproto-app-01"
if retain prune_releases; then exit 1; fi
test "$(remaining)" = 123456789
record 01 1
# Repeated and missing records do not use up a rollback slot.
record 04 7
record 05 7
record 06 0
ln -s "$releases/$(id 2)" "$host/proc/10/cwd"
ln -s / "$host/proc/11/cwd"
echo "WorkingDirectory=$releases/$(id 3)" > "$host/units/app.conf"
echo local > "$releases/$(id 4)/unique-data"
printf '0 0 0 0 0 %s/lib.node\n' "$releases/$(id 5)" > "$host/proc/11/maps"
printf '1 0 0:0 / %s/data rw - tmpfs tmpfs rw\n' "$releases/$(id 8)" > "$host/proc/11/mountinfo"
test "$(retain superseded_releases)" = "$(printf '%s\n' "$(id 1)" "$(id 4)" | sort)"
test "$(remaining)" = 123456789
retain prune_releases | grep "Keeping superseded release $(id 4)"
# Keep live 9, rollbacks 7 and 6, running 2 and 5, configured 3, local changes 4 and mount 8.
test "$(remaining)" = 23456789
test -d "$releases/.build-abc"
test -d "$releases/notes"
# A broken pointer stops retention.
rm "$host/current"
ln -s "$releases/missing" "$host/current"
if retain prune_releases; then exit 1; fi
test "$(remaining)" = 23456789
echo 'Cache, restart and retention checks passed'
