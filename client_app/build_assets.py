"""Compile Ramshoot Slang game shaders, pin upstream gfx cull/UI shaders, and build the 1024x256 R8 SDF atlas."""

from argparse import ArgumentParser
from base64 import b64encode
from hashlib import sha256
import os
from pathlib import Path
import shutil
from struct import pack
from subprocess import STDOUT, check_call, check_output
import sys
import tempfile
import zlib

PIN = "7ee1794242921aee17b813844901efd8a69e237b"

UPSTREAM_STAGES = {
    "voxel_cull": "cs_voxel_cull",
    "ui_vs": "vs_ui",
}

GAME_STAGES = {
    "sky_vs": ("sky.slang", "vertex", "vs_sky"),
    "sky_fs": ("sky.slang", "fragment", "fs_sky"),
    "clouds_vs": ("clouds.slang", "vertex", "vs_clouds"),
    "clouds_fs": ("clouds.slang", "fragment", "fs_clouds"),
    "voxel_sun_vs": ("voxel_game.slang", "vertex", "vs_voxel_sun"),
    "sun_depth_fs": ("voxel_game.slang", "fragment", "fs_sun_depth"),
    "voxel_main_vs": ("voxel_game.slang", "vertex", "vs_voxel_main"),
    "voxel_main_fs": ("voxel_game.slang", "fragment", "fs_voxel_main"),
    "mesh_sun_vs": ("mesh_game.slang", "vertex", "vs_mesh_sun"),
    "mesh_main_vs": ("mesh_game.slang", "vertex", "vs_mesh_main"),
    "mesh_main_fs": ("mesh_game.slang", "fragment", "fs_mesh_main"),
    "water_vs": ("water.slang", "vertex", "vs_water"),
    "water_fs": ("water.slang", "fragment", "fs_water"),
    "ui_srgb_fs": ("ui_srgb.slang", "fragment", "fs_ui_srgb"),
}

# Crisp geometric 7x9 Industrial Works Swiss-grotesk glyph bitmaps.
GLYPHS_7X9 = {
    "0": (
        "0111110",
        "1100011",
        "1100011",
        "1100011",
        "1100011",
        "1100011",
        "1100011",
        "1100011",
        "0111110",
    ),
    "1": (
        "0011100",
        "0111100",
        "1101100",
        "0001100",
        "0001100",
        "0001100",
        "0001100",
        "0001100",
        "1111111",
    ),
    "2": (
        "0111110",
        "1100011",
        "0000011",
        "0000110",
        "0011100",
        "0110000",
        "1100000",
        "1100011",
        "1111111",
    ),
    "3": (
        "0111110",
        "1100011",
        "0000011",
        "0000011",
        "0011110",
        "0000011",
        "0000011",
        "1100011",
        "0111110",
    ),
    "4": (
        "0001110",
        "0011110",
        "0110110",
        "1100110",
        "1100110",
        "1111111",
        "0000110",
        "0000110",
        "0000110",
    ),
    "5": (
        "1111111",
        "1100000",
        "1100000",
        "1111110",
        "0000011",
        "0000011",
        "0000011",
        "1100011",
        "0111110",
    ),
    "6": (
        "0111110",
        "1100011",
        "1100000",
        "1111110",
        "1100011",
        "1100011",
        "1100011",
        "1100011",
        "0111110",
    ),
    "7": (
        "1111111",
        "1100011",
        "0000011",
        "0000110",
        "0001100",
        "0011000",
        "0011000",
        "0011000",
        "0011000",
    ),
    "8": (
        "0111110",
        "1100011",
        "1100011",
        "1100011",
        "0111110",
        "1100011",
        "1100011",
        "1100011",
        "0111110",
    ),
    "9": (
        "0111110",
        "1100011",
        "1100011",
        "1100011",
        "0111111",
        "0000011",
        "0000011",
        "1100011",
        "0111110",
    ),
    "A": (
        "0011100",
        "0110110",
        "1100011",
        "1100011",
        "1111111",
        "1100011",
        "1100011",
        "1100011",
        "1100011",
    ),
    "B": (
        "1111110",
        "1100011",
        "1100011",
        "1100011",
        "1111110",
        "1100011",
        "1100011",
        "1100011",
        "1111110",
    ),
    "E": (
        "1111111",
        "1100000",
        "1100000",
        "1100000",
        "1111110",
        "1100000",
        "1100000",
        "1100000",
        "1111111",
    ),
    "K": (
        "1100011",
        "1100110",
        "1101100",
        "1111000",
        "1111000",
        "1101100",
        "1100110",
        "1100011",
        "1100011",
    ),
    "N": (
        "1100011",
        "1110011",
        "1111011",
        "1101111",
        "1100111",
        "1100011",
        "1100011",
        "1100011",
        "1100011",
    ),
    "R": (
        "1111110",
        "1100011",
        "1100011",
        "1100011",
        "1111110",
        "1101100",
        "1100110",
        "1100011",
        "1100011",
    ),
    "S": (
        "0111110",
        "1100011",
        "1100000",
        "1100000",
        "0111110",
        "0000011",
        "0000011",
        "1100011",
        "0111110",
    ),
    "W": (
        "1100011",
        "1100011",
        "1100011",
        "1100011",
        "1101011",
        "1101011",
        "1111111",
        "1110111",
        "1100011",
    ),
    "-": (
        "0000000",
        "0000000",
        "0000000",
        "0000000",
        "1111110",
        "1111110",
        "0000000",
        "0000000",
        "0000000",
    ),
    "°": (
        "0111000",
        "1101100",
        "1101100",
        "0111000",
        "0000000",
        "0000000",
        "0000000",
        "0000000",
        "0000000",
    ),
    " ": (
        "0000000",
        "0000000",
        "0000000",
        "0000000",
        "0000000",
        "0000000",
        "0000000",
        "0000000",
        "0000000",
    ),
}


