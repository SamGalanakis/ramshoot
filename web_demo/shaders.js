// WebGL2 adaptation of game_common, voxel_game, mesh_game and water.slang.
// Positions are metres. Quad8 and Utzon buffers come unchanged from Hirsel.
const shaderHead = '#version 300 es\nprecision highp float; precision highp int;\n';
const varyings = `out vec3 world, normal, color; out float ao; flat out int material;
uniform mat4 vp;`;
const depthVertex =
  shaderHead +
  `
layout(location=0) in uvec3 voxel;
uniform mat4 vp;
void main(){gl_Position=vp*vec4(vec3(voxel)*.5,1);}
`;
const depthFragment = shaderHead + 'void main(){}';
const quadVertex =
  shaderHead +
  varyings +
  `
layout(location=0) in uvec3 voxel;
layout(location=1) in uvec3 surface;
const vec3 normals[6]=vec3[](vec3(0,1,0),vec3(0,-1,0),vec3(1,0,0),vec3(-1,0,0),vec3(0,0,1),vec3(0,0,-1));
const vec3 colors[13]=vec3[](vec3(0),vec3(.62,.67,.47),vec3(.89,.84,.74),vec3(.73,.38,.26),
 vec3(.72,.60,.44),vec3(.35,.39,.42),vec3(.38,.51,.55),vec3(.73,.66,.5),vec3(.34,.35,.34),
 vec3(.17,.35,.63),vec3(.80,.225,.13),vec3(.19,.44,.36),vec3(.88,.66,.18));
void main(){
 normal=normals[surface.x];material=int(surface.y);color=colors[clamp(material,0,12)];
 ao=.68+.32*float(surface.z)/3.;world=vec3(voxel)*.5;
 gl_Position=vp*vec4(world,1);
}`;
const actorVertex =
  shaderHead +
  varyings +
  `
layout(location=0) in vec3 localPos; layout(location=1) in vec3 localNormal;
layout(location=2) in uint tag; layout(location=3) in uint packedUV;
uniform int number; out vec2 packUV;
uniform bool held; uniform vec4 root[3],joint[48]; uniform vec3 primary,accent;
vec3 transformRows(vec4 p,vec4 a,vec4 b,vec4 c){return vec3(dot(p,a),dot(p,b),dot(p,c));}
void main(){int j=int(tag&255u)*3; int s=int((tag>>8u)&255u);
 vec3 p=transformRows(vec4(localPos,1),joint[j],joint[j+1],joint[j+2]);
 vec3 n=transformRows(vec4(localNormal,0),joint[j],joint[j+1],joint[j+2]);
 world=transformRows(vec4(p,1),root[0],root[1],root[2]);
 normal=normalize(transformRows(vec4(n,0),root[0],root[1],root[2]));
 color=s==0?primary:s==1?accent:s==3?vec3(.89,.87,.79):s==4?vec3(.79,.66,.56):s==6?vec3(.53):vec3(.19,.21,.21);
 bool patchFace=((tag>>16u)&255u)==1u && number>0;
 vec2 uv=vec2(packedUV&65535u,packedUV>>16u)/65535.;
 packUV=(vec2((number-1)%6,(number-1)/6)+uv)/vec2(6,5);
 material=patchFace?22:held?21:20;ao=1.;gl_Position=vp*vec4(world,1);
}`;
const heldFragment =
  shaderHead +
  `
in vec3 normal,color;
uniform vec3 sunlight;
uniform float flashPower;
out vec4 pixel;
void main(){
 vec3 lit=vec3(.62,.68,.77)+vec3(.46,.40,.31)*max(dot(normal,sunlight),0.);
 pixel=vec4(color*lit+vec3(1.,.51,.12)*min(1.3,flashPower*.10)*.28,1);
}`;
const planeVertex =
  shaderHead +
  varyings +
  `
uniform bool water;
void main(){vec2 uv=vec2(gl_VertexID%2,gl_VertexID/2);
 world=water?vec3(128.*uv.x,2.2,57.+14.*uv.y):vec3(uv.x*700.-280.,-2.,uv.y*700.-280.);
 material=water?14:15;ao=1.;normal=vec3(0,1,0);color=vec3(1);gl_Position=vp*vec4(world,1);
}`;
const terrainOcclusion = `
uniform highp sampler2D terrainDepth;
uniform bool useTerrainDepth;
void clipTerrain(){
 if(useTerrainDepth && gl_FragCoord.z>=texelFetch(terrainDepth,ivec2(gl_FragCoord.xy),0).r) discard;
}`;
const sceneFragment = (backplates = false) =>
  shaderHead +
  terrainOcclusion +
  `
${backplates ? 'in vec2 packUV; uniform sampler2D numbers;' : ''}
in vec3 world,normal,color;in float ao;flat in int material;
uniform highp sampler2DShadow shadows;uniform sampler2D lettering;
uniform vec4 flash;uniform float flashPower;uniform mat4 sunVP;uniform vec3 eye;uniform float seconds;
out vec4 pixel;
uniform vec3 sunlight;
uniform float immersion;
vec3 aerial(vec3 c){
 if(immersion==0.)return c;
 float dist=length(world-eye);
 return mix(c,vec3(216.,234.,244.)/255.,immersion*(1.-exp(-.009*max(0.,dist-22.))));
}
float sun(){
 vec4 clip=sunVP*vec4(world+normal*.055,1);vec3 uv=clip.xyz/clip.w*.5+.5;
 if(any(lessThan(uv,vec3(0)))||any(greaterThan(uv,vec3(1))))return 1.;
 return texture(shadows,vec3(uv.xy,uv.z-.0003));
}
float hash(vec2 p){return fract(sin(dot(mod(p,4096.),vec2(12.9898,78.233)))*43758.5453);}
float trixel(vec2 p){vec2 cell=floor(p*16.);vec2 f=fract(p*16.);
 return (hash(cell+step(1.,f.x+f.y)*.37)-.5)*(1.-smoothstep(.018,.15,length(fwidth(p))));}
float stamp(vec2 uv,int row){
 if(any(lessThan(uv,vec2(0)))||any(greaterThan(uv,vec2(1))))return 0.;
 if(normal.z<0.)uv.x=1.-uv.x;
 return texture(lettering,vec2(uv.x,(float(row)+uv.y)/3.)).a;
}
void main(){clipTerrain();
 float vis=sun();vec3 c=color;vec2 uv=abs(normal.y)>.5?world.xz:abs(normal.x)>.5?world.zy:world.xy;
 ${backplates ? 'if(material==22)c=mix(c,vec3(.98,.95,.85),texture(numbers,packUV).a);' : ''}
 float grain=trixel(uv);float diffuse=max(dot(normal,sunlight),0.);
 if(material==15){
  vec3 paper=mix(vec3(.76,.73,.67),vec3(248,241,229)/255.,vis);
  float canal=smoothstep(56.,58.,world.z)*(1.-smoothstep(70.,72.,world.z));
  vec3 plain=mix(vec3(.59,.65,.49),vec3(.39,.64,.68),canal);
  pixel=vec4(mix(paper,aerial(plain),immersion),1);return;
 }
 if(material==14){
 vec2 d1=normalize(vec2(1,.25)),d2=normalize(vec2(.2,1));
 vec2 grad=.063*d1*cos(2.618*(dot(d1,uv)-.65*seconds))+.074*d2*cos(7.39*(dot(d2,uv)-.39*seconds));
 vec3 n=normalize(vec3(-grad.x,1,-grad.y));vec3 view=normalize(eye-world);
 float fres=.02+.98*pow(1.-max(dot(view,n),0.),5.);
 float glint=pow(max(dot(n,normalize(sunlight+view)),0.),64.);
 float ripple=smoothstep(.058,.093,grad.x+grad.y+grain*.04)*(1.-smoothstep(.12,1.3,length(fwidth(uv))));
 c=mix(vec3(.20,.46,.49),vec3(.47,.67,.64),ripple*.6+fres*.4);
 pixel=vec4(aerial(c*(.72+.28*vis)+vec3(.30)*(glint+.12*ripple)*vis),1);return;}
 if(material==1 && normal.y<.5){
  float grass=3.82+.14*hash(floor(uv.x*16.)*vec2(1.,.21));
  c=mix(vec3(.52,.46,.36),c,smoothstep(grass-.05,grass+.05,world.y));
 }
 if(material==2||material==3){
  vec2 grid=material==2?vec2(3.6,.6):vec2(.55,.23);vec2 t=uv/grid;t.x+=material==3?mod(floor(t.y),2.)*.5:0.;
  vec2 edge=min(fract(t),1.-fract(t));vec2 pix=max(fwidth(t),vec2(.006));
  c*=1.-.14*(1.-smoothstep(0.,1.,min(edge.x/pix.x,edge.y/pix.y)))*(1.-smoothstep(.2,1.,max(pix.x,pix.y)));
 }
 if(material<20&&abs(normal.z)>.9){
  float label=0.;
  if(world.z>78.4&&world.z<80.1)label=stamp(vec2((world.x-61.)/12.5,(10.5-world.y)/2.),0);
  if(world.z>27.9&&world.z<28.1)label=max(label,stamp(vec2((world.x-42.5)/12.,(8.95-world.y)/1.4),1));
  if(world.z>56.9&&world.z<72.1&&material==10)label=max(label,stamp(vec2((world.x-60.)/8.,(12.-world.y)/1.),2));
  c=mix(c,material==10?vec3(.96,.88,.72):vec3(.16,.18,.18),label);
 }
 c+=grain*.035;c*=ao*(vec3(.62,.68,.77)+vec3(.46,.40,.31)*diffuse*vis);
 float falloff=clamp(1.-length(world-flash.xyz)/max(.01,flash.w),0.,1.);
 c+=vec3(1.,.51,.12)*min(1.3,flashPower*.10)*falloff*falloff;
 pixel=vec4(aerial(c),1);
}`;

