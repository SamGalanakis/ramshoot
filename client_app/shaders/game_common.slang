// Ramshoot Industrial Works — Shared GPU ABI, sRGB/Shoulder/Dither, L0/Roof Lookups,
// Receiver-Plane 2048^2 PCF Sun Shadows, and Sky/Fog Helpers.
//
// Strictly adheres to hirsel.ai/gfx Metal 3 + Vulkan 1.3 portability rules:
//   - No RWTexture2D, no SV_InstanceID, no unsupported wave ops, no 64-bit atomics, no discard.
//   - Every shared helper is [ForceInline] so multi-unit Metal linking never collides.

module game_common;

import common;

// Unified 32 B graphics push constant layout for all Ramshoot game shaders.
public struct GamePush {
    public uint camera_buf_id;
    public uint frame_buf_id;
    public uint stream_a_id;
    public uint stream_b_id;
    public uint stream_c_id;
    public uint mode;
    public uint param0;
    public uint param1;
};

// 256 B late-latched camera uniform block (64 floats; first 64 B remains valid CameraUbo).
public struct CameraUbo256 {
    public float4x4 view_proj;       // offset 0
    public float4x4 inv_view_proj;   // offset 64
    public float4x4 proj_view_space; // offset 128
    public float4   cam_right;       // offset 192 (xyz, w=0)
    public float4   cam_up;          // offset 208 (xyz, w=0)
    public float4   cam_forward;     // offset 224 (xyz, w=0)
    public float4   cam_eye;         // offset 240 (camera-chunk-relative eye xyz, w=1)
};

// 160 B per-frame uniform block.
public struct FrameUbo160 {
    public float4x4 light_vp;                // offset 0
    public float4   origin_and_time;         // offset 64:  world origin xyz (m), time (s)
    public float4   sun_dir_and_span;        // offset 80:  unit L toward sun xyz, ortho depth span (m)
    public float4   sun_color_and_intensity; // offset 96:  warm sun linear RGB, scalar intensity
    public float4   map_and_fog;             // offset 112: map_width_m, inv_shadow_res, voxel_size_m, fog_density
    public uint4    tex_and_buf_ids0;        // offset 128: shadow_tex, light_buf, material_buf, sign_atlas_tex
    public uint4    counts_and_buf_ids1;     // offset 144: active_lights, occupancy_buf, roof_buf, sign_table_buf
};

// 16 B per-material palette entry (16 slots = 256 B).
public struct MaterialEntry16 {
    public uint  base_rgba8;
    public uint  bounce_rgba8;
    public float roughness;
    public uint  flags; // bit 0: concrete formwork, bit 1: brick, bit 2: steel, bit 3: canal/ground
};

// 32 B voxel cloud box record (up to 128 boxes = 4,096 B).
public struct CloudBox32 {
    public float3 center;       // offset 0  (world meters on 1024 m periodic tile)
    public uint   cluster_seed; // offset 12 ([0..15] cluster_x u16 / 64, [16..31] cluster_z u16 / 64)
    public float3 half_extent;  // offset 16 (meters)
    public uint   shade;        // offset 28 (packed shade seed)
};

