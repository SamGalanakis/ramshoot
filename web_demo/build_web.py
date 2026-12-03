"""Rebuild the web demo with Hirsel, Binaryen 130 (WASM_OPT), and Node."""
import argparse
import base64
import json
import os
import re
from pathlib import Path
import shutil
import subprocess
import tempfile
import zlib

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
BRAND = ROOT / "assets" / "brand"
HIRSEL = os.environ.get("HIRSEL", "/workspace/code/ramshoot-toolchain/CURRENT")
PACKAGES = ["conquest_map", "game_rules", "vehicles", "client_core", "client_audio", "client_render", "server"]
BRAND_ASSETS = [
    ("favicon.svg", "image/svg+xml", "favicon.svg"),
    ("favicon.ico", "image/x-icon", "favicon.ico"),
    ("apple-touch-icon.png", "image/png", "apple-touch-icon.png"),
    ("site.webmanifest", "application/manifest+json", "site.webmanifest"),
    ("android-chrome-192x192.png", "image/png", "android-chrome-192x192.png"),
    ("android-chrome-512x512.png", "image/png", "icon-512.png"),
    ("maskable-512x512.png", "image/png", "maskable-512x512.png"),
    ("social-og-light.png", "image/png", "social-og-light.png"),
]

def pure_sources(stage):
    # Compute v2 rejects transitive capability-bearing manifests even when an
    # export never calls their host functions. Stage the shared pure source.
    for package, files, deps in [
        ("client_render", ["rig_builder", "rig_catalog", "rig_pack", "rig_anim"], ["game_rules", "conquest_map", "math3d", "std", "client_core"]),
        ("client_core", ["interp"], ["math3d"]),
        ("client_audio", ["dsp", "sfx_synth", "acoustics", "mixer"], ["std", "math3d", "voxel", "game_rules", "conquest_map"]),
        ("server", ["protocol"], ["conquest_map", "voxel", "physics", "math3d", "std"]),
    ]:
        dest = stage / package
        source = (dest / "hirsel.hcfg").read_text()
        dependencies = []
        for dep in deps:
            pattern = rf'\("{dep}", (?:Path|Published|Toolchain)\((?:(?!authority:).)*authority: \[\]\)\)'
            match = re.search(pattern, source, re.S)
            if dep == "client_core":
                dependencies.append('("client_core", Path(package: "ramshoot.ai/client_core", major: 0, path: "../client_core", authority: []))')
                continue
            if not match:
                raise ValueError(f"{package}: missing pure dependency {dep}")
            dependencies.append(match[0])
        rows = [f'("{stem}.hirsel","{package}")' for stem in files]
        (dest / "hirsel.hcfg").write_text(f'''pkg_v1.Package(name:"ramshoot.ai/{package}",version:"0.1.0",min_hirsel:"0.4.4",
            charge:ChargeV1,sources:[{",".join(rows)}],dependencies:[{",".join(dependencies)}])''')
    def declarations(path, names):
        source = (ROOT / path).read_text()
        return "\n".join(re.search(r"^(?:pub )?(?:fn|type) " + name + r"\b.*?^}", source,
                                    re.M | re.S)[0] for name in names)

    (stage / "server/protocol.hirsel").write_text(declarations("server/protocol.hirsel",
        ["default_player_capsule", "player_gravity", "step_player_capsule"]))
    ray_limit = re.search(r"^pub const MAX_RAYCAST_DIST_M:.*$", (ROOT / "server/match_server.hirsel").read_text(), re.M)[0]
    with (stage / "server/protocol.hirsel").open("a") as out:
        out.write("\n" + ray_limit + "\n")
    (stage / "client_core/interp.hirsel").write_text(declarations("client_core/interp.hirsel", ["RubbleRender"]))
    mixer = declarations("client_audio/mixer.hirsel",
        ["alloc_zero_bytes", "write_f32_le", "read_f32_le", "default_reverb_env"])
    (stage / "client_audio/mixer.hirsel").write_text(mixer + (HERE / "audio_adapter.inc").read_text())
    anim = stage / "client_render/rig_anim.hirsel"
    source = anim.read_text()
    for name in ["remote_soldier_anim_sample", "remote_vehicle_anim_sample"]:
        source, count = re.subn(r"^pub fn " + name + r"\(.*?^}", "", source, flags=re.M | re.S)
        assert count == 1, name
    palette = declarations("client_render/chunk_pool.hirsel", ["rrggbbaa_to_gfx_rgba8",
        "pack_gfx_rgba8", "gfx_warm_concrete", "gfx_signal_red", "gfx_cobalt_blue",
        "gfx_enamel_green", "gfx_safety_ochre", "gfx_terracotta", "gfx_ink_slate", "material_gfx_rgba8"])
    anim.write_text(source + palette + "\n" + declarations("client_render/scene_instances.hirsel", ["pack_glyph_and_flags", "soldier_primary_rgba8", "soldier_accent_rgba8"]))
    # The native FX preparer observes network/audio rings and writes GPU scene buffers.
    # Run its particle and light emitter against the WASM world's occupancy instead.
    fx = (ROOT / "client_app/fx.hirsel").read_text().split("fn fx_prepare(")[0]
    fx = fx.replace("server.EXPLOSION_TANK_HE", "vehicles.WPN_TANK_HE")
    fx = fx.replace("client_render.ChunkPagePool", "voxel.World").replace(
        "client_render.pool_l0_is_solid", "voxel.world_is_solid")
    with (stage / "web_demo/demo.hirsel").open("a") as out:
        out.write("\n" + fx)


