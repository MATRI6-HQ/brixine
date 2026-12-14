'use strict'
const T=THREE, $=s=>document.querySelector(s), $$=s=>document.querySelectorAll(s)
let seed=8293
const rand=()=>((seed=Math.imul(1664525,seed)+1013904223>>>0)/4294967296)
const scene=new T.Scene(),camera=new T.PerspectiveCamera(31,1,.1,150),canvas=$('#scene')
const renderer=new T.WebGLRenderer({canvas,alpha:true,antialias:true,powerPreference:'high-performance'})
renderer.shadowMap.enabled=true
renderer.shadowMap.type=T.PCFSoftShadowMap
renderer.shadowMap.autoUpdate=false
const sun=new T.DirectionalLight(0xffdeb0,2.45),sky=new T.HemisphereLight(0xe4f0ff,0xd7a282,1.65)
sun.castShadow=true
Object.assign(sun.shadow.camera,{left:-15,right:15,top:16,bottom:-13,near:.1,far:70})
sun.shadow.mapSize.set(2048,2048);sun.shadow.normalBias=.022;sun.shadow.bias=-.0002
scene.add(sun,sky)
const root=new T.Group();scene.add(root)
const basic=new T.MeshLambertMaterial(),brick=new T.MeshLambertMaterial(),light=new T.MeshBasicMaterial({color:0xffce84}),water=new T.MeshPhongMaterial({color:0x308b96,shininess:95}),leaf=new T.MeshLambertMaterial({})
const materials={wood:basic,solid:basic,brick,light,water,leaf}
const groups={},cube=new T.BoxGeometry(),temp=new T.Object3D(),tint=new T.Color()
let layer=0,order=.1
function box(x,y,z,w,h,d,color,type='solid',ay=0,az=0,ax=0){
 const jitter=rand()
 ;(groups[type]??=[]).push({x,y,z,w,h,d,color,ay,az,ax,layer,jitter,order})
}
const stone=0xe8d7bc,metal=0x282d2d,oak=0x9f5c31,coal=0x182430,ivory=0xffefd3
function slab(x,y,z,w,d){box(x,y,z,w,.24,d,stone);box(x,y-.16,z,w-.09,.09,d-.09,metal);box(x,y-.22,z,w-.28,.04,d-.28,oak)}
function rear(x,z,len){
 box(x,1.46,z+.03,len,2.92,.08,0xd9b297,'light')
 for(let j=0;j<=6;j++)box(x-len/2+j*len/6,1.48,z-.04,.065,2.94,.11,metal)
 for(let h of [.1,.96,2.55,2.94])box(x,h,z-.05,len,.1,.14,metal)
 box(x,.48,z-.07,len,.89,.1,oak);box(x,2.93,z-.25,len+.26,.095,.6,stone)
}
function wall(x,z,len,along=false,screen=false,bottom=0,rows=15){
 for(let j=0;j<rows;j++){
  order=.105+layer*.31+j*.014
  let n=Math.round(len/.48),s=len/n
  for(let k=0;k<n+(j%2);k++){
   if(screen&&j>0&&j<rows-1&&k>0&&k<n-1&&(k+j*2)%3===0)continue
   let start=Math.max(0,k-j%2*.5),end=Math.min(n,k+1-j%2*.5)
   let c=((start+end)*s-len)/2,l=(end-start)*s-.02
   let v=(.70+rand()*.29)*(.72+.28*Math.sin(Math.PI*(j+2)/19))
   box(x+(along?0:c),bottom+.102+j*.202,z+(along?c:0),along?.245:l,.19,along?l:.245,new T.Color(v,v*(.86+rand()*.18),v*.9),'brick')
  }
 }
}
function pane(x,z,len,along=false){
 const put=(dx,y,dz,w,h,d,c,t)=>box(x+(along?dz:dx),y,z+(along?dx:dz),along?d:w,h,along?w:d,c,t)
 put(0,1.48,-.18,len,2.96,.04,0xffe6b6,'light')
 for(let k=0;k<=len*6;k++)put(-len/2+k/6,1.48,-.145,.028,2.9,.033,0xd6aa79)
 for(let k=0;k<=Math.round(len/1.12);k++)put(-len/2+len*k/Math.round(len/1.12),1.5,0,.085,3,.11,metal)
 for(let y of [.06,2.55,2.96])put(0,y,0,len,.085,.12,metal)
}
function sofa(x,z){
 box(x,.23,z,2.75,.31,1.04,0x80634a)
 box(x,.61,z-.44,2.76,.62,.2,ivory)
 for(let i=-1;i<=1;i++){box(x+i*.82,.46,z,.79,.19,.76,stone);box(x+i*.82,.75,z-.3,.79,.53,.21,stone,'solid',0,0,-.13)}
 for(let i of [-1,1])box(x+i*1.32,.5,z,.21,.49,1.04,ivory)
 box(x,.035,z+.41,3.35,.04,1.64,0xc3a98b)
 box(x,.26,z+.94,1.36,.14,.4,oak);box(x,.13,z+.94,.92,.25,.33,coal)
}
function tree(x,z,h){
 const y=h*.68
 box(x,y/2,z,.13,y,.14,0x533e2d,'wood')
 for(let i=0;i<12;i++){
  let a=i*2.4,r=(.09+rand()*.18)*h
  let dx=Math.cos(a)*r,dz=Math.sin(a)*r,dy=h*(.16+rand()*.23)
  let o=new T.Object3D();o.quaternion.setFromUnitVectors(new T.Vector3(0,1,0),new T.Vector3(dx,dy,dz).normalize())
  box(x+dx/2,h*.41+dy/2,z+dz/2,.065,Math.hypot(dx,dy,dz),.065,0x59422d,'wood',o.rotation.y,o.rotation.z,o.rotation.x)
  for(let j=0;j<17;j++){
   let s=(.035+rand()*.093)*h
   box(x+dx+(rand()-.5)*h*.23,h*.41+dy+rand()*.16*h,z+dz+(rand()-.5)*h*.23,s*1.2,s*.80,s*1.1,[0x263f35,0x4b5e3b,0x687e4b,0x879257,0x263f32][Math.floor(rand()*5)],'leaf',rand(),rand())
  }
 }
}
layer=-1;order=.01
box(0,-.6,0,14.5,.33,10.5,coal)
box(0,-.42,0,14.95,.06,10.95,0xb7825b)
box(0,-.24,0,15,.32,11,0x34434a)
box(0,-.085,0,14.92,.04,10.92,0x42553d)
for(let i=0;i<13;i++)for(let j=0;j<8;j++)box(-6+i,-.055,-4+j,.989,.104,.986,0xc5b9a2)
for(let i=0;i<4;i++)box(-2.85,-.005-i*.044,3.65+i*.47,3.65,.28-i*.04,.48,stone)
for(let i=0;i<35;i++)box(2.34+i*.108,.02,4.24,.099,.1,1.52,oak)
box(.65,.018,4.21,3.08,.17,1.97,stone)
box(.65,.112,4.21,2.87,.06,1.72,0xffffff,'water')
for(let i=0;i<34;i++)box(-.58+rand()*2.45,.145,3.5+rand()*1.41,.05+rand()*.33,.008,.012,0x95cbd1)
order=.55
tree(-6.35,1.95,5.5);tree(6.31,-3.53,5.2);tree(5.9,4,3.25)
for(let i=0;i<140;i++){
 let s=.16+rand()*.48
 box(i<70?6.55+rand()*.5:-6.7+rand()*.5,s*.26,-4.9+rand()*9.8,s,s,s,rand()<.5?0x69804a:0x3a553a,'leaf',rand(),rand())
}
layer=0;order=.12
box(0,0,-.46,11.36,.13,6.93,0xb68b66)
wall(-4.28,-3.8,2.65);wall(0,-3.8,1.6);wall(4.21,-3.8,2.78);rear(-1.875,-3.8,2.15);rear(1.81,-3.8,2.02);wall(-5.5,-.5,6.6,true);wall(5.5,-2.5,2.65,true);wall(5.5,2.26,1.36,true)
wall(-4.24,2.81,2.55);wall(4.59,2.81,2);wall(-1.97,-1.1,5.36,true);wall(1.77,-2.19,3.3,true)
wall(3.65,-.54,3.65);wall(-3.7,-1.22,3.6)
order=.31
pane(5.5,.2,2.8,true);pane(.87,1.36,5.62);pane(-3.73,-.94,3.3)
sofa(.8,1.98)
for(let x of [-2.55,3.51,5.46])box(x,1.5,2.82,.14,3,.14,metal)
for(let i=0;i<13;i++)box(-2.91+i*.092,1.45,2.31,.067,2.9,.09,oak)
box(-2.23,1.34,2.38,.05,.78,.1,ivory)
for(let i=0;i<11;i++)box(-4.7+i*.22,.17+i*.128,-2.44,.225,.3,1,stone)
box(0,.45,-3.22,3.37,.9,.88,oak);box(0,.94,-3.22,3.48,.1,.96,stone)
box(.06,.44,-1.5,2.3,.88,.83,stone)
box(3.66,.45,-2.73,2,.89,.75,oak)
for(let x of [-5.06,4.13]){
 box(x,1.78,3,.13,.72,.16,metal);box(x,1.78,3.09,.085,.58,.04,0xffffff,'light')
}
layer=1;order=.38
slab(.06,.02,-.24,11.99,7.7)
wall(-4.78,-3.5,1.22);wall(-.25,-3.5,2.3);wall(4.15,-3.5,1.46);rear(-2.78,-3.5,2.78);rear(2.16,-3.5,2.52);wall(-5.29,-.45,6.1,true);wall(-3.4,2.58,3.98,false,true);wall(-1.5,.8,3.7,true)
wall(3.76,1.47,2.38);wall(4.87,-.98,5.11,true,true)
wall(1.7,-1.68,3.44,true);wall(-.1,-.68,3.48)
order=.59
pane(.55,.94,4.16);pane(3.17,-.52,2.76)
box(-3.47,.39,-.75,2.58,.38,3,ivory)
box(-3.47,.67,-1.93,2.65,1.18,.23,oak)
for(let i=0;i<20;i++)box(-1.3+i*.19,.54,3.12,.039,1,.043,metal)
box(.52,1.06,3.12,3.81,.07,.09,metal)
for(let i=0;i<18;i++)box(2.76+i*.12,1.54,2.82,.052,3,.18,oak)
for(let x of [-1.46,2.54,4.87])box(x,1.52,2.83,.16,3,.16,metal)
for(let i=0;i<2;i++){box(-.49+i*1.85,.43,2,.95,.42,.89,stone);box(-.49+i*1.85,.76,1.68,.95,.48,.2,ivory)}
layer=2;order=.71
slab(-.42,0,-.79,10.6,6.42)
box(-.42,.124,-.78,10.2,.04,6.06,0xaf9b83)
for(let i=0;i<28;i++)box(-1.5+i*.24,.01,2.87,.116,.215,1.5,oak)
box(1.7,.01,3.57,6.67,.22,.14,metal)
for(let i=0;i<2;i++)box(-.42,.21,-3.93+6.28*i,10.54,.26,.12,stone)
for(let i=0;i<2;i++)box(-5.62+10.4*i,.21,-.78,.12,.26,6.3,stone)
box(-3.58,.39,-1.55,2.6,.46,2.78,metal)
for(let i=0;i<4;i++)box(-4.52+i*.63,.64,-1.55,.57,.055,2.65,0x5d858c)

