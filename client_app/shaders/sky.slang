// Ramshoot Industrial Works — Procedural Sunlit Sky Dome (Fullscreen Triangle).
//
// Horizon #BDD9E8 -> Zenith #427BC3 with pow(saturate(ray.y), 0.52),
// crisp warm #FFF0CF sun disc (0.00465 rad, 1px derivative AA) + subtle halo,
// scene-linear shoulder + stationary IGN output dither.

import common;
import game_common;

[[vk::push_constant]]
ConstantBuffer<GamePush> g_pc;

ParameterBlock<BindlessHeap> g_heap;

struct SkyVsOut {
    float4 clip_pos : SV_Position;
    float2 ndc_xy   : TEXCOORD0;
};

[shader("vertex")]
SkyVsOut vs_sky(uint vertex_id : SV_VertexID) {
    SkyVsOut o;
    float2 pos = float2(
        (vertex_id == 1u) ? 3.0 : -1.0,
        (vertex_id == 2u) ? 3.0 : -1.0);
    o.clip_pos = float4(pos, 0.0, 1.0);
    o.ndc_xy = pos;
    return o;
}

[shader("fragment")]
float4 fs_sky(SkyVsOut i) : SV_Target0 {
    CameraUbo256 cam = g_heap.buffers[NonUniformResourceIndex(g_pc.camera_buf_id)].Load<CameraUbo256>(0u);
    FrameUbo160 frame = g_heap.buffers[NonUniformResourceIndex(g_pc.frame_buf_id)].Load<FrameUbo160>(0u);

    float4 wp = mul(cam.inv_view_proj, float4(i.ndc_xy, 1.0, 1.0));
    float3 world_near = wp.xyz / wp.w;
    float3 ray = normalize(world_near - cam.cam_eye.xyz);

    float3 sky = eval_sky_gradient(ray);

    float3 L = frame.sun_dir_and_span.xyz;
    float angle = atan2(length(cross(ray, L)), dot(ray, L));
    float aa = max(fwidth(angle), 1.5e-4);
    float disc = 1.0 - smoothstep(0.00465 - aa, 0.00465 + aa, angle);
    float glow = 0.045 * exp(-(angle * angle) / 0.0016);
    float3 sun_col = sky_sun_linear();

    float3 rgb = lerp(sky, sun_col * 1.35, disc) + sun_col * glow;
    return float4(finish_opaque_srgb(rgb, i.clip_pos.xy), 1.0);
}