def build(update_lock):
    # Path dependencies must all be declared workspace members on 3afc8843.
    with tempfile.TemporaryDirectory(prefix="ramshoot-web-") as directory:
        stage = Path(directory)
        for package in PACKAGES + ["web_demo"]:
            dest = stage / package
            dest.mkdir()
            for source in (ROOT / package).iterdir():
                if source.suffix in (".hcfg", ".hirsel"):
                    shutil.copyfile(source, dest / source.name)
        pure_sources(stage)
        members = ", ".join(f'"{p}"' for p in PACKAGES + ["web_demo"])
        (stage / "hirsel.hcfg").write_text(f"pkg_v1.Workspace(members: [{members}])\n")
        if update_lock:
            subprocess.run([HIRSEL, "lock", "."], cwd=stage, check=True)
            shutil.copyfile(stage / "hirsel.lock", HERE / "hirsel.lock")
        else:
            shutil.copyfile(HERE / "hirsel.lock", stage / "hirsel.lock")

        def compile_module(name):
            raw = stage / "unoptimized.wasm"
            output = stage / name
            subprocess.run([HIRSEL, "build", "web_demo", "--locked", "--target",
                            "wasm32-unknown-unknown", "-o", str(raw)], cwd=stage, check=True)
            # Restrict Binaryen to stable browser features. Keep the compute descriptor intact.
            optimizer = os.environ.get("WASM_OPT", "wasm-opt")
            features = ["--enable-multivalue", "--enable-bulk-memory", "--enable-sign-ext",
                        "--enable-simd", "--enable-nontrapping-float-to-int"]
            passes = ["-Oz", "--merge-similar-functions", "--outlining", "-Oz"]
            subprocess.run([optimizer, *features, *passes, str(raw), "-o", str(output)], check=True)
            if name == "ramshoot_demo.wasm":
                # Reloop the size-optimized module to fold the compiler's nested branches.
                subprocess.run([optimizer, *features, "--flatten", "--rereloop", *passes,
                                str(output), "-o", str(output)], check=True)
                # Fold repeated checked loads exposed by the relooped simulation.
                subprocess.run([optimizer, *features, "--flatten", "--rereloop", "--local-cse",
                                "--simplify-locals", *passes[1:], *passes[1:],
                                str(output), "-o", str(output)], check=True)
            subprocess.run(["node", "-e", """
                const module = new WebAssembly.Module(require('node:fs').readFileSync(process.argv[1]));
                if (WebAssembly.Module.imports(module).length) throw Error('unexpected host imports');
                if (!WebAssembly.Module.customSections(module, 'hirsel.compute.v2').length)
                    throw Error('missing Hirsel compute descriptor');
            """, str(output)], check=True)
            if output.stat().st_size >= 2_000_000:
                raise ValueError(f"{name} ({output.stat().st_size} bytes) exceeds the 2 MB browser asset budget")

        compile_module("ramshoot_demo.wasm")
        manifest = stage / "web_demo/hirsel.hcfg"
        config = manifest.read_text().replace('"web_demo.Demo"', '"web_demo.Rigs"')
        config = re.sub(r"compute_exports: Some\(\[.*?\]\)",
                        'compute_exports: Some(["web_demo.init_rigs","web_demo.geometry","web_demo.actors","web_demo.sound"])',
                        config, flags=re.S)
        manifest.write_text(config.replace("memory_pages: 2048u32", "memory_pages: 512u32"))
        compile_module("rigs.wasm")
        for name in ["ramshoot_demo.wasm", "rigs.wasm"]:
            shutil.copyfile(stage / name, HERE / name)


