// Ramshoot Industrial Works — Stylized Sunlit `RIVET FIELD` Canal Water.
//
// Single opaque quad over x [0,128] m, z [57,71] m at y = 2.2 m, reverse-Z depth test/write:
//   - Two animated wave normals with derivative minification attenuation
//   - Schlick Fresnel reflection of sunlit sky dome
//   - Shadowed directional sun glint (suppressed under the bridge deck)
//   - Animated shallow-bed caustics
//   - L0-confirmed shoreline foam along concrete banks and bridge piers (disappears when bank carved!)

import common;
import game_common;

[[vk::push_constant]]
ConstantBuffer<GamePush> g_pc;

ParameterBlock<BindlessHeap> g_heap;

struct WaterVsOut {
    float4 clip_pos : SV_Position;
    float3 p_rel    : TEXCOORD0;
};

[shader("vertex")]
WaterVsOut vs_water(uint vertex_id : SV_VertexID) {
    WaterVsOut o;
    CameraUbo256 cam = g_heap.buffers[NonUniformResourceIndex(g_pc.camera_buf_id)].Load<CameraUbo256>(0u);
    FrameUbo160 frame = g_heap.buffers[NonUniformResourceIndex(g_pc.frame_buf_id)].Load<FrameUbo160>(0u);

    float x = (vertex_id == 1u || vertex_id == 2u) ? frame.map_and_fog.x : 0.0;
    float z = (vertex_id == 2u || vertex_id == 3u) ? 71.0 : 57.0;
    float3 p_abs = float3(x, 2.2, z);
    float3 p_rel = p_abs - frame.origin_and_time.xyz;

    o.clip_pos = mul(cam.view_proj, float4(p_rel, 1.0));
    o.p_rel = p_rel;
    return o;
}

