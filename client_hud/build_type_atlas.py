#!/usr/bin/env python3
"""Builds client_hud/type_atlas.hirsel: Inter 4.1 Medium and Bold as one single-channel SDF atlas.

Run from the repository root:

    uv run --no-project --python 3.12 --with freetype-py==2.5.1 --with uharfbuzz==0.51.6 \
        --with numpy==2.1.3 --with scipy==1.14.1 python3 client_hud/build_type_atlas.py

The font release is fetched once into ~/.cache/ramshoot-fonts and verified against its pinned
sha256. Digits use Inter's tabular forms (`tnum`), so every figure has one advance. Kerning comes
from shaping each pair with HarfBuzz and recording the difference from the plain advances, eased
where it would bring two glyphs' ink on one row within `MIN_INK_GAP_EM` (Inter's `ft`, `ff`, `tf`
crossbars), which SDF edges at large UI scales fuse into one shape.
"""
from __future__ import annotations

import hashlib
import io
import struct
import sys
import urllib.request
import zipfile
import zlib
from base64 import b64encode
from pathlib import Path

import freetype
import numpy as np
import uharfbuzz as hb
from scipy.ndimage import distance_transform_edt

INTER_URL = "https://github.com/rsms/inter/releases/download/v4.1/Inter-4.1.zip"
INTER_SHA256 = "9883fdd4a49d4fb66bd8177ba6625ef9a64aa45899767dde3d36aa425756b11e"
WEIGHTS = (("medium", "extras/ttf/Inter-Medium.ttf"), ("bold", "extras/ttf/Inter-Bold.ttf"))

EM_PX = 48  # atlas raster size of one em
SPREAD = 12  # full distance range in atlas texels: the 0..1 ramp spans +-6 texels around the edge
OVERSAMPLE = 8
ATLAS_W = 1024
EXTRA = "·–—×°…←→↑↓"
CODEPOINTS = sorted({c for c in range(0x20, 0x7F)} | {ord(c) for c in EXTRA})
FEATURES = {"tnum": True, "kern": True}
# Closest a kerned pair may bring two glyphs' ink on one row: 1 px at the 15 px body at 240 % UI.
MIN_INK_GAP_EM = 0.03


def fetch_release() -> zipfile.ZipFile:
    cache = Path.home() / ".cache" / "ramshoot-fonts" / "Inter-4.1.zip"
    if not cache.exists():
        cache.parent.mkdir(parents=True, exist_ok=True)
        with urllib.request.urlopen(INTER_URL) as r:
            cache.write_bytes(r.read())
    data = cache.read_bytes()
    digest = hashlib.sha256(data).hexdigest()
    if digest != INTER_SHA256:
        sys.exit(f"Inter release sha256 {digest} does not match the pinned {INTER_SHA256}")
    return zipfile.ZipFile(io.BytesIO(data))


def shaped(font: hb.Font, text: str) -> tuple[list[int], list[int]]:
    buf = hb.Buffer()
    buf.add_str(text)
    buf.guess_segment_properties()
    hb.shape(font, buf, FEATURES)
    return [i.codepoint for i in buf.glyph_infos], [p.x_advance for p in buf.glyph_positions]


def sdf_tile(bitmap: np.ndarray) -> np.ndarray:
    """Oversampled coverage -> SDF texels at EM_PX scale, edge at 0.5, SPREAD texels full range."""
    inside = bitmap >= 128
    d_out = distance_transform_edt(~inside)
    d_in = distance_transform_edt(inside)
    signed = (d_in - d_out) / OVERSAMPLE  # texels at atlas scale, positive inside
    h, w = signed.shape
    signed = signed[: h - h % OVERSAMPLE, : w - w % OVERSAMPLE]
    # Sample at texel centres of the downsampled grid.
    o = OVERSAMPLE // 2
    sampled = signed[o::OVERSAMPLE, o::OVERSAMPLE]
    return np.clip(np.round((0.5 + sampled / SPREAD) * 255.0), 0, 255).astype(np.uint8)