def compute_sdf_tile(mask: list[list[bool]], sdf_range: float = 8.0) -> list[list[int]]:
    """Exact 2D Euclidean signed distance transform (Meijster O(W*H) algorithm)."""
    h = len(mask)
    w = len(mask[0])
    inf = 1e9

    def edt_1d(f: list[float]) -> list[float]:
        n = len(f)
        v = [0] * n
        z = [0.0] * (n + 1)
        k = 0
        v[0] = 0
        z[0] = -inf
        z[1] = inf
        for q in range(1, n):
            while True:
                r = v[k]
                s = ((f[q] + q * q) - (f[r] + r * r)) / (2.0 * (q - r))
                if s <= z[k]:
                    k -= 1
                else:
                    break
            k += 1
            v[k] = q
            z[k] = s
            z[k + 1] = inf
        out = [0.0] * n
        k = 0
        for q in range(n):
            while z[k + 1] < q:
                k += 1
            d = q - v[k]
            out[q] = d * d + f[v[k]]
        return out

    def edt_2d(target_val: bool) -> list[list[float]]:
        g = [[0.0 if mask[y][x] == target_val else inf for x in range(w)] for y in range(h)]
        # Transform along columns
        for x in range(w):
            col = [g[y][x] for y in range(h)]
            t = edt_1d(col)
            for y in range(h):
                g[y][x] = t[y]
        # Transform along rows
        for y in range(h):
            g[y] = edt_1d(g[y])
        return g

    dist_to_out = edt_2d(False)
    dist_to_in = edt_2d(True)
    out = [[0] * w for _ in range(h)]
    for y in range(h):
        for x in range(w):
            if mask[y][x]:
                d = (dist_to_out[y][x] ** 0.5) - 0.5
                sd = max(d, 0.0)
            else:
                d = (dist_to_in[y][x] ** 0.5) - 0.5
                sd = -max(d, 0.0)
            val = round(128.0 + (sd / sdf_range) * 127.0)
            out[y][x] = max(0, min(255, val))
    return out


def draw_text_into_mask(
    mask: list[list[bool]],
    text: str,
    x0: int,
    y0: int,
    scale_x: int,
    scale_y: int,
    gap: int,
) -> None:
    h = len(mask)
    w = len(mask[0])
    cursor_x = x0
    for ch in text:
        bmp = GLYPHS_7X9[ch]
        for gy in range(9):
            row = bmp[gy]
            for gx in range(7):
                if row[gx] == "1":
                    px0 = cursor_x + gx * scale_x
                    py0 = y0 + gy * scale_y
                    for dy in range(scale_y):
                        yy = py0 + dy
                        if 0 <= yy < h:
                            for dx in range(scale_x):
                                xx = px0 + dx
                                if 0 <= xx < w:
                                    mask[yy][xx] = True
        cursor_x += 7 * scale_x + gap


