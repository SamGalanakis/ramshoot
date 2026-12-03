#!/usr/bin/env bash
set -euo pipefail

cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.."
HIRSEL=${HIRSEL:-/workspace/code/ramshoot-toolchain/CURRENT}
repo=${RAMSHOOT_RELEASE_REPO:-SamGalanakis/ramshoot}

if [[ $# != 1 || $1 == -* ]]; then
    printf 'Usage: %s <release-tag>\n' "$0" >&2
    exit 2
fi
tag=$1
bundle=ramshoot-linux-x86_64
target=x86_64-unknown-linux-gnu
mkdir -p target/releases
stage=$(mktemp -d "$PWD/target/releases/.stage.XXXXXX")
trap 'rm -rf -- "$stage"' EXIT

"$HIRSEL" build client_app --locked --release --target "$target" -o "$stage/ramshoot-client"
"$HIRSEL" build server_app --locked --release --target "$target" -o "$stage/ramshoot-server"

cat > "$stage/play-ramshoot.sh" <<'SH'
#!/bin/sh
set -eu
cd -- "$(dirname -- "$0")"
if [ "$#" -eq 0 ]; then
    set -- --solo
fi
exec ./ramshoot-client "$@"
SH
chmod +x "$stage/play-ramshoot.sh"

tar -czf "$stage/$bundle.tar.gz" -C "$stage" ramshoot-client ramshoot-server play-ramshoot.sh
(
    cd -- "$stage"
    sha256sum "$bundle.tar.gz" > SHA256SUMS.txt
)
mv -- "$stage/$bundle.tar.gz" "$stage/SHA256SUMS.txt" target/releases/
assets=("target/releases/$bundle.tar.gz" target/releases/SHA256SUMS.txt)
if gh release view "$tag" --repo "$repo" >/dev/null 2>&1; then
    gh release upload "$tag" --repo "$repo" "${assets[@]}"
else
    gh release create "$tag" --repo "$repo" --verify-tag --title "$tag" "${assets[@]}"
fi
