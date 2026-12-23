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
