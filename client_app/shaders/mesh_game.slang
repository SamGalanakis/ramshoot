// Ramshoot Industrial Works — Instanced Actor Mesh & Sun Shadow Shaders.
//
// Compatible with existing 24 B vertices + 64 B instances while upgrading to the 256 B late camera
// UBO, 160 B frame UBO, 2048^2 receiver-plane PCF sun shadow, linear-light shading, enclosure
// bounce, scene-linear shoulder, stationary IGN dither, and viewmodel fog exemption (mode == 2).

import common;
import game_common;

[[vk::push_constant]]
ConstantBuffer<GamePush> g_pc;

ParameterBlock<BindlessHeap> g_heap;

struct MeshSunVsOut {
    float4 clip_pos : SV_Position;
};

[shader("vertex")]
MeshSunVsOut vs_mesh_sun(
    uint vertex_id   : SV_VertexID,
    uint instance_id : SV_VulkanInstanceID)
{
    MeshSunVsOut o;
    RWByteAddressBuffer verts = g_heap.buffers[NonUniformResourceIndex(g_pc.stream_a_id)];
    RWByteAddressBuffer insts = g_heap.buffers[NonUniformResourceIndex(g_pc.stream_b_id)];
    FrameUbo160 frame = g_heap.buffers[NonUniformResourceIndex(g_pc.frame_buf_id)].Load<FrameUbo160>(0u);

    float3 pos = verts.Load<float3>(vertex_id * 24u);
    uint base = instance_id * 64u;
    float4 r0 = insts.Load<float4>(base);
    float4 r1 = insts.Load<float4>(base + 16u);
    float4 r2 = insts.Load<float4>(base + 32u);

    float3 p_rel = float3(
        dot(r0.xyz, pos) + r0.w,
        dot(r1.xyz, pos) + r1.w,
        dot(r2.xyz, pos) + r2.w);
    o.clip_pos = mul(frame.light_vp, float4(p_rel, 1.0));
    return o;
}

struct MeshMainVsOut {
    float4 clip_pos : SV_Position;
    float3 p_rel    : TEXCOORD0;
    nointerpolation float3 normal : TEXCOORD1;
    nointerpolation float3 albedo : COLOR0;
    nointerpolation uint   mode   : TEXCOORD2;
};

[shader("vertex")]
MeshMainVsOut vs_mesh_main(
    uint vertex_id   : SV_VertexID,
    uint instance_id : SV_VulkanInstanceID)
{
    MeshMainVsOut o;
    RWByteAddressBuffer verts = g_heap.buffers[NonUniformResourceIndex(g_pc.stream_a_id)];
    RWByteAddressBuffer insts = g_heap.buffers[NonUniformResourceIndex(g_pc.stream_b_id)];
    CameraUbo256 cam = g_heap.buffers[NonUniformResourceIndex(g_pc.camera_buf_id)].Load<CameraUbo256>(0u);

    float3 pos = verts.Load<float3>(vertex_id * 24u);
    float3 nrm = verts.Load<float3>(vertex_id * 24u + 12u);
    uint base = instance_id * 64u;
    float4 r0 = insts.Load<float4>(base);
    float4 r1 = insts.Load<float4>(base + 16u);
    float4 r2 = insts.Load<float4>(base + 32u);
    uint color_rgba8 = insts.Load<uint>(base + 48u);

    float3 p_rel = float3(
        dot(r0.xyz, pos) + r0.w,
        dot(r1.xyz, pos) + r1.w,
        dot(r2.xyz, pos) + r2.w);

    float3 a0 = float3(r0.x, r1.x, r2.x);
    float3 a1 = float3(r0.y, r1.y, r2.y);
    float3 a2 = float3(r0.z, r1.z, r2.z);
    float3 c0 = cross(a1, a2);
    float det = dot(a0, c0);
    float3 n = c0 * nrm.x + cross(a2, a0) * nrm.y + cross(a0, a1) * nrm.z;
    n = normalize(n) * (det < 0.0 ? -1.0 : 1.0);

    o.clip_pos = mul(cam.view_proj, float4(p_rel, 1.0));
    if (g_pc.mode == 2u) {
        o.clip_pos = mul(cam.proj_view_space, float4(p_rel, 1));
        p_rel = cam.cam_eye.xyz + cam.cam_right.xyz * p_rel.x + cam.cam_up.xyz * p_rel.y - cam.cam_forward.xyz * p_rel.z;
        n = cam.cam_right.xyz * n.x + cam.cam_up.xyz * n.y - cam.cam_forward.xyz * n.z;
    }
    o.p_rel    = p_rel;
    o.normal   = n;
    o.albedo   = unpack_srgb_rgba8(color_rgba8).rgb;
    o.mode     = g_pc.mode;
    return o;
}

[shader("fragment")]
float4 fs_mesh_main(MeshMainVsOut i) : SV_Target0 {
    CameraUbo256 cam = g_heap.buffers[NonUniformResourceIndex(g_pc.camera_buf_id)].Load<CameraUbo256>(0u);
    FrameUbo160 frame = g_heap.buffers[NonUniformResourceIndex(g_pc.frame_buf_id)].Load<FrameUbo160>(0u);
    RWByteAddressBuffer roof_buf = g_heap.buffers[NonUniformResourceIndex(frame.counts_and_buf_ids1.z)];
    Texture2D<float4> shadow_tex = g_heap.textures[NonUniformResourceIndex(frame.tex_and_buf_ids0.x)];

    float3 n = normalize(i.normal);
    float3 p_abs = i.p_rel + frame.origin_and_time.xyz;
    float openness = eval_enclosure_openness(roof_buf, p_abs, n);
    float3 bounce = lerp(float3(0.12, 0.088, 0.070), float3(0.42, 0.36, 0.30), openness);
    if (n.y < -0.5) {
        bounce *= 0.65;
    }

    float sun_vis = eval_sun_shadow(shadow_tex, frame, i.p_rel, n);
    float3 L = frame.sun_dir_and_span.xyz;
    float ndotl = dot(n, L);
    float sun_diff = sun_vis * smoothstep(0.0, 0.08, ndotl) * max(ndotl, 0.0);

    float3 albedo = i.albedo;
    if (i.mode == 3u) {
        float2 uv = abs(n.y) > max(abs(n.x),abs(n.z)) ? p_abs.xz : (abs(n.x) > abs(n.z) ? p_abs.zy : p_abs.xy);
        Trixel chip = surface_trixel(uv);
        albedo *= 1.0 + chip.fade * (.11 * chip.noise + (chip.noise > .94 ? .1 : 0.0));
    }
    float3 lit_rgb = albedo * (bounce + sun_diff * frame.sun_color_and_intensity.rgb * frame.sun_color_and_intensity.w);

    // Viewmodel (mode == 2) skips distant aerial perspective fog.
    if (i.mode != 2u) {
        float dist = length(i.p_rel - cam.cam_eye.xyz);
        lit_rgb = apply_aerial_fog(lit_rgb, dist, frame.map_and_fog.w);
    }
    return float4(finish_opaque_srgb(lit_rgb, i.clip_pos.xy), 1.0);
}