// [ForceInline] copy of upstream Quad8 corner decode so multi-entry Metal linking never emits
// duplicate top-level unpack_quad8_corner_0 symbols.
[ForceInline]
public float3 unpack_quad8_corner_inline(
    Quad8 q, int3 chunk_origin, uint local_corner,
    out float3 out_normal, out float out_ao, out uint out_mat_id, out float out_sky)
{
    uint x    =  q.word0        & 31u;
    uint y    = (q.word0 >>  5) & 31u;
    uint z    = (q.word0 >> 10) & 31u;
    uint w    = ((q.word0 >> 15) & 31u) + 1u;
    uint h    = ((q.word0 >> 20) & 31u) + 1u;
    uint dir  = (q.word0 >> 25) & 7u;

    uint ao0  =  q.word1        & 3u;
    uint ao1  = (q.word1 >>  2) & 3u;
    uint ao2  = (q.word1 >>  4) & 3u;
    uint ao3  = (q.word1 >>  6) & 3u;
    out_mat_id = (q.word1 >> 8) & 4095u;
    uint sky_u = (q.word1 >> 20) & 15u;
    out_sky    = float(sky_u) / 15.0;

    uint flip = ((ao0 + ao2) < (ao1 + ao3)) ? 1u : 0u;
    uint c = (local_corner + flip) & 3u;

    float u = (c == 1u || c == 2u) ? float(w) : 0.0;
    float v = (c == 2u || c == 3u) ? float(h) : 0.0;

    uint ao_val = (c == 0u) ? ao0 : ((c == 1u) ? ao1 : ((c == 2u) ? ao2 : ao3));
    out_ao = 0.25 + 0.25 * float(ao_val);

    float3 base = float3(
        float(chunk_origin.x) + float(x),
        float(chunk_origin.y) + float(y),
        float(chunk_origin.z) + float(z));

    float3 pos = base;
    if (dir == 0u) {
        out_normal = float3(0.0, 1.0, 0.0);
        pos += float3(u, 1.0, v);
    } else if (dir == 1u) {
        out_normal = float3(0.0, -1.0, 0.0);
        pos += float3(u, 0.0, float(h) - v);
    } else if (dir == 2u) {
        out_normal = float3(1.0, 0.0, 0.0);
        pos += float3(1.0, v, u);
    } else if (dir == 3u) {
        out_normal = float3(-1.0, 0.0, 0.0);
        pos += float3(0.0, v, float(w) - u);
    } else if (dir == 4u) {
        out_normal = float3(0.0, 0.0, 1.0);
        pos += float3(u, v, 1.0);
    } else {
        out_normal = float3(0.0, 0.0, -1.0);
        pos += float3(float(w) - u, v, 0.0);
    }
    return pos;
}

[ForceInline]
public float srgb_decode_ch(float c) {
    float x = saturate(c);
    return (x <= 0.04045) ? (x / 12.92) : pow((x + 0.055) / 1.055, 2.4);
}

[ForceInline]
public float3 srgb_decode(float3 c) {
    return float3(srgb_decode_ch(c.x), srgb_decode_ch(c.y), srgb_decode_ch(c.z));
}

[ForceInline]
public float srgb_encode_ch(float c) {
    float x = saturate(c);
    return (x <= 0.0031308) ? (x * 12.92) : (1.055 * pow(x, 1.0 / 2.4) - 0.055);
}

[ForceInline]
public float3 srgb_encode(float3 c) {
    return float3(srgb_encode_ch(c.x), srgb_encode_ch(c.y), srgb_encode_ch(c.z));
}

[ForceInline]
public float4 unpack_srgb_rgba8(uint packed) {
    float4 c = unpack_rgba8(packed);
    return float4(srgb_decode(c.rgb), c.a);
}

// Fixed scene-linear highlight shoulder shared by all world pipelines.
[ForceInline]
public float3 scene_shoulder(float3 x) {
    float3 clamped = max(x, float3(0.0, 0.0, 0.0));
    float3 compressed = 0.8 + 0.2 * (1.0 - exp(-(clamped - 0.8) / 0.2));
    return float3(
        clamped.x <= 0.8 ? clamped.x : compressed.x,
        clamped.y <= 0.8 ? clamped.y : compressed.y,
        clamped.z <= 0.8 ? clamped.z : compressed.z);
}

// Stationary interleaved gradient noise output dither (+-0.5/255 in sRGB display-code space).
[ForceInline]
public float3 finish_opaque_srgb(float3 linear_rgb, float2 sv_pos_xy) {
    float3 shouldered = scene_shoulder(linear_rgb);
    float2 p = floor(sv_pos_xy);
    float ign = frac(52.9829189 * frac(dot(p, float2(0.06711056, 0.00583715))));
    float delta = (ign - 0.5) / 255.0;
    return srgb_decode(saturate(srgb_encode(shouldered) + delta));
}

// Sunlit sky horizon (#BDD9E8) and zenith (#427BC3) decoded to linear light.
[ForceInline]
public float3 sky_horizon_linear() {
    return srgb_decode(float3(189.0 / 255.0, 217.0 / 255.0, 232.0 / 255.0));
}

[ForceInline]
public float3 sky_zenith_linear() {
    return srgb_decode(float3(66.0 / 255.0, 123.0 / 255.0, 195.0 / 255.0));
}