def render_centered_line(
    mask: list[list[bool]], text: str, y0: int, scale_x: int, scale_y: int, gap: int
) -> None:
    total_w = len(text) * (7 * scale_x) + max(0, len(text) - 1) * gap
    x0 = (len(mask[0]) - total_w) // 2
    draw_text_into_mask(mask, text, x0, y0, scale_x, scale_y, gap)


def build_sdf_atlas_1024x256() -> bytes:
    """Build the 1024x256 R8 SDF atlas with 8-texel range and >=10-texel clear gutters."""
    atlas_w, atlas_h = 1024, 256
    atlas = bytearray(atlas_w * atlas_h)

    def blit_tile(tile_sdf: list[list[int]], dst_x: int, dst_y: int) -> None:
        th = len(tile_sdf)
        tw = len(tile_sdf[0])
        for y in range(th):
            base = (dst_y + y) * atlas_w + dst_x
            atlas[base : base + tw] = bytes(tile_sdf[y])

    # Row 0: 8 tiles of 128x128: A3, B2, R-17, S-6, WERK N°4, chevron, hazard, spare.
    # Tile 0: A3 (gutter >= 14 px)
    m = [[False] * 128 for _ in range(128)]
    render_centered_line(m, "A3", y0=23, scale_x=6, scale_y=9, gap=10)
    blit_tile(compute_sdf_tile(m), 0, 0)

    # Tile 1: B-2
    m = [[False] * 128 for _ in range(128)]
    render_centered_line(m, "B-2", y0=28, scale_x=4, scale_y=8, gap=6)
    blit_tile(compute_sdf_tile(m), 128, 0)

    # Tile 2: R-17 (hyphenated per spec)
    m = [[False] * 128 for _ in range(128)]
    render_centered_line(m, "R-17", y0=28, scale_x=3, scale_y=8, gap=4)
    blit_tile(compute_sdf_tile(m), 256, 0)

    # Tile 3: S-6
    m = [[False] * 128 for _ in range(128)]
    render_centered_line(m, "S-6", y0=28, scale_x=4, scale_y=8, gap=6)
    blit_tile(compute_sdf_tile(m), 384, 0)

    # Tile 4: WERK / N°4 on two lines (gutter >= 12 px)
    m = [[False] * 128 for _ in range(128)]
    render_centered_line(m, "WERK", y0=18, scale_x=3, scale_y=4, gap=4)
    render_centered_line(m, "N°4", y0=66, scale_x=4, scale_y=5, gap=4)
    blit_tile(compute_sdf_tile(m), 512, 0)

    # Tile 5: bold double industrial chevron
    m = [[False] * 128 for _ in range(128)]
    for y in range(16, 112):
        for x in range(18, 110):
            dx = abs(x - 64)
            y_curve1 = 26 + (dx * 3) // 4
            y_curve2 = 58 + (dx * 3) // 4
            if (y_curve1 <= y < y_curve1 + 18) or (y_curve2 <= y < y_curve2 + 18):
                m[y][x] = True
    blit_tile(compute_sdf_tile(m), 640, 0)

    # Tile 6: industrial diagonal hazard band
    m = [[False] * 128 for _ in range(128)]
    for y in range(28, 100):
        for x in range(14, 114):
            if ((x + y) % 32) < 16:
                m[y][x] = True
    blit_tile(compute_sdf_tile(m), 768, 0)

    # Tile 7: spare (left clear = 0)

    # Row 1: digits 0-9 in ten 64x96 padded cells at (64*d, 144) for Wave B3 backplates.
    for d in range(10):
        m = [[False] * 64 for _ in range(96)]
        render_centered_line(m, str(d), y0=12, scale_x=6, scale_y=8, gap=0)
        blit_tile(compute_sdf_tile(m), 64 * d, 144)

    return bytes(atlas)


