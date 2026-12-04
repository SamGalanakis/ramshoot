#!/usr/bin/env bash
set -euo pipefail

if [[ $# != 3 ]]; then
    echo "Usage: $0 OUT MINIAUDIO_CHECKOUT OPUS_CHECKOUT" >&2
    exit 2
fi
root=$(cd -- "$(dirname -- "$0")/../.." && pwd)
out=$(realpath -m -- "$1")
miniaudio=$(realpath -- "$2")
opus=$(realpath -- "$3")
hirsel=${HIRSEL:-/workspace/code/ramshoot-toolchain/CURRENT/hirsel}
wasm_opt=${WASM_OPT:-wasm-opt}
[[ $(git -C "$miniaudio" rev-parse HEAD) == 7cbed541b118e4b12d048747e940bcc67d7e0d7a ]]
[[ $(git -C "$opus" rev-parse HEAD) == 23a74655559d297e97d2db5df2893212b5a3714f ]]

stage=$(mktemp -d)
trap 'rm -rf -- "$stage"' EXIT
cd "$root"
prefix=ramshoot.ai/client_audio@0/client_audio
"$hirsel" sdk ts client_audio --locked --target wasm32-unknown-unknown \
    --state "$prefix/BrowserAudio" \
    --entry "$prefix/browser_audio_open" \
    --entry "$prefix/browser_audio_observe" \
    --entry "$prefix/browser_audio_refill" \
    --entry "$prefix/browser_audio_block" -o "$stage/sdk"
"$wasm_opt" --enable-multivalue --enable-bulk-memory --enable-sign-ext --enable-simd \
    --enable-nontrapping-float-to-int -Oz \
    "$stage/sdk/compute.wasm" -o "$stage/compute.wasm"
# The SDK pins the complete binary, so keep its integrity check after optimization.
node --input-type=module - "$stage/sdk" "$stage/compute.wasm" "$opus/native/opus.wasm" <<'JS'
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const [sdk, mixedPath, opusPath] = process.argv.slice(2);
const maximum = 2_000_000;
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const original = readFileSync(join(sdk, 'compute.wasm'));
const optimized = readFileSync(mixedPath);
const opus = readFileSync(opusPath);
for (const [name, bytes] of [['compute.wasm', optimized], ['opus.wasm', opus]]) {
  if (bytes.length >= maximum) throw Error(`${name} has ${bytes.length} bytes, browser cap is < ${maximum}`);
  console.log(`${name} ${bytes.length} bytes sha256:${digest(bytes)}`);
}
const module = new WebAssembly.Module(optimized);
if (WebAssembly.Module.imports(module).length) throw Error('Ramshoot audio compute imports host calls');
if (WebAssembly.Module.customSections(module, 'hirsel.compute.v2').length !== 1)
  throw Error('Ramshoot audio compute descriptor is missing');
const index = join(sdk, 'index.js');
const source = readFileSync(index, 'utf8');
if (!source.includes(digest(original))) throw Error('Unrecognized SDK binary integrity pin');
writeFileSync(index, source.replaceAll(digest(original), digest(optimized)));
writeFileSync(join(sdk, 'compute.wasm'), optimized);
JS
mkdir -p "$stage/miniaudio" "$stage/opus" "$out"
git -C "$miniaudio" archive HEAD web/device.js web/worklet.js |
    tar -xf - --strip-components=1 -C "$stage/miniaudio"
git -C "$opus" archive HEAD web/contained.js web/opus.js |
    tar -xf - --strip-components=1 -C "$stage/opus"
git -C "$opus" show HEAD:native/opus.wasm > "$stage/opus/opus.wasm"
cp web_client/audio/audio.js "$stage/audio.js"
cp -R "$stage/"{audio.js,sdk,miniaudio,opus} "$out/"