def hirsel_blob(data):
    encoded = base64.b64encode(zlib.compress(data, 9)).decode()
    return f'inflate_web_asset("{encoded}", {len(data)}u64)'


def embed():
    mark = (BRAND / "mark-red.svg").read_text().strip().replace("<svg ", '<svg aria-hidden="true" ', 1)
    html = (HERE / "poster.html").read_text().replace("@BRAND_MARK@", mark)
    before, mid = html.split("@LINUX@")
    mid, after = mid.split("@CHECKSUM@")
    output = ["// Generated by web_demo/build_web.py from the browser assets.",
              "fn build_poster(base: String) -> Bytes {",
              f"    let mut html = string.with_capacity({len(html.encode()) + 512}u64)"]
    for part, asset in [(before, "LINUX_ARCHIVE"), (mid, '"SHA256SUMS.txt"'), (after, None)]:
        literal = json.dumps(part, ensure_ascii=False)
        output.append(f"    string.push(mut html, {literal})")
        if asset:
            output.append(f"    append_release_link(mut html, base, {asset})")
    output.extend(["    string.into_bytes(take html)", "}"])
    javascript = b"\n".join((HERE / name).read_bytes() for name in
                             ["shaders.js", "renderer.js", "arena.js", "app.js"])
    for name, data in [("web_script", javascript), ("web_wasm", (HERE / "ramshoot_demo.wasm").read_bytes())]:
        output.extend(["", f"fn {name}() -> Bytes {{", f"    {hirsel_blob(data)}", "}"])
    output.extend(["", "fn web_brand_assets() -> List[BrandAsset] {", "    ["])
    for name, mime, filename in BRAND_ASSETS:
        body = hirsel_blob((BRAND / filename).read_bytes())
        output.append(f'        BrandAsset(name: "{name}", mime: b"{mime}", body: arc.new({body})),')
    for name, mime in [("theme.ogg", "audio/ogg"), ("rigs.wasm", "application/wasm"),
                       ("simulation.js", "application/javascript")]:
        data = (HERE / name).read_bytes()
        if name == "simulation.js":
            data = (HERE / "engine.js").read_bytes() + b"\n" + data
        body = hirsel_blob(data)
        output.append(f'        BrandAsset(name: "{name}", mime: b"{mime}", body: arc.new({body})),')
    output.extend(["    ]", "}"])
    target = ROOT / "server_app/web_assets.hirsel"
    target.write_text("\n".join(output) + "\n")
    subprocess.run([HIRSEL, "fmt", str(target)], check=True)

if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--update-lock", action="store_true")
    parser.add_argument("--embed-only", action="store_true")
    args = parser.parse_args()
    if not args.embed_only:
        build(args.update_lock)
    embed()
