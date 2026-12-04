import common;
import game_common;

[[vk::push_constant]] ConstantBuffer<GamePush> g_pc;
ParameterBlock<BindlessHeap> g_heap;

struct FxVertex {
    float4 clip : SV_Position;
    float2 uv : TEXCOORD0;
    float3 pos : TEXCOORD1;
    nointerpolation float4 color : COLOR0;
    nointerpolation uint kind : TEXCOORD2;
    nointerpolation float age : TEXCOORD3;
    nointerpolation float roll : TEXCOORD4;
};

[shader("vertex")]
FxVertex vs_fx(uint vertex : SV_VertexID, uint inst : SV_VulkanInstanceID) {
    CameraUbo256 cam = g_heap.buffers[NonUniformResourceIndex(g_pc.camera_buf_id)].Load<CameraUbo256>(0);
    FrameUbo160 f = g_heap.buffers[NonUniformResourceIndex(g_pc.frame_buf_id)].Load<FrameUbo160>(0);
    bool solid = g_pc.mode == 1;
    uint id = g_heap.buffers[NonUniformResourceIndex(g_pc.stream_b_id)].Load(4 * (solid ? inst/6 : inst));
    RWByteAddressBuffer stream = g_heap.buffers[NonUniformResourceIndex(g_pc.stream_a_id)];
    uint off = id*64;
    float4 birth = stream.Load<float4>(off), velocity = stream.Load<float4>(off+16), accel = stream.Load<float4>(off+32);
    uint4 tags = stream.Load<uint4>(off+48);
    uint kind = tags.y;
    float t = clamp(f.origin_and_time.w-birth.w,0,velocity.w), age = t/velocity.w;
    float size = lerp(accel.w,asfloat(tags.w),age);
    float3 center = birth.xyz + t * (velocity.xyz + .5*t*accel.xyz);
    float2 uv = float2(vertex==1 || vertex==2 ? 1 : 0, vertex>=2 ? 1 : 0)*2-1;
    float3 right = cam.cam_right.xyz, up = cam.cam_up.xyz;
    float roll = float(tags.z & 255) * .02454 + t * (solid ? 15 : .6);
    float3 pos;
    if (solid) {
        if (kind == 5) {
            float2 bounce = g_heap.buffers[NonUniformResourceIndex(g_pc.stream_c_id)].Load<float2>(id*8);
            if (bounce.y >= 0 && t > bounce.y) {
                float dt = t-bounce.y;
                center.y = max(bounce.x,bounce.x - .28 * (velocity.y+accel.y*bounce.y)*dt + .5*accel.y*dt*dt);
            }
        }
        uint face = inst % 6;
        float side = (face & 1) != 0 ? 1 : -1;
        float3 local = face<2 ? float3(side,uv) : (face<4 ? float3(uv.x,side,uv.y) : float3(uv,side));
        local *= float3(.48,.43,1.7)*size;
        local.xy = float2(local.x*cos(roll)-local.y*sin(roll),local.x*sin(roll)+local.y*cos(roll));
        local.yz = float2(local.y*cos(roll*.7)-local.z*sin(roll*.7),local.y*sin(roll*.7)+local.z*cos(roll*.7));
        pos = center+local;
    } else if (kind == 8) {
        // Glass shard: a tumbling flat card; after its ground hit it rests flat on the plane.
        float2 contact = g_heap.buffers[NonUniformResourceIndex(g_pc.stream_c_id)].Load<float2>(id*8);
        float spin = float((tags.z >> 8) & 255) * .02454;
        float3 a = float3(cos(roll*9+spin), sin(roll*9+spin)*cos(roll*6), sin(roll*9+spin)*sin(roll*6));
        float3 b = normalize(cross(a, float3(sin(spin), .6, cos(spin))));
        if (contact.y >= 0 && t > contact.y) {
            float th = contact.y;
            center = birth.xyz + th*(velocity.xyz + .5*th*accel.xyz);
            center.xz += velocity.xz*.06*(1-exp(-(t-th)*9));
            center.y = contact.x + .012;
            a = float3(cos(spin),0,sin(spin));
            b = float3(-sin(spin),0,cos(spin));
        }
        pos = center + (a*uv.x + b*uv.y)*size;
    } else if (kind == 6) {
        pos = birth.xyz + (uv.x*velocity.xyz+uv.y*accel.xyz)*size;
    } else if (kind <= 1) {
        float3 axis = normalize(velocity.xyz+float3(0,0,.00001));
        float3 across = cross(cam.cam_forward.xyz,axis);
        across = dot(across,across) < .0001 ? right : normalize(across);
        if (kind==0 && tags.z==1) across = cross(axis,across);
        if (kind==0) pos = birth.xyz + axis*(uv.y+1)*size*2.7 + across*uv.x*size*(.6-.42*uv.y);
        else pos = center - axis*(uv.y+1)*min(1.0,length(velocity.xyz)*t*.5) + across*uv.x*size;
    } else {
        float2 spun = float2(uv.x*cos(roll)-uv.y*sin(roll),uv.x*sin(roll)+uv.y*cos(roll));
        pos = center + (right*spun.x + up*spun.y)*size;
    }
    FxVertex o;
    o.clip=mul(cam.view_proj,float4(pos,1)); o.uv=uv; o.pos=pos;
    o.color=unpack_srgb_rgba8(tags.x); o.kind=kind; o.age=age; o.roll=roll;
    return o;
}