def build_weight(blob: bytes):
    face = freetype.Face(io.BytesIO(blob))
    upem = face.units_per_EM
    hb_face = hb.Face(blob)
    hb_font = hb.Font(hb_face)
    hb_font.scale = (upem, upem)
    pad = SPREAD // 2 + 1
    big = EM_PX * OVERSAMPLE
    face.set_pixel_sizes(0, big)
    glyphs = []
    advance_units = {}
    rows = {}  # cp -> {row above baseline (big px): (first ink column, last ink column) from pen}
    for cp in CODEPOINTS:
        gids, advs = shaped(hb_font, chr(cp))
        assert len(gids) == 1, chr(cp)
        gid, adv = gids[0], advs[0]
        advance_units[cp] = adv
        face.load_glyph(gid, freetype.FT_LOAD_RENDER | freetype.FT_LOAD_NO_HINTING)
        g = face.glyph
        bm = g.bitmap
        if bm.width == 0 or bm.rows == 0:
            glyphs.append((cp, None, 0, 0, adv / upem))
            continue
        cov = np.array(bm.buffer, dtype=np.uint8).reshape(bm.rows, bm.pitch)[:, : bm.width]
        ink_rows = {}
        for r in range(cov.shape[0]):
            cols = np.nonzero(cov[r] >= 128)[0]
            if len(cols):
                ink_rows[g.bitmap_top - r] = (g.bitmap_left + int(cols[0]),
                                              g.bitmap_left + int(cols[-1]) + 1)
        rows[cp] = ink_rows
        # Align the raster origin to whole atlas texels so the downsampled grid stays on the pen.
        left_big, top_big = g.bitmap_left, g.bitmap_top
        lx = left_big % OVERSAMPLE
        ty = (-top_big) % OVERSAMPLE
        margin = pad * OVERSAMPLE
        canvas = np.zeros((cov.shape[0] + ty + 2 * margin + OVERSAMPLE,
                           cov.shape[1] + lx + 2 * margin + OVERSAMPLE), dtype=np.uint8)
        canvas[margin + ty: margin + ty + cov.shape[0], margin + lx: margin + lx + cov.shape[1]] = cov
        tile = sdf_tile(canvas)
        origin_x = (left_big - lx) // OVERSAMPLE - pad  # atlas texels from pen to tile left
        origin_top = (top_big + ty) // OVERSAMPLE + pad  # atlas texels from baseline up to tile top
        glyphs.append((cp, tile, origin_x, origin_top, adv / upem))
    asc = face.ascender / upem
    desc = face.descender / upem
    line = face.height / upem
    face.load_char("H", freetype.FT_LOAD_NO_SCALE)
    cap_height = face.glyph.metrics.horiBearingY / upem
    face.load_char("x", freetype.FT_LOAD_NO_SCALE)
    x_height = face.glyph.metrics.horiBearingY / upem
    kern = {}
    printable = [cp for cp in range(0x20, 0x7F)] + [ord(c) for c in EXTRA]
    for a in printable:
        for b in printable:
            _, advs = shaped(hb_font, chr(a) + chr(b))
            if len(advs) != 2:
                continue
            delta = advs[0] - advance_units[a]
            if delta < 0 and a in rows and b in rows:
                gap = ink_gap_em(rows[a], rows[b], advance_units[a] / upem, big)
                delta = max(delta, min(0.0, (MIN_INK_GAP_EM - gap) * upem))
            if delta != 0:
                kern[(a, b)] = delta / upem
    digits = {advance_units[c] for c in range(ord("0"), ord("9") + 1)}
    assert len(digits) == 1, f"digits are not tabular: {digits}"
    return glyphs, (asc, desc, line, cap_height, x_height), kern


def ink_gap_em(left: dict, right: dict, advance_em: float, px_per_em: int) -> float:
    """Narrowest horizontal gap on any shared row between `left`'s ink and `right`'s, unkerned."""
    gap = float("inf")
    for row, (_, last) in left.items():
        if row in right:
            gap = min(gap, advance_em + (right[row][0] - last) / px_per_em)
    return gap


def pack(all_glyphs):
    """Shelf-packs every tile; returns placements and atlas height."""
    order = sorted(range(len(all_glyphs)), key=lambda i: -(0 if all_glyphs[i][1] is None
                                                           else all_glyphs[i][1].shape[0]))
    x = y = shelf = 0
    place = {}
    for i in order:
        tile = all_glyphs[i][1]
        if tile is None:
            continue
        h, w = tile.shape
        if x + w + 1 > ATLAS_W:
            x, y, shelf = 0, y + shelf + 1, 0
        place[i] = (x, y)
        x += w + 1
        shelf = max(shelf, h)
    height = y + shelf + 1
    height = (height + 3) // 4 * 4
    return place, height


def metrics_table(glyphs, place, base, atlas_h, vmetrics) -> bytes:
    asc, desc, line, _, _ = vmetrics
    out = bytearray(struct.pack("<IIII", 0x31464453, 1, len(glyphs), 0))
    out += struct.pack("<fffffff", ATLAS_W, atlas_h, EM_PX, line, asc, -desc, SPREAD)
    for k, (cp, tile, ox, otop, adv) in enumerate(glyphs):
        if tile is None:
            out += struct.pack("<I9f", cp, 0, 0, 0, 0, 0, 0, 0, 0, adv)
            continue
        px, py = place[base + k]
        h, w = tile.shape
        out += struct.pack("<I9f", cp, px / ATLAS_W, py / atlas_h, (px + w) / ATLAS_W,
                           (py + h) / atlas_h, ox / EM_PX, otop / EM_PX, w / EM_PX, h / EM_PX, adv)
    return bytes(out)