def build_static_meshes() -> tuple[bytes, bytes]:
    vertices = []
    indices = []

    def triangle(face, normal):
        for p in face:
            indices.append(len(vertices))
            vertices.append((*p, *normal))

    def box(lo, hi):
        for axis in range(3):
            j, k = (axis + 1) % 3, (axis + 2) % 3
            for sign in (-1, 1):
                normal = [0, 0, 0]
                normal[axis] = sign
                points = []
                for u, v in [(0, 0), (1, 0), (1, 1), (0, 1)]:
                    point = list(lo)
                    point[axis] = (lo if sign < 0 else hi)[axis]
                    point[j] = (hi if u else lo)[j]
                    point[k] = (hi if v else lo)[k]
                    points.append(point)
                if sign < 0:
                    points.reverse()
                triangle(points[:3], normal)
                triangle((points[0], points[2], points[3]), normal)

    def head():
        for dx in (-1, 1):
            for dy in (-1, 1):
                for dz in (-1, 1):
                    face = [(dx * 0.27, 0.66, 0), (0, 0.66 + dy * 0.30, 0), (0, 0.66, dz * 0.26)]
                    if dx * dy * dz < 0:
                        face.reverse()
                    triangle(face, (dx * 0.57735, dy * 0.57735, dz * 0.57735))

    box((-0.34, -0.03, -0.21), (0.34, 0.52, 0.21))
    box((-0.23, -0.88, -0.18), (0.23, -0.03, 0.18))
    head()
    assert len(indices) == 96
    box((-0.5, -0.4, -0.38), (0.5, 0.2, 0.38))
    box((-0.32, 0.2, -0.26), (0.25, 0.42, 0.26))
    box((-0.45, -0.5, -0.5), (0.45, -0.16, -0.37))
    box((-0.45, -0.5, 0.37), (0.45, -0.16, 0.5))
    assert len(indices) == 96 + 144
    box((-0.5, -0.5, -0.5), (0.5, 0.5, 0.5))
    box((-0.50, -0.23, -0.26), (0.31, 0.28, 0.26))
    box((0.31, -0.08, -0.09), (0.70, 0.10, 0.09))
    assert len(indices) == 96 + 144 + 36 + 72
    return b"".join(pack("<6f", *v) for v in vertices), pack("<" + "H" * len(indices), *indices)


def resolve_slangc(explicit: str | None) -> str:
    if explicit:
        return explicit
    env = os.environ.get("SLANGC")
    if env:
        return env
    found = shutil.which("slangc")
    if found:
        return found
    raise SystemExit("error: slangc not found (pass --slangc or set SLANGC)")