[shader("fragment")]
float4 fs_fx(FxVertex i) : SV_Target0 {
    FrameUbo160 f = g_heap.buffers[NonUniformResourceIndex(g_pc.frame_buf_id)].Load<FrameUbo160>(0);
    CameraUbo256 cam = g_heap.buffers[NonUniformResourceIndex(g_pc.camera_buf_id)].Load<CameraUbo256>(0);
    float radius = length(i.uv);
    float alpha=i.color.a;
    float3 rgb=i.color.rgb;
    if(i.kind==6) {
        alpha *= (1-smoothstep(.94,1,radius))*(.16+.5*radius+.25*cos(4*atan2(i.uv.y,i.uv.x)+i.roll));
    } else if (i.kind==0 || i.kind==1) {
        alpha *= (1-smoothstep(.55,1,abs(i.uv.x)))*(1-i.age);
        rgb = lerp(float3(1,.95,.71),rgb,saturate(abs(i.uv.x)+i.age));
    } else if (i.kind==8) {
        float3 n = normalize(cross(ddx(i.pos),ddy(i.pos)));
        float3 v = normalize(cam.cam_eye.xyz-i.pos);
        float3 l = f.sun_dir_and_span.xyz;
        float glint = pow(saturate(dot(reflect(-v,n),l)),48.0);
        float edge = abs(i.uv.x)*.85 + abs(i.uv.y) + .35*i.uv.x*i.uv.y;
        alpha *= (1-smoothstep(.78,.9,edge)) * saturate((1-i.age)*4);
        rgb = rgb*(.45+.35*abs(dot(n,l))) + f.sun_color_and_intensity.rgb*glint*1.6;
        alpha = saturate(alpha + glint*alpha*1.5);
    } else if (i.kind==3 || i.kind==4) {
        float edge = radius + .08*cos(6*atan2(i.uv.y,i.uv.x)+i.roll);
        alpha *= (1-smoothstep(.62,1,edge))*(1-i.age);
        float3 n = normalize(-cam.cam_forward.xyz+cam.cam_right.xyz*i.uv.x+cam.cam_up.xyz*i.uv.y);
        rgb *= .7+.3*saturate(dot(n,f.sun_dir_and_span.xyz)) +
            combat_light(g_heap.buffers[NonUniformResourceIndex(f.tex_and_buf_ids0.y)],f.counts_and_buf_ids1.x,i.pos,n,.35);
    } else {
        rgb *= .6+.4*abs(dot(normalize(cross(ddx(i.pos),ddy(i.pos))),f.sun_dir_and_span.xyz));
    }
    return float4(finish_opaque_srgb(rgb,i.clip.xy),saturate(alpha));
}
