// Ramshoot Industrial Works — Voxel Forward & Sun Shadow Shaders.
//
// - Sun pass (vs_voxel_sun + fs_sun_depth): draws camera-independent sun-facing BlockDesc (48 B)
//   blocks into the 2048^2 R32_FLOAT + D32_FLOAT shadow map.
// - Main pass (vs_voxel_main + fs_voxel_main): draws compute-culled VisibleBlock (32 B) blocks
//   with concrete formwork seams + form-tie dimples, 22 mm exposed convex-edge micro-bevel normals
//   via 512 KiB L0 mirror, projected coplanar SDF wall stencils (<= 2 mm plane tolerance, per-chunk
//   16-bit mask), 5-column roof enclosure bounce, receiver-plane 2x2 PCF sun shadow, canal wall
//   caustics, aerial perspective fog, scene-linear shoulder, and stationary IGN output dither.
// - Zero `discard` anywhere (A5 TBDR HSR guardrail).

import common;
import game_common;

[[vk::push_constant]]
ConstantBuffer<GamePush> g_pc;

ParameterBlock<BindlessHeap> g_heap;

struct SunVsOut {
    float4 clip_pos : SV_Position;
};

[shader("vertex")]
SunVsOut vs_voxel_sun(
    uint vertex_id   : SV_VertexID,
    uint instance_id : SV_VulkanInstanceID)
{
    SunVsOut o;
    uint block_idx  = instance_id >> 6u;
    uint local_quad = instance_id & 63u;

    BlockDesc blk = g_heap.buffers[NonUniformResourceIndex(g_pc.stream_a_id)].Load<BlockDesc>(block_idx * 48u);
    uint quad_count = blk.quad_count_and_dir & 255u;
    if (local_quad >= quad_count) {
        o.clip_pos = float4(0.0, 0.0, 0.0, 1.0);
        return o;
    }

    uint quad_index = blk.quad_offset + local_quad;
    Quad8 q = g_heap.buffers[NonUniformResourceIndex(g_pc.stream_b_id)].Load<Quad8>(quad_index * 8u);

    float3 normal;
    float ao;
    uint mat_id;
    float sky;
    FrameUbo160 frame = g_heap.buffers[NonUniformResourceIndex(g_pc.frame_buf_id)].Load<FrameUbo160>(0u);
    float3 world_pos = frame.map_and_fog.z * unpack_quad8_corner_inline(
        q, blk.chunk_origin, vertex_id & 3u, normal, ao, mat_id, sky);

    o.clip_pos = mul(frame.light_vp, float4(world_pos, 1.0));
    return o;
}

[shader("fragment")]
float4 fs_sun_depth(SunVsOut i) : SV_Target0 {
    return float4(i.clip_pos.z, 0.0, 0.0, 1.0);
}

struct VoxelMainVsOut {
    float4 clip_pos  : SV_Position;
    float3 p_rel     : TEXCOORD0;
    nointerpolation float3 n_geo  : TEXCOORD1;
    float  corner_ao : TEXCOORD2;
    nointerpolation uint mat_id   : TEXCOORD3;
};

[shader("vertex")]
VoxelMainVsOut vs_voxel_main(
    uint vertex_id   : SV_VertexID,
    uint instance_id : SV_VulkanInstanceID)
{
    VoxelMainVsOut o;
    uint block_idx  = instance_id >> 6u;
    uint local_quad = instance_id & 63u;

    VisibleBlock vb = g_heap.buffers[NonUniformResourceIndex(g_pc.stream_a_id)].Load<VisibleBlock>(block_idx * 32u);
    if (local_quad >= vb.quad_count) {
        o.clip_pos  = float4(0.0, 0.0, 0.0, 1.0);
        o.p_rel     = float3(0.0, 0.0, 0.0);
        o.n_geo     = float3(0.0, 1.0, 0.0);
        o.corner_ao = 1.0;
        o.mat_id    = 0u;
        return o;
    }

    uint quad_index = vb.quad_offset + local_quad;
    Quad8 q = g_heap.buffers[NonUniformResourceIndex(g_pc.stream_b_id)].Load<Quad8>(quad_index * 8u);

    float3 normal;
    float ao;
    uint mat_id;
    float sky;
    FrameUbo160 frame = g_heap.buffers[NonUniformResourceIndex(g_pc.frame_buf_id)].Load<FrameUbo160>(0u);
    float3 world_pos = frame.map_and_fog.z * unpack_quad8_corner_inline(
        q, int3(vb.chunk_x, vb.chunk_y, vb.chunk_z), vertex_id & 3u,
        normal, ao, mat_id, sky);

    CameraUbo256 cam = g_heap.buffers[NonUniformResourceIndex(g_pc.camera_buf_id)].Load<CameraUbo256>(0u);
    o.clip_pos  = mul(cam.view_proj, float4(world_pos, 1.0));
    o.p_rel     = world_pos;
    o.n_geo     = normal;
    o.corner_ao = ao;
    o.mat_id    = mat_id;
    return o;
}