const spriteVertex =
  shaderHead +
  `
layout(location=0) in vec4 posSize;
layout(location=1) in vec4 pigment;
layout(location=2) in uint kind;
layout(location=3) in vec4 velocityAlpha;
uniform mat4 vp; uniform vec3 rightAxis,upAxis;
out vec2 uv;out vec4 ink;flat out uint shape;
void main(){
 uv=vec2(gl_VertexID%2,gl_VertexID/2)*2.-1.; shape=kind; ink=pigment;
 float size=posSize.w;vec3 p=posSize.xyz;
 if(kind==8u){gl_Position=vec4(3,3,3,1);return;}
 if(kind==1u){
   vec3 dir=velocityAlpha.xyz;
   vec2 axis=vec2(dot(dir,rightAxis),dot(dir,upAxis));
   vec2 side=length(axis)>.001?normalize(vec2(-axis.y,axis.x)):vec2(1,0);
   p+=dir*.018*uv.y+(rightAxis*side.x+upAxis*side.y)*max(.018,size)*uv.x;
 }else if(kind==7u){
   vec3 dir=normalize(velocityAlpha.xyz);
   vec2 axis=vec2(dot(dir,rightAxis),dot(dir,upAxis));
   vec2 along=length(axis)>.001?normalize(axis):vec2(0,1);
   vec2 side=vec2(-along.y,along.x);
   vec2 offset=along*uv.y*(size+.34*length(axis))+side*uv.x*size;
   p+=rightAxis*offset.x+upAxis*offset.y;
 }else{
   if(kind==0u)size*=1.35;
   p+=(rightAxis*uv.x+upAxis*uv.y)*size;
 }
 ink.a*=kind<3u?min(1.,velocityAlpha.w*3.):velocityAlpha.w*.77;
 gl_Position=vp*vec4(p,1);
}`;
const spriteFragment =
  shaderHead +
  terrainOcclusion +
  `
in vec2 uv;in vec4 ink;flat in uint shape;out vec4 pixel;
void main(){clipTerrain();
 if(shape==7u){
    float width=uv.y>.25?1.-(uv.y-.25)/.75:uv.y<-.50?.82:.55;
    if(abs(uv.x)>width)discard;
    pixel=vec4(uv.y<-.82?vec3(1.,.73,.24):ink.rgb*(1.15-.45*abs(uv.x)),1.);return;
 }
 float r=length(uv);
 if(shape==0u)r/=.72+.27*cos(atan(uv.y,uv.x)*6.);
 float a=1.-smoothstep(shape<3u?.4:.52,1.,r);
 if(a<=.01)discard;
 vec3 c=shape<3u?mix(ink.rgb,vec3(1.,.99,.85),1.-smoothstep(.0,.48,r)):ink.rgb;
 pixel=vec4(c,a*ink.a);
}`;

