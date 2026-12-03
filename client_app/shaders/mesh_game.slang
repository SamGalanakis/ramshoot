import common;
import game_common;

[[vk::push_constant]]
ConstantBuffer<GamePush> g_pc;

ParameterBlock<BindlessHeap> g_heap;

struct MeshSunVsOut {
    float4 clip_pos : SV_Position;
};

struct PosedVertex {
    float3 pos;
    float3 normal;
    uint swatch;
    uint role;
    float2 uv;
    uint mesh;
};
struct AffineRows { float4 x; float4 y; float4 z; };
[ForceInline]
float3 transform(AffineRows rows, float4 p) {
    return float3(dot(rows.x,p),dot(rows.y,p),dot(rows.z,p));
}
[ForceInline]
PosedVertex posed_vertex(uint vertex, uint instance) {
    RWByteAddressBuffer verts = g_heap.buffers[NonUniformResourceIndex(g_pc.stream_a_id)];
    RWByteAddressBuffer actors = g_heap.buffers[NonUniformResourceIndex(g_pc.stream_b_id)];
    RWByteAddressBuffer joints = g_heap.buffers[NonUniformResourceIndex(g_pc.stream_c_id)];
    uint v = vertex * 32, a = instance * 96;
    uint tag = verts.Load(v+24), uv = verts.Load(v+28);
    uint jointId = tag & 255;
    AffineRows joint = joints.Load<AffineRows>((actors.Load(a+68) + jointId) * 48);
    AffineRows root = actors.Load<AffineRows>(a);
    PosedVertex o;
    o.mesh = actors.Load(a+64);
    float3 p = verts.Load<float3>(v);
    if (o.mesh == 15 && jointId == 2 && abs(p.x) > .25)
        p.z *= actors.Load<float>(a+84);
    o.pos = transform(root,float4(transform(joint,float4(p,1)),1));
    float3 n = transform(joint,float4(verts.Load<float3>(v+12),0));
    float3 x = float3(root.x.x,root.y.x,root.z.x);
    float3 y = float3(root.x.y,root.y.y,root.z.y);
    float3 z = float3(root.x.z,root.y.z,root.z.z);
    o.normal = normalize(n.x * cross(y,z) + n.y * cross(z,x) + n.z * cross(x,y)) * sign(dot(x,cross(y,z)));
    o.swatch = (tag >> 8) & 255;
    o.role = (tag >> 16) & 255;
    o.uv = float2(uv & 65535,uv >> 16) / 65535.0;
    return o;
}
[shader("vertex")]
MeshSunVsOut vs_mesh_sun(uint vertex : SV_VertexID, uint instance : SV_VulkanInstanceID) {
    FrameUbo160 f = g_heap.buffers[NonUniformResourceIndex(g_pc.frame_buf_id)].Load<FrameUbo160>(0);
    MeshSunVsOut o;
    o.clip_pos = mul(f.light_vp,float4(posed_vertex(vertex,instance).pos,1));
    return o;
}

struct MeshMainVsOut {
    float4 clip_pos : SV_Position;
    float3 p_rel    : TEXCOORD0;
    nointerpolation float3 normal : TEXCOORD1;
    nointerpolation float3 albedo : COLOR0;
    float2 uv : TEXCOORD3;
    nointerpolation uint role : TEXCOORD4;
    nointerpolation uint glyph : TEXCOORD5;
    nointerpolation float aux : TEXCOORD6;
    nointerpolation uint   mode   : TEXCOORD2;
};

[shader("vertex")]
MeshMainVsOut vs_mesh_main(
    uint vertex_id   : SV_VertexID,
    uint instance_id : SV_VulkanInstanceID)
{
    MeshMainVsOut o;
    CameraUbo256 cam = g_heap.buffers[NonUniformResourceIndex(g_pc.camera_buf_id)].Load<CameraUbo256>(0);
    RWByteAddressBuffer actors = g_heap.buffers[NonUniformResourceIndex(g_pc.stream_b_id)];
    uint base = instance_id * 96;
    PosedVertex v = posed_vertex(vertex_id,instance_id);
    float3 p_rel = v.pos, n = v.normal;
    uint colors[8] = {actors.Load(base+48),actors.Load(base+52),0xff393228,0xffd7eadf,
        0xff93adce,0xff272524,0xff898781,actors.Load(base+56)};
    uint color_rgba8 = colors[min(v.swatch,7u)];
    o.glyph = actors.Load(base+60) & 255;
    o.role = v.role;
    o.uv = v.uv;
    o.aux = actors.Load<float>(base+92);
    o.clip_pos = mul(cam.view_proj, float4(p_rel, 1.0));
    if (g_pc.mode == 2u) {
        o.clip_pos = mul(cam.proj_view_space, float4(p_rel, 1));
        p_rel = cam.cam_eye.xyz + cam.cam_right.xyz * p_rel.x + cam.cam_up.xyz * p_rel.y - cam.cam_forward.xyz * p_rel.z;
        n = cam.cam_right.xyz * n.x + cam.cam_up.xyz * n.y - cam.cam_forward.xyz * n.z;
    }
    o.p_rel    = p_rel;
    o.normal   = n;
    o.albedo   = unpack_srgb_rgba8(color_rgba8).rgb;
    o.mode     = v.mesh == 16 ? 3 : g_pc.mode;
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
    if (i.role == 1 && i.glyph != 0) {
        uint digit = i.uv.x < .5 ? i.glyph / 10 : i.glyph % 10;
        float2 uv = (float2(64 * digit,144) + float2(frac(i.uv.x*2)*63,i.uv.y*95) + .5) / float2(1024,256);
        float sdf = g_heap.textures[NonUniformResourceIndex(frame.tex_and_buf_ids0.w)].SampleLevel(g_heap.samplers[NonUniformResourceIndex(g_pc.param0)],uv,0).r;
        float aa = max(fwidth(sdf)*.5,.015);
        albedo = lerp(albedo,srgb_decode(float3(1,.98,.93)),smoothstep(.5-aa,.5+aa,sdf));
    } else if (i.role == 2) {
        albedo *= .78 + .22 * smoothstep(.2,.35,frac(i.uv.x * 18 + i.aux));
    }
    if (i.mode == 3u) {
        float2 uv = abs(n.y) > max(abs(n.x),abs(n.z)) ? p_abs.xz : (abs(n.x) > abs(n.z) ? p_abs.zy : p_abs.xy);
        Trixel chip = surface_trixel(uv);
        albedo *= 1.0 + chip.fade * (.11 * chip.noise + (chip.noise > .94 ? .1 : 0.0));
    }
    float3 lit_rgb = albedo * (combat_light(g_heap.buffers[NonUniformResourceIndex(frame.tex_and_buf_ids0.y)],frame.counts_and_buf_ids1.x,i.p_rel,n,0) + bounce + sun_diff * frame.sun_color_and_intensity.rgb * frame.sun_color_and_intensity.w);

    if (i.mode == 2 && i.role == 3) lit_rgb += albedo * i.aux * 6;
    // Viewmodel (mode == 2) skips distant aerial perspective fog.
    if (i.mode != 2u) {
        float dist = length(i.p_rel - cam.cam_eye.xyz);
        lit_rgb = apply_aerial_fog(lit_rgb, dist, frame.map_and_fog.w);
    }
    return float4(finish_opaque_srgb(lit_rgb, i.clip_pos.xy), 1.0);
}