def main() -> None:
    root = Path(__file__).resolve().parent
    release = fetch_release()
    weights = []
    for name, member in WEIGHTS:
        blob = release.read(member)
        weights.append((name, hashlib.sha256(blob).hexdigest()) + build_weight(blob))
    all_glyphs = [g for w in weights for g in w[2]]
    place, atlas_h = pack(all_glyphs)
    atlas = np.zeros((atlas_h, ATLAS_W), dtype=np.uint8)
    for i, (x, y) in place.items():
        tile = all_glyphs[i][1]
        atlas[y: y + tile.shape[0], x: x + tile.shape[1]] = tile
    raw = atlas.tobytes()
    packed = zlib.compress(raw, 9)
    tables = []
    base = 0
    for name, digest, glyphs, vmetrics, kern in weights:
        tables.append((name, digest, metrics_table(glyphs, place, base, atlas_h, vmetrics), vmetrics,
                       kern))
        base += len(glyphs)
    license_text = release.read("LICENSE.txt")
    (root / "fonts").mkdir(exist_ok=True)
    (root / "fonts" / "Inter-OFL.txt").write_bytes(license_text)
    out = root / "type_atlas.hirsel"
    with out.open("w") as f:
        f.write("// Generated by build_type_atlas.py. Do not edit.\n")
        f.write(f"//   Inter 4.1 release sha256:{INTER_SHA256} (SIL OFL 1.1, fonts/Inter-OFL.txt)\n")
        for name, digest, *_ in tables:
            f.write(f"//   Inter {name}: sha256:{digest}\n")
        f.write(f"//   atlas {ATLAS_W}x{atlas_h} r8: raw={len(raw)} zlib={len(packed)} "
                f"sha256:{hashlib.sha256(raw).hexdigest()}\n")
        f.write(f"pub const TYPE_ATLAS_WIDTH: u32 = {ATLAS_W}u32\n\n")
        f.write(f"pub const TYPE_ATLAS_HEIGHT: u32 = {atlas_h}u32\n\n")
        for name, _, table, vm, kern in tables:
            upper = name.upper()
            f.write(f"pub const {upper}_CAP_HEIGHT_EM: f32 = {vm[3]:.6f}f32\n\n")
            f.write(f"pub const {upper}_X_HEIGHT_EM: f32 = {vm[4]:.6f}f32\n\n")
            f.write(f"fn {name}_metrics_bytes() -> Bytes {{\n")
            f.write(f'    decode_type_asset(\n        "{b64encode(table).decode()}")\n}}\n\n')
            pairs = sorted(kern.items())
            words = bytearray()
            for (a, b), v in pairs:
                words += struct.pack("<If", (a << 16) | b, v)
            f.write(f"// {len(pairs)} kerning pairs: u32 (left << 16 | right), f32 em adjustment.\n")
            f.write(f"fn {name}_kerning_bytes() -> Bytes {{\n")
            f.write(f'    decode_type_asset(\n        "{b64encode(bytes(words)).decode()}")\n}}\n\n')
        f.write("pub fn type_atlas_r8() -> Bytes {\n")
        f.write(f'    let compressed = decode_type_asset(\n        "{b64encode(packed).decode()}")\n')
        f.write(f"    let mut decoded: Bytes = list.with_capacity({len(raw)}u64)\n")
        f.write(f"    if let Error(_) = std.flate.decode(mut decoded, Zlib, compressed, {len(raw)}u64) {{\n")
        f.write('        fail("invalid embedded type atlas")\n    }\n')
        f.write("    take decoded\n}\n\n")
        f.write("""fn decode_type_asset(text: String) -> Bytes {
    let source = string.as_bytes(text)
    let mut decoded: Bytes = list.with_capacity(list.len(source) * 3u64 / 4u64)
    assert(std.base64.decode(mut decoded, source))
    take decoded
}
""")
    preview = root.parent / "target" / "type_atlas_preview.pgm"
    if preview.parent.exists():
        preview.write_bytes(f"P5 {ATLAS_W} {atlas_h} 255\n".encode() + raw)
    print(f"Wrote {out} ({out.stat().st_size} bytes), atlas {ATLAS_W}x{atlas_h}, zlib {len(packed)}")
    for name, _, _, vm, kern in tables:
        print(f"  {name}: asc {vm[0]:.4f} desc {vm[1]:.4f} line {vm[2]:.4f} cap {vm[3]:.4f} "
              f"x {vm[4]:.4f} kerning pairs {len(kern)}")


if __name__ == "__main__":
    main()