// Both the dome and the terrain use the direction that defines the shadow camera.
const atmosphere = `
uniform vec3 sunlight;
const vec3 horizon = vec3(216.,234.,244.)/255.;
vec3 daylight(vec3 ray) {
  float mu = dot(ray,sunlight);
  float rayleigh = 0.75*(1.+mu*mu);
  float air = exp(-4.8*max(0.,ray.y));
  vec3 sky = mix(vec3(46.,107.,184.)/255., horizon, air);
  sky += vec3(.024,.043,.063)*rayleigh*(1.-air)*(1.-max(0.,ray.y));
  const float g = .82;
  float mie = (1.-g*g)/pow(max(.01,1.+g*g-2.*g*mu),1.5);
  sky += vec3(1.,.80,.50)*(.006*mie + .037*air*max(mu,0.));
  float disc = smoothstep(.99989,.99996,mu);
  return mix(sky,vec3(1.,.99,.91),disc);
}`;
const skyVertex =
  shaderHead +
  `
uniform vec3 forward, horizontal, vertical;
out vec3 direction;
void main(){
  vec2 uv=vec2((gl_VertexID<<1)&2,gl_VertexID&2)*2.-1.;
  direction=forward+uv.x*horizontal+uv.y*vertical;
  gl_Position=vec4(uv,.9999999,1);
}`;
const skyFragment =
  shaderHead +
  atmosphere +
  `
in vec3 direction;
uniform float immersion;
out vec4 pixel;
void main(){
  vec3 ray=normalize(direction);
  vec3 sky=daylight(ray);
  // The distant ridgeline sits in the same haze as the river plain.
  float ridge=.025+.018*sin(19.*ray.x+7.*ray.z)+.008*sin(41.*ray.z-23.*ray.x);
  sky=mix(vec3(.74,.82,.85),sky,smoothstep(ridge-.002,ridge+.002,ray.y));
  sky=mix(horizon,sky,smoothstep(-.012,.025,ray.y));
  pixel=vec4(mix(vec3(248,241,229)/255.,sky,immersion),1);
}`;
const cloudVertex =
  shaderHead +
  atmosphere +
  `
layout(location=0) in vec3 center;
layout(location=1) in vec3 extent;
layout(location=2) in vec2 anchor;
layout(location=3) in float faceVertex;
uniform mat4 vp;
uniform vec3 eye;
uniform float seconds, immersion;
out vec3 tint;
void main(){
  int vertex=int(faceVertex), face=vertex/6, corner=int[6](0,1,2,2,1,3)[vertex%6];
  vec2 uv=vec2(corner%2,corner/2)*2.-1.;
  float side=float(face%2)*2.-1.;
  vec3 n=face<2?vec3(side,0,0):face<4?vec3(0,side,0):vec3(0,0,side);
  vec3 p=center+(n+(face<2?vec3(0,uv):face<4?vec3(uv.x,0,uv.y):vec3(uv,0)))*extent;
  vec2 drift=vec2(.7,.12)*seconds;
  p.xz+=drift+floor((eye.xz-anchor-drift+512.)/1024.)*1024.;
  vec3 ray=normalize(p-eye);
  vec3 lit=mix(vec3(.77,.82,.86),vec3(1.,.967,.90),.25+.75*max(dot(n,sunlight),0.));
  float haze=.14+.86*smoothstep(360.,510.,length(p.xz-eye.xz));
  tint=mix(daylight(ray),lit,immersion*(1.-haze));
  gl_Position=vp*vec4(p,1);
}`;
const cloudFragment =
  shaderHead +
  terrainOcclusion +
  `
in vec3 tint; out vec4 pixel;
void main(){clipTerrain(); pixel=vec4(tint,1); }`;

const cacheVertex =
  shaderHead +
  `
void main(){
 vec2 uv=vec2((gl_VertexID<<1)&2,gl_VertexID&2)*2.-1.;
 gl_Position=vec4(uv,0,1);
}`;
const cacheFragment =
  shaderHead +
  `
uniform sampler2D terrainColor;
out vec4 pixel;
void main(){
 ivec2 at=ivec2(gl_FragCoord.xy);
 pixel=texelFetch(terrainColor,at,0);
}`;