[ForceInline]
public float3 sky_sun_linear() {
    return srgb_decode(float3(255.0 / 255.0, 240.0 / 255.0, 207.0 / 255.0));
}

[ForceInline]
public float3 eval_sky_gradient(float3 ray) {
    float3 h = sky_horizon_linear();
    float3 z = sky_zenith_linear();
    if (ray.y >= 0.0) {
        return lerp(h, z, pow(saturate(ray.y), 0.52));
    }
    return lerp(h, h * 0.72, saturate(-ray.y * 3.0));
}

[ForceInline]
public float3 apply_aerial_fog(float3 rgb, float dist_m, float fog_density) {
    float f = min(0.22, 1.0 - exp(-fog_density * max(dist_m - 20.0, 0.0)));
    return lerp(rgb, sky_horizon_linear(), f);
}

// Dense 512 KiB L0 occupancy lookup (8 x 2 x 8 chunks, chunk = cx + 8*(cy + 2*cz), word = (ly<<5)|lx, bit lz).
[ForceInline]
public bool l0_lookup(RWByteAddressBuffer occ_buf, int3 vox, uint offset) {
    if (vox.x < 0 || vox.x >= 256 || vox.y < 0 || vox.y >= 64 || vox.z < 0 || vox.z >= 256) {
        return false;
    }
    uint cx = uint(vox.x) >> 5u;
    uint cy = uint(vox.y) >> 5u;
    uint cz = uint(vox.z) >> 5u;
    uint lx = uint(vox.x) & 31u;
    uint ly = uint(vox.y) & 31u;
    uint lz = uint(vox.z) & 31u;
    uint chunk_idx = cx + 8u * (cy + 2u * cz);
    uint word_idx = (chunk_idx << 10u) | (ly << 5u) | lx;
    uint bits = occ_buf.Load<uint>(offset + word_idx * 4u);
    return ((bits >> lz) & 1u) != 0u;
}

[ForceInline]
public bool l0_is_solid(RWByteAddressBuffer cells, int3 vox) {
    return l0_lookup(cells, vox, 0u);
}

[ForceInline]
public bool carved_cell(RWByteAddressBuffer cells, int3 vox) {
    return l0_lookup(cells, vox, 524288u) && !l0_is_solid(cells, vox);
}

// Packed 64 KiB roof height lookup (one byte per xz column: highest solid y + 1, 0 for air).
[ForceInline]
public int roof_height_at(RWByteAddressBuffer roof_buf, int wx, int wz) {
    int cx = clamp(wx, 0, 255);
    int cz = clamp(wz, 0, 255);
    uint byte_idx = uint(cz) * 256u + uint(cx);
    uint word = roof_buf.Load<uint>((byte_idx >> 2u) * 4u);
    uint shift = (byte_idx & 3u) * 8u;
    return int((word >> shift) & 255u);
}

// 5-column enclosure openness fraction in [0, 1].
[ForceInline]
public float eval_enclosure_openness(RWByteAddressBuffer roof_buf, float3 p_abs, float3 n_geo) {
    int3 air_vox = int3(floor((p_abs + n_geo * 0.05) * 2.0));
    int y_sample = air_vox.y;
    float open = 0.0;
    open += (roof_height_at(roof_buf, air_vox.x,     air_vox.z    ) <= y_sample) ? 1.0 : 0.0;
    open += (roof_height_at(roof_buf, air_vox.x + 2, air_vox.z    ) <= y_sample) ? 1.0 : 0.0;
    open += (roof_height_at(roof_buf, air_vox.x - 2, air_vox.z    ) <= y_sample) ? 1.0 : 0.0;
    open += (roof_height_at(roof_buf, air_vox.x,     air_vox.z + 2) <= y_sample) ? 1.0 : 0.0;
    open += (roof_height_at(roof_buf, air_vox.x,     air_vox.z - 2) <= y_sample) ? 1.0 : 0.0;
    return open * 0.2;
}

