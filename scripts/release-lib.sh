# Sourced under the deployment lock. Cache only complete, pre-build installs.
install_dependencies() {
  local package=$1 cache=$2 platform=$3
  shift 3
  local key dir temp old
  key=$(
    cd "$package" || exit 1
    {
      printf '%s\n' "$platform" "$package" "$@"
      sha256sum package.json package-lock.json || exit 1
      if [[ -f .npmrc ]]; then sha256sum .npmrc; fi
    } | sha256sum | cut -d' ' -f1
  )
  dir="$cache/$package-$key"
  if [[ -f $dir/checksum && -f $dir/modules.tar ]] &&
     (cd "$dir" && sha256sum -c checksum >/dev/null) &&
     tar -xf "$dir/modules.tar" -C "$package" && [[ -d $package/node_modules ]]; then
    echo "Dependency cache hit: $package"
    return
  fi
  echo "Installing dependencies: $package"
  nice -n 10 npm --prefix "$package" ci --no-audit --no-fund "$@"
  # No shared writable files or hard links between builds and live releases.
  temp=$(mktemp -d "$cache/.install.XXXXXX")
  tar -cf "$temp/modules.tar" -C "$package" node_modules
  (cd "$temp" && sha256sum modules.tar > checksum)
  rm -rf -- "$dir"
  mv "$temp" "$dir"
  # Keep only the latest successful install per package.
  for old in "$cache/$package-"*; do
    if [[ $old != "$dir" ]]; then rm -rf -- "$old"; fi
  done
}

runtime_id() {
  # Unknown top-level changes default to a restart. Include all shared code.
  {
    printf '%s\n' "$1"
    git ls-tree HEAD | awk -F '\t' '$2 != "anproto-app" && $2 != "docs" && $2 != "scripts"'
  } | sha256sum | cut -d' ' -f1
}

compatible_runtime() {
  [[ -s $1/.runtime-id && -s $2/.runtime-id ]] &&
    cmp -s "$1/.runtime-id" "$2/.runtime-id"
}

# List release names in use by a process. Services keep running from an older
# release when a rollout leaves their runtime unchanged.
running_releases() {
  local releases=$1 proc=$2 link target maps mountinfo
  for link in "$proc"/[0-9]*/{cwd,exe,root,fd/*}; do
    target=$(readlink "$link" 2>/dev/null) || continue
    if [[ $target == "$releases/"* ]]; then
      target=${target#"$releases/"}
      printf '%s\n' "${target%%/*}"
    fi
  done
  for maps in "$proc"/[0-9]*/maps; do
    [[ -r $maps ]] || continue
    awk -v prefix="$releases/" 'index($6, prefix) == 1 {
      split(substr($6, length(prefix) + 1), path, "/")
      print path[1]
    }' "$maps" 2>/dev/null || [[ ! -e $maps ]] || return 1
  done
  for mountinfo in "$proc"/self/mountinfo "$proc"/[0-9]*/mountinfo; do
    [[ -e $mountinfo ]] || continue
    awk -v prefix="$releases/" '{
      for (i = 4; i <= 5; i++) {
        if (index($i, prefix) == 1) {
          split(substr($i, length(prefix) + 1), path, "/")
          print path[1]
        }
      }
    }' "$mountinfo" 2>/dev/null || [[ ! -e $mountinfo ]] || return 1
  done
}

# List verified releases, latest first. A rollout records the release it
# replaces, so each recorded release passed its own rollout checks.
tested_releases() {
  local releases=$1 backups=$2 records record path
  records=$(ls -t "$backups"/anproto-app-*/previous-release) || return 1
  while read -r record; do
    path=$(cat "$record") || return 1
    if [[ $path == "$releases/"* && -d $path ]]; then
      printf '%s\n' "${path##*/}"
    fi
  done <<< "$records"
}

# Print the releases that retention would delete. Read-only. Keeps the current
# release, the latest tested rollbacks, and anything running or named by systemd.
superseded_releases() {
  local releases=$1 current=$2 backups=$3 units=$4 rollbacks=$5 proc=${6:-/proc}
  local live tested running configured dir name
  shift "$(( $# < 6 ? $# : 6 ))"
  live=$(readlink -f "$current") || return 1
  [[ $live == "$releases/"* && -d $live ]] || return 1
  live=${live##*/}
  tested=$(tested_releases "$releases" "$backups") || return 1
  tested=$(awk -v live="$live" -v max="$rollbacks" \
    '$0 != live && !seen[$0]++ && ++count <= max' <<< "$tested") || return 1
  if (( $(grep -c . <<< "$tested") < rollbacks )); then
    echo "Retention needs $rollbacks tested rollbacks" >&2
    return 1
  fi
  running=$(running_releases "$releases" "$proc") || return 1
  configured=$(grep -rhoE "$releases/[0-9a-f]{40}" "$units" "$@") || (( $? == 1 )) || return 1
  configured=$(awk -F/ '{ print $NF }' <<< "$configured") || return 1
  for dir in "$releases"/*; do
    name=${dir##*/}
    if [[ -L $dir || ! -d $dir || ! $name =~ ^[0-9a-f]{40}$ ]]; then continue; fi
    if ! printf '%s\n' "$live" "$tested" "$running" "$configured" | grep -Fx "$name" >/dev/null; then
      printf '%s\n' "$name"
    fi
  done
}

# Run under the deployment lock after a rollout passes every check.
prune_releases() {
  local releases=$1 names name changes head
  names=$(superseded_releases "$@") || return 1
  for name in $names; do
    if ! head=$(git -C "$releases/$name" rev-parse --verify HEAD) || [[ $head != "$name" ]]; then
      echo "Keeping superseded release $name (unexpected Git HEAD)"
      continue
    fi
    # The build writes .runtime-id. Any other change could be unique data.
    if ! changes=$(git -C "$releases/$name" status --porcelain -- . ':(exclude).runtime-id') ||
       [[ -n $changes ]]; then
      echo "Keeping superseded release $name (local changes)"
      continue
    fi
    nice -n 10 rm -rf -- "${releases:?}/$name" || return 1
    echo "Removed superseded release $name"
  done
}