[shader("fragment")]
float4 fs_water(WaterVsOut i) : SV_Target0 {
    CameraUbo256 cam = g_heap.buffers[NonUniformResourceIndex(g_pc.camera_buf_id)].Load<CameraUbo256>(0u);
    FrameUbo160 frame = g_heap.buffers[NonUniformResourceIndex(g_pc.frame_buf_id)].Load<FrameUbo160>(0u);
    Texture2D<float4> shadow_tex = g_heap.textures[NonUniformResourceIndex(frame.tex_and_buf_ids0.x)];
    RWByteAddressBuffer occ_buf = g_heap.buffers[NonUniformResourceIndex(frame.counts_and_buf_ids1.y)];

    float3 p_rel = i.p_rel;
    float3 p_abs = p_rel + frame.origin_and_time.xyz;
    float2 xz = p_abs.xz;
    float t = frame.origin_and_time.w;

    // Two directional waves with derivative minification attenuation (< 2 px per period).
    float pixel_foot = max(length(fwidth(xz)), 1e-4);
    float2 d1 = normalize(float2(1.0, 0.25));
    float2 d2 = normalize(float2(0.2, 1.0));
    float lam1 = 2.4;
    float lam2 = 0.85;
    float atten1 = saturate((lam1 / (2.0 * pixel_foot)) - 0.5);
    float atten2 = saturate((lam2 / (2.0 * pixel_foot)) - 0.5);

    float k1 = 6.2831853 / lam1;
    float k2 = 6.2831853 / lam2;
    float ph1 = k1 * (dot(d1, xz) - 0.65 * t);
    float ph2 = k2 * (dot(d2, xz) - 0.39 * t);

    float2 grad = atten1 * (0.024 * k1) * d1 * cos(ph1)
                + atten2 * (0.010 * k2) * d2 * cos(ph2);
    float3 N = normalize(float3(-grad.x, 1.0, -grad.y));
    float3 V = normalize(cam.cam_eye.xyz - p_rel);
    float3 L = frame.sun_dir_and_span.xyz;

    // Shadow visibility on the geometric horizontal water plane.
    float sun_vis = eval_sun_shadow(shadow_tex, frame, p_rel, float3(0.0, 1.0, 0.0));

    // Base deep teal #23595E -> shallow bank #56817B within 0.65 m of either bank.
    float3 deep_teal = srgb_decode(float3(35.0 / 255.0, 89.0 / 255.0, 94.0 / 255.0));
    float3 shallow_teal = srgb_decode(float3(86.0 / 255.0, 129.0 / 255.0, 123.0 / 255.0));
    float d_north_bank = p_abs.z - 57.0;
    float d_south_bank = 71.0 - p_abs.z;
    float d_bank_raw = min(d_north_bank, d_south_bank);
    float shallow_w = 1.0 - smoothstep(0.0, 0.65, d_bank_raw);
    float3 water_base = lerp(deep_teal, shallow_teal, shallow_w);

    // Schlick Fresnel reflection of the sunlit sky dome (modulated in bridge shade so under-deck stays dark).
    float fresnel = 0.02 + 0.98 * pow(1.0 - saturate(dot(V, N)), 5.0);
    float3 refl_dir = reflect(-V, N);
    float3 sky_refl = eval_sky_gradient(float3(refl_dir.x, max(refl_dir.y, 0.02), refl_dir.z));
    float body_mult = 0.55 + 0.45 * sun_vis;
    float refl_mult = 0.40 + 0.60 * sun_vis;
    float3 rgb = lerp(water_base * body_mult, sky_refl * refl_mult, fresnel);

    // Crisp shadowed sun glint.
    float3 H = normalize(L + V);
    float glint = 0.65 * sun_vis * pow(saturate(dot(N, H)), 96.0);
    float2 drift = float2(0.20, 0.06) * t;
    Trixel tri = surface_trixel(xz - drift);
    float2 sampleXZ = tri.center + drift;
    float2 cellGrad = d1 * (0.024 * k1) * cos(k1 * (dot(d1,sampleXZ) - .65*t))
                    + d2 * (0.010 * k2) * cos(k2 * (dot(d2,sampleXZ) - .39*t));
    // Short capillary facets broaden only the high-frequency specular lobe.
    float2 capillary = .45 * float2(tri.noise, frac(tri.noise * 19.17) * 2.0 - 1.0);
    float3 cellN = normalize(float3(-cellGrad.x + capillary.x, 1, -cellGrad.y + capillary.y));
    float facet = .65 * pow(saturate(dot(cellN,H)), 96.0);
    rgb += frame.sun_color_and_intensity.rgb * lerp(glint, sun_vis * facet, tri.fade);

    // Animated shallow-bed caustics (strongest near banks/piers, suppressed in shade).
    float ca = pow(saturate(1.0 - abs(sin(4.1 * xz.x + 0.7 * t) + 0.64 * sin(5.3 * xz.y - 1.1 * t))), 8.0);
    float bed_w = shallow_w * (1.0 - smoothstep(.10,.30,pixel_foot));
    rgb += float3(0.75, 1.0, 0.82) * (0.09 * ca * bed_w * sun_vis);

    // L0-confirmed shoreline foam along concrete banks & bridge piers (vy = 4 -> y = 2.0..2.5 m).
    int vx = int(floor(p_abs.x * 2.0));
    int vz = int(floor(p_abs.z * 2.0));
    int vy = 4;
    float d_wall = 10.0;

    if (d_north_bank < 0.40) {
        if (l0_is_solid(occ_buf, int3(vx, vy, 113))) {
            d_wall = min(d_wall, max(d_north_bank, 0.0));
        }
    }
    if (d_south_bank < 0.40) {
        if (l0_is_solid(occ_buf, int3(vx, vy, 142))) {
            d_wall = min(d_wall, max(d_south_bank, 0.0));
        }
    }

    // Bridge piers & rubble: check the 4 cardinal neighbor cells at water height.
    float fx = frac(p_abs.x * 2.0) * 0.5;
    float fz = frac(p_abs.z * 2.0) * 0.5;
    if (l0_is_solid(occ_buf, int3(vx - 1, vy, vz))) {
        d_wall = min(d_wall, fx);
    }
    if (l0_is_solid(occ_buf, int3(vx + 1, vy, vz))) {
        d_wall = min(d_wall, 0.5 - fx);
    }
    if (l0_is_solid(occ_buf, int3(vx, vy, vz - 1))) {
        d_wall = min(d_wall, fz);
    }
    if (l0_is_solid(occ_buf, int3(vx, vy, vz + 1))) {
        d_wall = min(d_wall, 0.5 - fz);
    }

    if (d_wall < 0.35) {
        float foam_fade = saturate(0.25 / max(pixel_foot, 1e-4));
        float wave_break = smoothstep(0.15, 0.55, sin(3.1 * xz.x + 0.8 * t) + 0.5 * sin(6.7 * xz.y - 1.3 * t));
        float foam = (1.0 - smoothstep(0.04, 0.32, d_wall)) * wave_break * foam_fade;
        float3 foam_col = srgb_decode(float3(182.0 / 255.0, 204.0 / 255.0, 194.0 / 255.0)) * body_mult; // #B6CCC2
        rgb = lerp(rgb, foam_col, 0.42 * foam);
    }

    float dist = length(p_rel - cam.cam_eye.xyz);
    rgb = apply_aerial_fog(rgb, dist, frame.map_and_fog.w);
    return float4(finish_opaque_srgb(rgb, i.clip_pos.xy), 1.0);
}
