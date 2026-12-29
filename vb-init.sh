#!/bin/bash
# Installs the Node that .node-version pins on this repository's factory VMs.
#
# VM Bridge runs this file on each new VM for this repository, and on the
# snapshot its VMs start from, as the VM user, from $HOME, with no checkout and
# no secrets. So the version is written here, and scripts/vb-init.test.mjs
# fails when it differs from .node-version. Running it again changes nothing.
set -euo pipefail

version=24.15.0
dir="$HOME/.local/opt/node-v$version"

if [ "$("$dir/bin/node" --version 2>/dev/null)" != "v$version" ]; then
  case "$(uname -m)" in
    x86_64) arch=x64 ;;
    aarch64 | arm64) arch=arm64 ;;
    *) echo "No Node $version build for $(uname -m)." >&2; exit 1 ;;
  esac
  base="https://nodejs.org/dist/v$version"
  file="node-v$version-linux-$arch.tar.gz"
  work="$(mktemp -d)"
  trap 'rm -rf "$work"' EXIT
  curl -fsSL --retry 3 -o "$work/SHASUMS256.txt" "$base/SHASUMS256.txt"
  curl -fsSL --retry 3 -o "$work/$file" "$base/$file"
  # The published hash for this file only; sha256sum fails on a mismatch.
  (cd "$work" && grep "  $file\$" SHASUMS256.txt | sha256sum -c - >/dev/null)
  mkdir -p "$work/node"
  tar -xzf "$work/$file" -C "$work/node" --strip-components=1
  rm -rf "$dir"
  mkdir -p "${dir%/*}"
  mv "$work/node" "$dir"
fi

# Agents take PATH from a login shell (T3) or an interactive one (their command
# shells), so both start files put this Node first. The line goes last, after
# anything else that edits PATH.
line="PATH=\"\$HOME/.local/opt/node-v$version/bin:\$PATH\" # Added by outbound-sdk vb-init.sh: the Node .node-version pins"
login="$HOME/.profile"
for candidate in "$HOME/.bash_profile" "$HOME/.bash_login" "$HOME/.profile"; do
  if [ -f "$candidate" ]; then login="$candidate"; break; fi
done
for file in "$login" "$HOME/.bashrc"; do
  touch "$file"
  grep -qxF "$line" "$file" || printf '\n%s\n' "$line" >> "$file"
done

"$dir/bin/node" --version