[shader("fragment")]
float4 fs_voxel_main(VoxelMainVsOut i) : SV_Target0 {
    CameraUbo256 cam = g_heap.buffers[NonUniformResourceIndex(g_pc.camera_buf_id)].Load<CameraUbo256>(0u);
    FrameUbo160 frame = g_heap.buffers[NonUniformResourceIndex(g_pc.frame_buf_id)].Load<FrameUbo160>(0u);

    uint mat_slot = i.mat_id & 15u;
    MaterialEntry16 mat = g_heap.buffers[NonUniformResourceIndex(frame.tex_and_buf_ids0.z)]
                              .Load<MaterialEntry16>(mat_slot * 16u);
    float3 albedo = unpack_srgb_rgba8(mat.base_rgba8).rgb;

    float3 n_geo = i.n_geo;
    float3 p_rel = i.p_rel;
    float3 p_abs = p_rel + frame.origin_and_time.xyz;

    // Face tangent pair from geometric normal.
    float3 t_u;
    float3 t_v;
    if (abs(n_geo.y) > 0.5) {
        t_u = float3(1.0, 0.0, 0.0);
        t_v = float3(0.0, 0.0, 1.0);
    } else if (abs(n_geo.x) > 0.5) {
        t_u = float3(0.0, 0.0, 1.0);
        t_v = float3(0.0, 1.0, 0.0);
    } else {
        t_u = float3(1.0, 0.0, 0.0);
        t_v = float3(0.0, 1.0, 0.0);
    }

    float2 face_uv = float2(dot(p_abs, t_u), dot(p_abs, t_v));

    int3 vox = int3(floor((p_abs - n_geo * 0.001) * 2.0));
    RWByteAddressBuffer occupancy = g_heap.buffers[NonUniformResourceIndex(frame.counts_and_buf_ids1.y)];
    Trixel tri = surface_trixel(face_uv);
    bool bank = mat_slot == 2u && ((p_abs.z >= 56.0 && p_abs.z <= 57.0) ||
                                   (p_abs.z >= 71.0 && p_abs.z <= 72.0)) && p_abs.y <= 4.0;
    bool soil = mat_slot == 1u;
    bool natural = soil || bank || mat_slot == 7u;
    float jitter = tri.noise * tri.fade;
    if (soil || bank) {
        bool openTop = !l0_is_solid(occupancy, vox + int3(0,1,0));
        // A continuous turf strip on the landward edge spreads across sections of coping.
        bool turf = soil || p_abs.z < 56.55 || p_abs.z > 71.45 || frac(p_abs.x / 16.0) < .64;
        float grass = (turf && n_geo.y > 0.5) ? 1.0 : 0.0;
        if (turf && abs(n_geo.y) < 0.5 && openTop) {
            float depth = (vox.y + 1) * 0.5 - tri.center.y;
            grass = (depth < (2.5 + 0.5 * tri.noise) / 16.0) ? tri.fade : 0.0;
        }
        albedo = lerp(albedo, srgb_decode(float3(.45,.55,.31)), grass);
    }
    albedo *= 1.0 + jitter * (natural ? float3(.12,.10,.08) : float3(.030,.027,.024));
    if (natural && tri.noise > .94) albedo *= 1.0 + .11 * tri.fade;
    if (!natural && (mat.flags & 5u) != 0u && tri.fade > 0.0) {
        float2 offset = frac(face_uv * 2.0) - 0.5;
        int3 du = int3(t_u) * (offset.x < 0 ? -1 : 1);
        int3 dv = int3(t_v) * (offset.y < 0 ? -1 : 1);
        float edge = max(carved_cell(occupancy, vox + du) ? abs(offset.x)*2.0 : 0.0,
                         carved_cell(occupancy, vox + dv) ? abs(offset.y)*2.0 : 0.0);
        albedo *= 1.0 - .55 * tri.fade * step(1.05 - edge * .92, tri.noise);
    }

    // Concrete formwork seams (2.4 x 1.2 m cells, 6 mm half-width seams, 12 mm corner form-tie dimples, +-2% panel tone).
    if (!bank && (mat.flags & 1u) != 0u) {
        float2 period = float2(2.4, 1.2);
        float2 cell_uv = frac(face_uv / period);
        float2 d2 = (0.5 - abs(cell_uv - 0.5)) * period;
        float d_seam = min(d2.x, d2.y);

        float2 fw_uv = max(fwidth(face_uv), float2(1e-5, 1e-5));
        float cell_px = min(period.x / fw_uv.x, period.y / fw_uv.y);
        float detail_fade = smoothstep(2.5, 5.0, cell_px);

        float fw_d = max(0.5 * min(fw_uv.x,fw_uv.y), 1e-4);
        float seam = (1.0 - smoothstep(0.006 - fw_d, 0.006 + fw_d, d_seam)) * detail_fade;

        float2 local_m = cell_uv * period;
        float2 inset = float2(0.10, 0.10);
        float2 corner_d = min(abs(local_m - inset), abs(local_m - (period - inset)));
        float r_dimple = length(corner_d);
        float dimple = (1.0 - smoothstep(0.012 - fw_d, 0.012 + fw_d, r_dimple)) * detail_fade;

        float2 panel_id = floor(face_uv / period);
        float h = frac(sin(dot(panel_id, float2(127.1, 311.7))) * 43758.5453) * 2.0 - 1.0;
        albedo *= float3(1.0 + 0.02 * h, 1.0 + 0.005 * h, 1.0 - 0.02 * h);
        albedo *= (1.0 - 0.10 * seam) * (1.0 - 0.38 * dimple);
    } else if ((mat.flags & 2u) != 0u) {
        // Subtle terracotta brick course variation.
        float2 period = float2(0.5, 0.25);
        float row = floor(face_uv.y / period.y);
        float2 b_uv = float2(face_uv.x + 0.25 * frac(row * 0.5) * 2.0, face_uv.y);
        float2 cell_uv = frac(b_uv / period);
        float2 d2 = (0.5 - abs(cell_uv - 0.5)) * period;
        float d_m = min(d2.x, d2.y);
        float2 fw_uv = max(fwidth(face_uv), float2(1e-5, 1e-5));
        float fade = smoothstep(2.5, 5.0, min(period.x / fw_uv.x, period.y / fw_uv.y));
        float fw_m = max(fwidth(d_m), 1e-4);
        float mortar = (1.0 - smoothstep(0.006 - fw_m, 0.006 + fw_m, d_m)) * fade;
        float2 bid = floor(b_uv / period);
        float h = frac(sin(dot(bid, float2(91.7, 241.3))) * 43758.5453) * 2.0 - 1.0;
        albedo *= (1.0 + 0.03 * h) * (1.0 - 0.10 * mortar);
    } else if ((mat.flags & 4u) != 0u) {
        // Subtle riveted steel panel tone on Signal Red / Cobalt / Steel girders.
        float2 period = float2(2.0, 1.0);
        float2 cell_uv = frac(face_uv / period);
        float2 d2 = (0.5 - abs(cell_uv - 0.5)) * period;
        float d_s = min(d2.x, d2.y);
        float2 fw_uv = max(fwidth(face_uv), float2(1e-5, 1e-5));
        float fade = smoothstep(2.5, 5.0, min(period.x / fw_uv.x, period.y / fw_uv.y));
        float fw_s = max(fwidth(d_s), 1e-4);
        float seam = (1.0 - smoothstep(0.005 - fw_s, 0.005 + fw_s, d_s)) * fade;
        albedo *= (1.0 - 0.08 * seam);
    }

    // Solid voxel owning this face (for chunk sign mask + L0 micro-bevel queries).


    // Projected SDF wall paint (coplanar faces within <= 2 mm, pre-binned per-chunk 16-bit mask).
    if (vox.x >= 0 && vox.x < 256 && vox.y >= 0 && vox.y < 64 && vox.z >= 0 && vox.z < 256 &&
        g_pc.stream_c_id != 0u && frame.counts_and_buf_ids1.w != 0u)
    {
        uint cx = uint(vox.x) >> 5u;
        uint cy = uint(vox.y) >> 5u;
        uint cz = uint(vox.z) >> 5u;
        uint chunk_idx = cx + 8u * (cy + 2u * cz);
        uint mask = g_heap.buffers[NonUniformResourceIndex(g_pc.stream_c_id)].Load<uint>(chunk_idx * 4u) & 0xFFFFu;
        if (mask != 0u) {
            RWByteAddressBuffer sign_buf = g_heap.buffers[NonUniformResourceIndex(frame.counts_and_buf_ids1.w)];
            Texture2D<float4> atlas_tex = g_heap.textures[NonUniformResourceIndex(frame.tex_and_buf_ids0.w)];
            SamplerState linear_samp = g_heap.samplers[NonUniformResourceIndex(g_pc.param0)];

            [loop]
            while (mask != 0u) {
                uint idx = firstbitlow(mask);
                mask &= (mask - 1u);

                SdfDecal d = sign_buf.Load<SdfDecal>(idx * 80u);
                float3 dn = normalize(cross(d.edge_u, d.edge_v));
                if (dot(dn, n_geo) > 0.99) {
                    float3 h = p_rel - d.origin;
                    float plane_d = abs(dot(h, dn));
                    if (plane_d <= 0.002) {
                        float uu = dot(h, d.edge_u) / max(dot(d.edge_u, d.edge_u), 1e-6);
                        float vv = dot(h, d.edge_v) / max(dot(d.edge_v, d.edge_v), 1e-6);
                        if (uu >= 0.0 && uu <= 1.0 && vv >= 0.0 && vv <= 1.0) {
                            float2 uv_a = float2(
                                lerp(d.uv_rect.x, d.uv_rect.z, uu),
                                lerp(d.uv_rect.y, d.uv_rect.w, 1.0 - vv));
                            float sdf = atlas_tex.SampleLevel(linear_samp, uv_a, 0.0).r;
                            float w = max(0.75 * fwidth(sdf), 1.0 / 255.0);
                            float cov = smoothstep(d.edge_threshold - w, d.edge_threshold + w, sdf);
                            float4 paint = unpack_srgb_rgba8(d.color_rgba);
                            albedo = lerp(albedo, paint.rgb, cov * paint.a);
                        }
                    }
                }
            }
        }
    }

    // 22 mm exposed convex-edge micro-bevel normal (up to 28 deg bend, +6% albedo) via L0 mirror.
    float3 n_shade = n_geo;
    float fu = frac(face_uv.x * 2.0) * 0.5;
    float fv = frac(face_uv.y * 2.0) * 0.5;
    if (fu < 0.022 || fu > 0.478 || fv < 0.022 || fv > 0.478) {
        RWByteAddressBuffer occ_buf = g_heap.buffers[NonUniformResourceIndex(frame.counts_and_buf_ids1.y)];
        int3 n_i = int3(round(n_geo));
        int3 tu_i = int3(round(t_u));
        int3 tv_i = int3(round(t_v));
        float3 bevel_dir = float3(0.0, 0.0, 0.0);
        float bevel_w = 0.0;

        if (fu < 0.022) {
            if (!l0_is_solid(occ_buf, vox - tu_i) && !l0_is_solid(occ_buf, vox - tu_i + n_i)) {
                float w_e = saturate(1.0 - fu / 0.022);
                bevel_dir -= t_u * w_e;
                bevel_w = max(bevel_w, w_e);
            }
        } else if (fu > 0.478) {
            if (!l0_is_solid(occ_buf, vox + tu_i) && !l0_is_solid(occ_buf, vox + tu_i + n_i)) {
                float w_e = saturate(1.0 - (0.5 - fu) / 0.022);
                bevel_dir += t_u * w_e;
                bevel_w = max(bevel_w, w_e);
            }
        }
        if (fv < 0.022) {
            if (!l0_is_solid(occ_buf, vox - tv_i) && !l0_is_solid(occ_buf, vox - tv_i + n_i)) {
                float w_e = saturate(1.0 - fv / 0.022);
                bevel_dir -= t_v * w_e;
                bevel_w = max(bevel_w, w_e);
            }
        } else if (fv > 0.478) {
            if (!l0_is_solid(occ_buf, vox + tv_i) && !l0_is_solid(occ_buf, vox + tv_i + n_i)) {
                float w_e = saturate(1.0 - (0.5 - fv) / 0.022);
                bevel_dir += t_v * w_e;
                bevel_w = max(bevel_w, w_e);
            }
        }
        if (bevel_w > 0.0) {
            float blen = length(bevel_dir);
            if (blen > 1e-4) {
                n_shade = normalize(n_geo + (bevel_dir / blen) * (0.53 * bevel_w));
                albedo *= (1.0 + 0.06 * bevel_w);
            }
        }
    }

    // Enclosure bounce from 64 KiB packed roof heights + corner AO.
    RWByteAddressBuffer roof_buf = g_heap.buffers[NonUniformResourceIndex(frame.counts_and_buf_ids1.z)];
    float openness = eval_enclosure_openness(roof_buf, p_abs, n_geo);
    float3 bounce = lerp(float3(0.105, 0.075, 0.058), float3(0.42, 0.36, 0.30), openness)
                  * lerp(0.60, 1.0, i.corner_ao);
    if (n_geo.y < -0.5) {
        bounce *= 0.65;
    }

    // Direct sun with world-locked 2048^2 receiver-plane PCF shadow (geometric N facing test).
    Texture2D<float4> shadow_tex = g_heap.textures[NonUniformResourceIndex(frame.tex_and_buf_ids0.x)];
    float sun_vis = eval_sun_shadow(shadow_tex, frame, p_rel, n_geo);
    float3 L = frame.sun_dir_and_span.xyz;
    float ndotl_geo = dot(n_geo, L);
    float sun_fade = smoothstep(0.0, 0.08, ndotl_geo);
    float sun_diff = sun_vis * sun_fade * max(dot(n_shade, L), 0.0);

    float3 lit_rgb = albedo * (combat_light(g_heap.buffers[NonUniformResourceIndex(frame.tex_and_buf_ids0.y)],frame.counts_and_buf_ids1.x,i.p_rel,n_shade,0) + bounce + sun_diff * frame.sun_color_and_intensity.rgb * frame.sun_color_and_intensity.w);

    // Projected canal-wall caustics in a 0.35 m band above the y=2.2 m waterline.
    if (p_abs.z >= 56.5 && p_abs.z <= 71.5 && p_abs.y >= 2.2 && p_abs.y <= 2.55 && abs(n_geo.y) < 0.5 && sun_vis > 0.0) {
        float t = frame.origin_and_time.w;
        float ca = pow(saturate(1.0 - abs(sin(4.1 * p_abs.x + 0.7 * t) + 0.64 * sin(5.3 * p_abs.z - 1.1 * t))), 8.0);
        float band = 1.0 - smoothstep(2.2, 2.55, p_abs.y);
        lit_rgb += float3(0.75, 1.0, 0.85) * (0.04 * ca * band * sun_vis);
    }

    float dist = length(p_rel - cam.cam_eye.xyz);
    lit_rgb = apply_aerial_fog(lit_rgb, dist, frame.map_and_fog.w);
    return float4(finish_opaque_srgb(lit_rgb, i.clip_pos.xy), 1.0);
}
