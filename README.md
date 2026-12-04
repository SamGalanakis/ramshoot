<img src="assets/brand/horizontal-red.svg" alt="Ramshoot" width="520">

Ramshoot is a 254-player first-person shooter built around 120 Hz conquest and a destructible voxel battlefield. The game and simulation are written entirely in Hirsel.

**[Play Swiss Works in your browser](https://ramshoot.hirsel.ai/)** · [Download for Linux x86-64](https://github.com/hirsel-lang/ramshoot/releases/latest)

The browser demo runs the same voxel destruction and player movement code in a freestanding Hirsel WebAssembly module under 2.2 MB. Click the model to carve a hole, or choose **Walk around (WASD)** to explore at street level.

| Component | Specs |
| --- | --- |
| Linux desktop | Vulkan 1.3, Wayland and PipeWire |
| macOS backend | Metal 3, Cocoa and CoreAudio |
| Windowing and audio | Zero SDL3 dependencies |

See the [254-player benchmark](BENCH-254.md) for tick measurements and the [architecture](DESIGN.md) for implementation details.

## Play on Linux

Extract `ramshoot-linux-x86_64.tar.gz` from the release and run `./play-ramshoot.sh` inside the extracted directory. The launcher starts a local match with bots.

For an application menu entry, install [the launcher template](assets/brand/ramshoot.desktop.example) as `~/.local/share/applications/ramshoot.desktop` and set `Exec` to the full path of `play-ramshoot.sh`. Install [the 256 px icon](assets/brand/icon-256.png) as `~/.local/share/icons/hicolor/256x256/apps/ramshoot.png`.

## Build from source

Install the [Hirsel toolchain](https://hirsel.ai/) and run these commands from the repository root on Linux x86-64. The client needs a Wayland session and a Vulkan 1.3 driver.

```sh
HIRSEL=${HIRSEL:-hirsel}
mkdir -p target
"$HIRSEL" build client_app --locked --release --target x86_64-unknown-linux-gnu -o target/ramshoot-client
"$HIRSEL" build server_app --locked --release --target x86_64-unknown-linux-gnu -o target/ramshoot-server
./target/ramshoot-client --solo
```

To run a dedicated match and the local interactive homepage, start the server and open `http://127.0.0.1:8080/`. Join the match with the client from another terminal; `--connect` takes the lobby URL, mints a join ticket there and plays at the UDP endpoint the lobby returns.

```sh
./target/ramshoot-server --bind 127.0.0.1:27015 --http-bind 127.0.0.1:8080
```

```sh
./target/ramshoot-client --connect http://127.0.0.1:8080
```

Run `HIRSEL="$HIRSEL" python3 web_demo/build_web.py` with Binaryen 130 and Node to rebuild the WASM modules and embed them in the server. Pass `--embed-only` after edits to the poster or its assets.

On the Ramshoot build host, set `HIRSEL=/workspace/code/ramshoot-toolchain/CURRENT/hirsel`
to use the pinned toolchain. Run the tests from the repository root.

```sh
"$HIRSEL" test --workspace --locked --fixture assets=assets \
  --grant Foreign=hirsel.ai/gfx@1/gfx/Gfx \
  --grant Foreign=hirsel.ai/miniaudio@1/miniaudio/Audio
```