// Receiver-plane 2x2 bilinear PCF comparison against the world-locked 2048^2 R32_FLOAT sun shadow map.
[ForceInline]
public float eval_sun_shadow(
    Texture2D<float4> shadow_tex,
    FrameUbo160 frame,
    float3 p_rel,
    float3 n_geo)
{
    float3 L = frame.sun_dir_and_span.xyz;
    float ndotl_geo = dot(n_geo, L);
    if (ndotl_geo <= 0.0) {
        return 0.0;
    }

    float4 lp = mul(frame.light_vp, float4(p_rel, 1.0));
    float2 uv = float2(0.5 + 0.5 * lp.x, 0.5 - 0.5 * lp.y);
    if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0 || lp.z < 0.0 || lp.z > 1.0) {
        return 1.0;
    }

    float inv_res = frame.map_and_fog.y;
    float res = 1.0 / max(inv_res, 1e-6);
    float texel_m = 224.0 * inv_res;
    float span = max(frame.sun_dir_and_span.w, 1.0);
    float bias = 0.0015 / span;

    float3 R = normalize(cross(float3(0.0, 1.0, 0.0), L));
    float3 U = cross(L, R);
    float denom = max(ndotl_geo, 0.08);

    float2 tex_pos = uv * res - 0.5;
    int2 base_ij = int2(floor(tex_pos));
    float2 f = tex_pos - float2(base_ij);
    int max_i = int(res) - 1;

    float vis[4];
    [unroll]
    for (int k = 0; k < 4; ++k) {
        int ox = k & 1;
        int oy = k >> 1;
        int2 ij = base_ij + int2(ox, oy);
        if (any(ij < 0) || any(ij > max_i)) {
            vis[k] = 1.0;
            continue;
        }
        float du = float(ox) - f.x;
        float dv = float(oy) - f.y;
        float3 q = texel_m * (R * du - U * dv);
        float3 p_sample = p_rel + q - L * (dot(n_geo, q) / denom);
        float sample_z = mul(frame.light_vp, float4(p_sample, 1.0)).z;
        float map_z = shadow_tex.Load(int3(ij, 0)).r;
        vis[k] = (sample_z <= map_z + bias) ? 1.0 : 0.0;
    }

    float top_v = lerp(vis[0], vis[1], f.x);
    float bot_v = lerp(vis[2], vis[3], f.x);
    return lerp(top_v, bot_v, f.y);
}

// Two triangles per square, with alternating diagonal orientation. The integer hash
// stays fixed across camera chunk rebases and the centroid also samples a wave.
public struct Trixel {
    public float2 center;
    public float noise;
    public float fade;
};
[ForceInline]
public Trixel surface_trixel(float2 uv) {
    float2 grid = uv * 16.0;
    int2 cell = int2(floor(grid));
    bool flip = ((cell.x ^ cell.y) & 1) != 0;
    float2 f = frac(grid);
    bool upper = f.y > (flip ? 1.0 - f.x : f.x);
    float2 center = upper ? float2(1.0/3.0, 2.0/3.0) : float2(2.0/3.0, 1.0/3.0);
    if (flip) center.x = 1.0 - center.x;
    uint h = uint(cell.x) * 0x9e3779b9u ^ uint(cell.y) * 0x85ebca6bu ^ uint(upper) * 0xc2b2ae35u;
    h ^= h >> 16; h *= 0x7feb352du; h ^= h >> 15;
    Trixel tri;
    tri.center = (float2(cell) + center) / 16.0;
    tri.noise = float(h & 65535u) / 32767.5 - 1.0;
    tri.fade = 1.0 - smoothstep(0.35, 1.15, max(length(fwidth(grid)), 1e-4));
    return tri;
}

[ForceInline]
public float3 combat_light(RWByteAddressBuffer lights, uint count, float3 p, float3 n, float wrap) {
    float3 sum = 0;
    for (uint j = 0; j < min(count,8u); ++j) {
        float4 center = lights.Load<float4>(j * 32);
        float3 delta = center.xyz - p;
        float d2 = dot(delta,delta), u = d2 / (center.w * center.w);
        if (u >= 1) continue;
        float fall = 1 - u*u;
        float4 color = lights.Load<float4>(j * 32 + 16);
        sum += color.rgb * color.w * fall * fall / max(d2,.16) *
            lerp(saturate(dot(n,delta * rsqrt(max(d2,1e-5)))),1,wrap);
    }
    return sum;
}
