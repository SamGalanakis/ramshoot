// Ramshoot Industrial Works — Floating Blocky Voxel Clouds.
//
// 32 seeded clusters x 3-4 joined rectangular blocks (<=128 boxes) at 120-180 m on a 1,024 m
// periodic xz tile, drifting (0.7, 0, 0.12) m/s, wrapped per-cluster around the eye, fading to
// sky over [410, 480] m, rendered in the (0, 0.009] viewport depth band with a 2 km far plane.

import common;
import game_common;

[[vk::push_constant]]
ConstantBuffer<GamePush> g_pc;

ParameterBlock<BindlessHeap> g_heap;

struct CloudVsOut {
    float4 clip_pos    : SV_Position;
    float3 normal      : TEXCOORD0;
    float3 ray_dir     : TEXCOORD1;
    float  horiz_dist  : TEXCOORD2;

};

[shader("vertex")]
CloudVsOut vs_clouds(
    uint vertex_id   : SV_VertexID,
    uint instance_id : SV_VulkanInstanceID)
{
    CloudVsOut o;
    CameraUbo256 cam = g_heap.buffers[NonUniformResourceIndex(g_pc.camera_buf_id)].Load<CameraUbo256>(0u);
    FrameUbo160 frame = g_heap.buffers[NonUniformResourceIndex(g_pc.frame_buf_id)].Load<FrameUbo160>(0u);

    RWByteAddressBuffer boxes = g_heap.buffers[NonUniformResourceIndex(g_pc.stream_a_id)];

    uint face = instance_id % 6u;
    float2 uv = float2(vertex_id == 1 || vertex_id == 2 ? 1 : 0, vertex_id >= 2 ? 1 : 0) - 0.5;
    float side = (face & 1u) != 0 ? 1.0 : -1.0;
    float3 v_nrm = face < 2 ? float3(side,0,0) : (face < 4 ? float3(0,side,0) : float3(0,0,side));
    float3 v_pos = v_nrm * 0.5 + (face < 2 ? float3(0,uv) : (face < 4 ? float3(uv.x,0,uv.y) : float3(uv,0)));
    CloudBox32 box = boxes.Load<CloudBox32>((instance_id / 6u) * 32u);

    float t = frame.origin_and_time.w;
    float2 drift = float2(0.7, 0.12) * t;
    float3 eye_abs = cam.cam_eye.xyz + frame.origin_and_time.xyz;

    // Unpack cluster anchor xz (stored in 1/64 m fixed-point in [0, 1024)) so every box in a
    // cluster wraps as a single unit around the eye across the 1,024 m tile boundary.
    float2 anchor = float2(
        float(box.cluster_seed & 65535u) * (1.0 / 64.0),
        float((box.cluster_seed >> 16u) & 65535u) * (1.0 / 64.0));
    float2 anchor_drifted = anchor + drift;
    float2 wrap_shift = floor((eye_abs.xz - anchor_drifted + 512.0) * (1.0 / 1024.0)) * 1024.0;

    float3 box_center_abs = float3(
        box.center.x + drift.x + wrap_shift.x,
        box.center.y,
        box.center.z + drift.y + wrap_shift.y);
    float3 world_abs = box_center_abs + v_pos * (box.half_extent * 2.0);
    float3 delta = world_abs - eye_abs;

    // Transform into right-handed view space (-Z forward) and project with a 2 km far plane.
    float vx = dot(delta, cam.cam_right.xyz);
    float vy = dot(delta, cam.cam_up.xyz);
    float vz = -dot(delta, cam.cam_forward.xyz);

    float px = cam.proj_view_space[0][0];
    float py = cam.proj_view_space[1][1];
    float z_near = 1.0;
    float z_far = 2000.0;
    float r = z_near / (z_far - z_near);

    o.clip_pos = float4(
        vx * px,
        vy * py,
        vz * r + z_far * r,
        -vz);
    o.normal = v_nrm;
    o.ray_dir = delta;
    o.horiz_dist = length(delta.xz);

    return o;
}

[shader("fragment")]
float4 fs_clouds(CloudVsOut i) : SV_Target0 {
    FrameUbo160 frame = g_heap.buffers[NonUniformResourceIndex(g_pc.frame_buf_id)].Load<FrameUbo160>(0u);
    float3 n = normalize(i.normal);
    float3 L = frame.sun_dir_and_span.xyz;

    float3 col_top   = srgb_decode(float3(255.0 / 255.0, 247.0 / 255.0, 232.0 / 255.0)); // #FFF7E8
    float3 col_side  = srgb_decode(float3(233.0 / 255.0, 225.0 / 255.0, 220.0 / 255.0)); // #E9E1DC
    float3 col_under = srgb_decode(float3(209.0 / 255.0, 207.0 / 255.0, 209.0 / 255.0)); // #D1CFD1

    float3 cloud_rgb;
    if (n.y > 0.5) {
        cloud_rgb = col_top;
    } else if (n.y < -0.5) {
        cloud_rgb = col_under;
    } else {
        float sun_side = 0.5 + 0.5 * dot(n, L);
        cloud_rgb = lerp(col_under, col_side, 0.35 + 0.65 * sun_side);
    }

    float fade = smoothstep(410.0, 480.0, i.horiz_dist);
    float3 sky_rgb = eval_sky_gradient(normalize(i.ray_dir));
    float3 rgb = lerp(cloud_rgb, sky_rgb, fade);
    return float4(finish_opaque_srgb(rgb, i.clip_pos.xy), 1.0);
}