// One animation clock drives the visible geometry and its shadow pass.
const rig={beat:{value:1},sectionCut:{value:0},separation:{value:0},warmth:{value:0}}
const clamp=x=>Math.max(0,Math.min(1,x)),smooth=x=>x*x*(3-2*x)
const ease=(a,b,x)=>smooth(clamp((x-a)/(b-a)))
const vertexMotion=`
attribute vec4 cue;
varying vec3 surface;
attribute vec4 lift;
uniform float beat, sectionCut, separation;
varying float settling;
mat4 assemble(mat4 piece){
 float u=clamp((beat-cue.x)*cue.y,0.,1.);
 float time=u*u*(3.-2.*u);
 float remain=1.-time;
 float story=max(0.,cue.z);
 float retract=smoothstep(.01,.22,sectionCut);
 float isUpper=step(.5,story);
 float vanish=max(isUpper,step(2.5,cue.w));
 float show=1.-smoothstep(.84,1.,retract)*vanish;
 float h=1.-smoothstep(.22,1.,sectionCut)*.994;
 float grounded=1.-step(.1,abs(cue.z));
 float rise=mix(1.,h,grounded)*(1.-retract*isUpper);
 vec3 center=piece[3].xyz;
 center.y=center.y*rise+story*(3.23+3.*separation)-retract*3.21*max(story-1.,0.);
 center+=lift.xyz*remain*remain;
 float scale=smoothstep(.0,.42,u)*show;
 float sy=scale*rise;
 if(cue.w==1.){
   // Rigid courses slide down into the running bond.
   float angle=lift.w*remain;
   float s=sin(angle),c=cos(angle);
   mat3 rot=mat3(c,0.,s,0.,1.,0.,-s,0.,c);
   piece[0].xyz=rot*piece[0].xyz;
   piece[2].xyz=rot*piece[2].xyz;
 }else if(cue.w==2.){
   // Vertical frames grow from their sills.
   center.y-=length(piece[1].xyz)*remain*.5;
   sy*=time;
 }else if(cue.w==3.){
   center.y*=time*(1.-retract);
 }
 piece[0].xyz*=scale;
 piece[1].xyz*=sy;
 piece[2].xyz*=scale;
 piece[3].xyz=center;
 surface=center+mat3(piece)*position;settling=4.*time*remain;
 return piece;
}
`
function animateShader(shader){
 Object.assign(shader.uniforms,rig)
 shader.vertexShader=vertexMotion+shader.vertexShader.replace('#include <begin_vertex>',`
 #include <begin_vertex>
 mat4 moving=assemble(instanceMatrix);
 #define instanceMatrix moving
 `)
 shader.fragmentShader='varying vec3 surface; varying float settling; uniform float beat, warmth;\n'+shader.fragmentShader.replace('#include <opaque_fragment>',`
 outgoingLight+=vec3(.32,.104,.024)*settling;
 ${this===light?`
 float delay=.734+.008*(surface.x+5.)+.009*max(surface.y,0.);
 float illumination=smoothstep(delay,delay+.092,beat);
 float falloff=.78+.22*cos(surface.y*1.945);
 outgoingLight=mix(vec3(.033,.07,.102),outgoingLight*falloff*1.42,illumination);
 `:''}
 ${this===brick?`
 float reveal=1.-smoothstep(.06,.8,mod(surface.y,3.23));
 outgoingLight*=1.-reveal*.24;
 outgoingLight+=vec3(.145,.05,.008)*warmth*pow(max(0.,(mod(surface.y,3.23)-1.8)*.8),3.);
 `:''}
 #include <opaque_fragment>
 `)
}
const depth=new T.MeshDepthMaterial({depthPacking:T.RGBADepthPacking})
depth.onBeforeCompile=animateShader
function choreography(b,type){
 const {x,y,z,layer:L,jitter:r}=b
 const sweep=clamp(.48+.046*x+.033*z),level=L===1?.306:0
 let start=.08,duration=.1,dx=0,dy=0,dz=0,twist=0,kind=0
 if(type==='brick'){
  start=.136+level+.044*y+.056*sweep+.0018*r
  duration=.105;kind=1
  dx=x*.085;dz=z*.10;dy=2.05+.08*r;twist=(x+z)*.014
 }else if(type==='wood'||type==='leaf'){
  kind=3;start=.66+.07*sweep+.012*y+r*.035;duration=.158
 }else if(L===-1){
  start=b.w>10?.015:.067+.065*sweep;duration=.106;dy=b.w>10?-.38:-.19
 }else if(L===2||L===1&&y<.1&&b.w>8){
  start=L===1?.354:.66
  if(L===2&&z>2.46)start=.723+.009*(x+1.5)
  else if(L===2&&y>.3)start=.749
  duration=.135;dy=2.38
 }else if(L===0&&b.w>10){
  start=.086;duration=.07;dy=-.2
 }else{
  start=.18+level+.08*sweep+Math.max(0,y-b.h*.5)*.024
  duration=.122;kind=b.h>1?2:0;dy=kind===2?0:.44
 }
 return [start,1/duration,L,kind,dx,dy,dz,twist]
}
// Recessed lighting beneath both cantilevers.
layer=1
box(.06,-.215,3.5,11.78,.032,.047,0xffe6bb,'light')
layer=2
box(-.42,-.224,2.285,10.36,.038,.056,0xffeac5,'light')
const meshes={}
for(let [type,list] of Object.entries(groups)){
 const geometry=type==='leaf'?new T.IcosahedronGeometry(1,0):cube.clone()
 const mesh=meshes[type]=new T.InstancedMesh(geometry,materials[type],list.length)
 mesh.castShadow=type!=='light';mesh.receiveShadow=type!=='light';mesh.frustumCulled=false
 mesh.material.onBeforeCompile=animateShader
 mesh.customDepthMaterial=depth
 const cues=[],offsets=[]
 list.forEach((b,i)=>{
  const params=choreography(b,type)
  cues.push(...params.slice(0,4));offsets.push(...params.slice(4))
  temp.position.set(b.x,b.y,b.z);temp.rotation.set(b.ax,b.ay,b.az)
  temp.scale.set(b.w,b.h,b.d);temp.updateMatrix();mesh.setMatrixAt(i,temp.matrix)
  mesh.setColorAt(i,tint.set(b.color))
 })
 geometry.setAttribute('cue',new T.InstancedBufferAttribute(new Float32Array(cues),4))
 geometry.setAttribute('lift',new T.InstancedBufferAttribute(new Float32Array(offsets),4))
 root.add(mesh)
}
function pose(time,cut,split){
 rig.beat.value=time;rig.sectionCut.value=cut;rig.separation.value=split
 renderer.shadowMap.needsUpdate=true
}


// Floating drafting dust: a few hundred cyan motes catching the light.
window.dust=(()=>{
 const n=420,pos=new Float32Array(n*3)
 for(let i=0;i<n;i++){pos[i*3]=(rand()-.5)*26;pos[i*3+1]=rand()*9-.3;pos[i*3+2]=(rand()-.5)*20}
 const c=document.createElement('canvas');c.width=c.height=32
 const g=c.getContext('2d'),r=g.createRadialGradient(16,16,0,16,16,16);r.addColorStop(0,'rgba(255,255,255,1)');r.addColorStop(1,'rgba(255,255,255,0)');g.fillStyle=r;g.fillRect(0,0,32,32)
 const pts=new T.Points(new T.BufferGeometry().setAttribute('position',new T.BufferAttribute(pos,3)),new T.PointsMaterial({size:.09,map:new T.CanvasTexture(c),color:0x9fe6f4,transparent:true,opacity:.5,depthWrite:false,blending:T.AdditiveBlending}))
 scene.add(pts);return pts
})()
