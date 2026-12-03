// WebGL2 adaptation of game_common, voxel_game, mesh_game and water.slang.
// Positions are metres. Quad8 and Utzon buffers come unchanged from Hirsel.
const shaderHead = '#version 300 es\nprecision highp float; precision highp int;\n';
const varyings = `out vec3 world, normal, color; out float ao; flat out int material;
uniform mat4 vp; uniform bool depthOnly;`;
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
layout(location=2) in uint tag;
uniform vec4 root[3],joint[48]; uniform vec3 primary,accent;
vec3 transformRows(vec4 p,vec4 a,vec4 b,vec4 c){return vec3(dot(p,a),dot(p,b),dot(p,c));}
void main(){int j=int(tag&255u)*3; int s=int((tag>>8u)&255u);
 vec3 p=transformRows(vec4(localPos,1),joint[j],joint[j+1],joint[j+2]);
 vec3 n=transformRows(vec4(localNormal,0),joint[j],joint[j+1],joint[j+2]);
 world=transformRows(vec4(p,1),root[0],root[1],root[2]);
 normal=normalize(transformRows(vec4(n,0),root[0],root[1],root[2]));
 color=s==0?primary:s==1?accent:s==3?vec3(.89,.87,.79):s==4?vec3(.79,.66,.56):s==6?vec3(.53):vec3(.19,.21,.21);
 material=20;ao=1.;gl_Position=vp*vec4(world,1);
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
const frag =
  shaderHead +
  `
in vec3 world,normal,color;in float ao;flat in int material;
uniform highp sampler2DShadow shadows;uniform sampler2D lettering;
uniform mat4 sunVP;uniform vec3 eye;uniform float seconds;uniform bool depthOnly;
out vec4 pixel;
const vec3 light=vec3(-.60,.70,.38);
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
void main(){if(depthOnly){pixel=vec4(1);return;}
 float vis=sun();vec3 c=color;vec2 uv=abs(normal.y)>.5?world.xz:abs(normal.x)>.5?world.zy:world.xy;
 float grain=trixel(uv);float diffuse=max(dot(normal,light),0.);
 if(material==15){pixel=vec4(mix(vec3(.77,.75,.70),vec3(244,240,232)/255.,vis),1);return;}
 if(material==14){
 vec2 d1=normalize(vec2(1,.25)),d2=normalize(vec2(.2,1));
 vec2 grad=.063*d1*cos(2.618*(dot(d1,uv)-.65*seconds))+.074*d2*cos(7.39*(dot(d2,uv)-.39*seconds));
 vec3 n=normalize(vec3(-grad.x,1,-grad.y));vec3 view=normalize(eye-world);
 float fres=.02+.98*pow(1.-max(dot(view,n),0.),5.);
 float glint=pow(max(dot(n,normalize(light+view)),0.),64.);
 float ripple=smoothstep(.058,.093,grad.x+grad.y+grain*.04)*(1.-smoothstep(.12,1.3,length(fwidth(uv))));
 c=mix(vec3(.20,.46,.49),vec3(.47,.67,.64),ripple*.6+fres*.4);
 pixel=vec4(c*(.72+.28*vis)+vec3(.30)*(glint+.12*ripple)*vis,1);return;}
 if(material==1 && normal.y<.5){
  float grass=3.82+.14*hash(floor(uv.x*16.)*vec2(1.,.21));
  c=mix(vec3(.52,.46,.36),c,smoothstep(grass-.05,grass+.05,world.y));
 }
 if(material==2||material==3){
  vec2 grid=material==2?vec2(3.6,.6):vec2(.55,.23);vec2 t=uv/grid;t.x+=material==3?mod(floor(t.y),2.)*.5:0.;
  vec2 edge=min(fract(t),1.-fract(t));vec2 pix=max(fwidth(t),vec2(.006));
  c*=1.-.14*(1.-smoothstep(0.,1.,min(edge.x/pix.x,edge.y/pix.y)))*(1.-smoothstep(.2,1.,max(pix.x,pix.y)));
 }
 if(material!=20&&abs(normal.z)>.9){
  float label=0.;
  if(world.z>78.4&&world.z<80.1)label=stamp(vec2((world.x-61.)/12.5,(10.5-world.y)/2.),0);
  if(world.z>27.9&&world.z<28.1)label=max(label,stamp(vec2((world.x-42.5)/12.,(11.-world.y)/2.6),1));
  if(world.z>56.9&&world.z<72.1&&material==10)label=max(label,stamp(vec2((world.x-60.)/8.,(12.-world.y)/1.),2));
  c=mix(c,material==10?vec3(.96,.88,.72):vec3(.16,.18,.18),label);
 }
 c+=grain*.035;c*=ao*(vec3(.62,.68,.77)+vec3(.46,.40,.31)*diffuse*vis);
 pixel=vec4(c,1);
}`;
