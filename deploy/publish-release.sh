#!/usr/bin/env bash
set -euo pipefail

cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.."
HIRSEL=${HIRSEL:-/workspace/code/ramshoot-toolchain/CURRENT/hirsel}
repo=${RAMSHOOT_RELEASE_REPO:-SamGalanakis/ramshoot}

if [[ $# != 1 || ( $1 == -* && $1 != --build-only ) ]]; then
    printf 'Usage: %s <release-tag | --build-only>\n' "$0" >&2
    exit 2
fi
tag=$1
HIRSEL=$(command -v -- "$HIRSEL")
bundle=ramshoot-linux-x86_64
target=x86_64-unknown-linux-gnu
mkdir -p target/releases
stage=$(mktemp -d "$PWD/target/releases/.stage.XXXXXX")
trap 'rm -rf -- "$stage"' EXIT

mkdir -p "$stage/libexec"
"$HIRSEL" build client_app --locked --release --target "$target" -o "$stage/libexec/ramshoot-game"
"$HIRSEL" build server_app --locked --release --target "$target" -o "$stage/ramshoot-server"

# DNS grants require the Hirsel resolver broker. Ship it so players need no toolchain.
install -m755 "$HIRSEL" "$stage/libexec/hirsel"
"${STRIP:-strip}" --strip-debug "$stage/libexec/hirsel"
"${CC:-cc}" -O2 -Wall -Wextra -Werror deploy/linux-client.c -o "$stage/ramshoot-client"
toolchain=$(dirname -- "$(realpath -- "$HIRSEL")")
if [[ -d "$toolchain/notices" ]]; then
    cp -a -- "$toolchain/notices" "$stage/libexec/notices"
else
    mkdir -p "$stage/libexec/notices"
    commit=$(jq -er '.commit' "$toolchain/hirsel-build.json")
    git -C "${HIRSEL_SOURCE:-/workspace/code/hirsellang}" archive "$commit" LICENSE NOTICES.md third-party |
        tar -x -C "$stage/libexec/notices"
fi
rm -f -- "$stage/libexec/ramshoot-game.hirsel-debug"

cat > "$stage/play-ramshoot.sh" <<'SH'
#!/bin/sh
set -eu
exec "$(dirname -- "$(realpath -- "$0")")/ramshoot-client" "$@"
SH
chmod +x "$stage/play-ramshoot.sh"

install -Dm644 assets/music.rsopus "$stage/assets/music.rsopus"
install -Dm644 assets/brand/icon-256.png "$stage/assets/brand/icon-256.png"
install -Dm644 assets/brand/ramshoot.desktop.example "$stage/assets/brand/ramshoot.desktop.example"
tar -czf "$stage/$bundle.tar.gz" -C "$stage" \
    ramshoot-client ramshoot-server play-ramshoot.sh assets libexec
(
    cd -- "$stage"
    sha256sum "$bundle.tar.gz" > SHA256SUMS.txt
)
mv -- "$stage/$bundle.tar.gz" "$stage/SHA256SUMS.txt" target/releases/
if [[ $tag == --build-only ]]; then
    exit 0
fi
assets=("target/releases/$bundle.tar.gz" target/releases/SHA256SUMS.txt)
if gh release view "$tag" --repo "$repo" >/dev/null 2>&1; then
    gh release upload "$tag" --repo "$repo" "${assets[@]}"
else
    gh release create "$tag" --repo "$repo" --target main --latest --title "$tag" "${assets[@]}"
fi