def main() -> None:
    parser = ArgumentParser(description="Compile Ramshoot Slang shaders and embed Industrial Works assets.")
    parser.add_argument("gfx_checkout", type=Path)
    parser.add_argument("--slangc", type=str, default=None)
    parser.add_argument("--metal-library", type=Path)
    args = parser.parse_args()

    slangc = resolve_slangc(args.slangc)
    slang_ver = check_output([slangc, "-v"], stderr=STDOUT, text=True).strip()
    shader_dir = Path(__file__).with_name("shaders")
    gfx_shader_dir = args.gfx_checkout / "shaders"

    blobs: dict[str, bytes] = {}
    entries: dict[str, str] = {}
    digests: list[str] = []

    for stage, entry in UPSTREAM_STAGES.items():
        spv = check_output(["git", "-C", str(args.gfx_checkout), "show", f"{PIN}:shaders/out/{stage}.spv"])
        blobs[f"shader_{stage}"] = spv
        entries[f"shader_{stage}"] = entry
        digests.append(f"//   upstream {stage} ({entry}): sha256:{sha256(spv).hexdigest()}")

    with tempfile.TemporaryDirectory(prefix="ramshoot-shaders-") as tmp:
        tmp_path = Path(tmp)
        metal_out_dir = tmp_path / "out"
        metal_out_dir.mkdir()
        for stage in UPSTREAM_STAGES:
            msl = check_output(["git", "-C", str(args.gfx_checkout), "show", f"{PIN}:shaders/out/{stage}.metal"])
            (metal_out_dir / f"{stage}.metal").write_bytes(msl)
        # Compile imports from the same commit as the prebuilt cull and UI shaders.
        common = check_output(["git", "-C", str(args.gfx_checkout), "show", f"{PIN}:shaders/common.slang"])
        (tmp_path / "common.slang").write_bytes(common)
        digests.append(f"//   upstream common.slang: sha256:{sha256(common).hexdigest()}")
        # Copy slang sources into tmp_path so check_metal_rules.py checks both .slang and out/*.metal.
        for sf in sorted(shader_dir.glob("*.slang")):
            shutil.copy2(sf, tmp_path / sf.name)
            digests.append(f"//   source {sf.name}: sha256:{sha256(sf.read_bytes()).hexdigest()}")

        for stage, (src_name, stage_kind, entry) in GAME_STAGES.items():
            src_file = shader_dir / src_name
            spv_path = tmp_path / f"{stage}.spv"
            metal_path = metal_out_dir / f"{stage}.metal"
            check_call([
                slangc, str(src_file),
                "-I", str(shader_dir),
                "-I", str(tmp_path),
                "-stage", stage_kind,
                "-entry", entry,
                "-target", "spirv",
                "-profile", "spirv_1_6",
                "-fvk-use-scalar-layout",
                "-fvk-use-entrypoint-name",
                "-matrix-layout-column-major",
                "-O3",
                "-line-directive-mode", "none",
                "-o", str(spv_path),
            ])
            check_call([
                slangc, str(src_file),
                "-I", str(shader_dir),
                "-I", str(tmp_path),
                "-stage", stage_kind,
                "-entry", entry,
                "-target", "metal",
                "-matrix-layout-column-major",
                "-O3",
                "-line-directive-mode", "none",
                "-o", str(metal_path),
            ])
            spv = spv_path.read_bytes()
            blobs[f"shader_{stage}"] = spv
            entries[f"shader_{stage}"] = entry
            digests.append(f"//   game {stage} ({entry}): sha256:{sha256(spv).hexdigest()}")

        checker = gfx_shader_dir / "check_metal_rules.py"
        if checker.is_file():
            check_call([sys.executable, str(checker), str(tmp_path)])

        metallib = args.metal_library.read_bytes() if args.metal_library else None
        if metallib is None and sys.platform == "darwin":
            objects = []
            for source in sorted(metal_out_dir.glob("*.metal")):
                obj = source.with_suffix(".air")
                check_call(["xcrun", "-sdk", "macosx", "metal", "-std=metal3.1", "-O2", "-c", source, "-o", obj])
                objects.append(obj)
            library = tmp_path / "ramshoot.metallib"
            check_call(["xcrun", "-sdk", "macosx", "metallib", *objects, "-o", library])
            metallib = library.read_bytes()

    if metallib is not None and not metallib.startswith(b"MTLB"):
        parser.error("--metal-library must be a precompiled Metal library")

    mesh_v, mesh_i = build_static_meshes()
    blobs["mesh_vertex_bytes"] = mesh_v
    blobs["mesh_index_bytes"] = mesh_i

    atlas_raw = build_sdf_atlas_1024x256()
    assert len(atlas_raw) == 1024 * 256
    atlas_zlib = zlib.compress(atlas_raw, level=9)
    digests.append(
        f"//   sdf_atlas_1024x256_r8: raw=262144 zlib={len(atlas_zlib)} sha256:{sha256(atlas_raw).hexdigest()}"
    )

    out_path = Path(__file__).with_name("assets.hirsel")
    with out_path.open("w") as f:
        f.write(f"// Generated by build_assets.py. Upstream gfx@{PIN[:8]}, slangc {slang_ver}.\n")
        for line in digests:
            f.write(line + "\n")
        f.write("pub const STENCIL_ATLAS_WIDTH: u32 = 1024u32\n\n")
        f.write("pub const STENCIL_ATLAS_HEIGHT: u32 = 256u32\n\n")
        f.write("fn metal_library() -> Option[Bytes] {\n")
        if metallib is None:
            f.write("    None\n")
        else:
            f.write(f'    Some(decode_asset("{b64encode(metallib).decode()}"))\n')
        f.write("}\n\n")
        for name, blob in blobs.items():
            entry = entries.get(name)
            params = "metal: bool" if entry else ""
            f.write(f"fn {name}({params}) -> Bytes {{\n")
            if entry:
                f.write(f'    if metal {{\n        return b"{entry}"\n    }}\n')
            f.write(f'    decode_asset(\n        "{b64encode(blob).decode()}")\n')
            f.write("}\n\n")
        f.write("fn stencil_atlas_bytes() -> Bytes {\n")
        f.write(f'    let compressed = decode_asset(\n        "{b64encode(atlas_zlib).decode()}")\n')
        f.write("    let mut decoded: Bytes = list.with_capacity(262144u64)\n")
        f.write("    if let Error(_) = std.flate.decode(mut decoded, Zlib, compressed, 262144u64) {\n")
        f.write('        fail("invalid embedded stencil atlas")\n    }\n')
        f.write("    take decoded\n")
        f.write("}\n\n")
        f.write("""fn decode_asset(text: String) -> Bytes {
    let source = string.as_bytes(text)
    let mut decoded: Bytes = list.with_capacity(list.len(source) * 3u64 / 4u64)
    assert(std.base64.decode(mut decoded, source))
    take decoded
}
""")
    print(f"Wrote {out_path} ({out_path.stat().st_size} bytes)")


if __name__ == "__main__":
    main()
