const lamps=[]
for(const [x,y,z] of [[-5.06,1.78,3.65],[4.13,1.78,3.65],[.6,2.35,2.27],[.6,5.42,1.83],[1,.8,4.3]]){
 const lamp=new T.PointLight(z>4?0x67f3ff:0xff9b48,0,3.8,1.7)
 lamp.position.set(x,y,z);root.add(lamp);lamps.push(lamp)
}
// Small additive halos sit on the physical light fittings, behind walls.
function haloMap(){
 const c=document.createElement('canvas');c.width=c.height=128
 const g=c.getContext('2d'),rad=g.createRadialGradient(64,64,0,64,64,64)
 for(const [pos,alpha] of [[0,1],[.14,.65],[.42,.19],[1,0]])rad.addColorStop(pos,'rgba(255,255,255,'+alpha+')')
 g.fillStyle=rad;g.fillRect(0,0,128,128)
 return new T.CanvasTexture(c)
}
const glowTexture=haloMap()
const glows=[[-5.06,1.78,3.19,1.5,1.75],[4.13,1.78,3.19,1.5,1.75],[.86,1.8,1.62,5.6,3.7],[.52,4.88,1.14,4.4,3.4],[.65,.2,4.23,2.9,1.06]].map(([x,y,z,w,h],i)=>{
 const item=new T.Sprite(new T.SpriteMaterial({map:glowTexture,color:i===4?0x78fff9:0xffa043,depthWrite:false,transparent:true,blending:T.AdditiveBlending}))
 item.position.set(x,y,z);item.scale.set(w,h,1);root.add(item)
 return item
})
const guide=new T.Group();root.add(guide)
const lineMat=new T.LineBasicMaterial({color:0x6fd3e8,transparent:true,opacity:.32})
let pts=[]
function line(x,z,x2,z2){pts.push(x,-.32,z,x2,-.32,z2)}
for(let i=-16;i<=16;i++){
 line(i,-12,i,12);line(-16,i,16,i)
}
const grid=new T.LineSegments(new T.BufferGeometry().setAttribute('position',new T.Float32BufferAttribute(pts,3)),lineMat)
guide.add(grid)
pts=[]
for(let z of [-6.2,6.2]){
 line(-8,z,8,z)
 for(let x of [-7.5,-5.5,-1.9,1.8,5.5,7.5]){line(x,z-.43,x,z+.43);line(x-.13,z+.13,x+.13,z-.13)}
}
for(let x of [-8.2,8.2]){
 line(x,-6,x,6)
 for(let z of [-5.5,-3.8,2.8,5.5]){line(x-.4,z,x+.4,z);line(x-.13,z+.13,x+.13,z-.13)}
}
const dims=new T.LineSegments(new T.BufferGeometry().setAttribute('position',new T.Float32BufferAttribute(pts,3)),new T.LineBasicMaterial({color:0x6fd3e8,transparent:true,opacity:.67}))
guide.add(dims)
function caption(text,x,z,angle=0,y=-.31,size=.43){
 const c=document.createElement('canvas');c.width=512;c.height=96
 const ctx=c.getContext('2d');ctx.font='48px monospace';ctx.textAlign='center';ctx.fillStyle='#a3e8f8';ctx.fillText(text,256,65)
 const map=new T.CanvasTexture(c);map.colorSpace=T.SRGBColorSpace
 const mesh=new T.Mesh(new T.PlaneGeometry(size*5.33,size),new T.MeshBasicMaterial({map,transparent:true,depthWrite:false}))
 mesh.position.set(x,y,z);mesh.rotation.order='YXZ';mesh.rotation.set(-Math.PI/2,angle,0);guide.add(mesh);return mesh
}
caption('15.00 M',0,6.63,0,-.31,.65);caption('11.00 M',8.65,0,Math.PI/2,-.31,.68)
caption('3.60',-3.7,5.95);caption('3.70',3.65,5.95)
// Architectural drawing projected in model coordinates.
function drawing(){
 const sheet=document.createElement('canvas');sheet.width=1800;sheet.height=1320
 const g=sheet.getContext('2d')
 g.scale(120,120);g.translate(7.5,5.5)
 g.strokeStyle='#86deee';g.fillStyle='#b2efff';g.lineWidth=.025
 function path(...coords){g.beginPath();for(let i=0;i<coords.length;i+=2)g.lineTo(coords[i],coords[i+1]);g.stroke()}
 function rect(x,z,w,d){g.strokeRect(x,z,w,d)}
 function arc(x,z,r,a=0,b=Math.PI*2){g.beginPath();g.arc(x,z,r,a,b);g.stroke()}
 function swing(x,z,dir){path(x,z,x,z-.84);arc(x,z,.84,dir?Math.PI:1.5*Math.PI,dir?1.5*Math.PI:Math.PI*2)}
 g.globalAlpha=.24
 for(let x=-7.5;x<=7.5;x+=.5)path(x,-5.5,x,5.5)
 for(let z=-5.5;z<=5.5;z+=.5)path(-7.5,z,7.5,z)
 g.globalAlpha=.9;rect(-7.46,-5.46,14.92,10.92)
 for(let i=0;i<5;i++)rect(-4.65,3.2+i*.42,3.6,.42)
 rect(-.89,3.22,3.08,1.97);rect(-.75,3.36,2.8,1.69)
 for(let i=0;i<24;i++)path(2.32+i*.154,3.46,2.32+i*.154,5.01)
 for(let [x,z,r] of [[-6.38,1.96,.9],[6.42,-3.77,.88],[6.4,4,.73]]){
  arc(x,z,r);arc(x,z,r*.68)
  for(let i=0;i<8;i++)arc(x+Math.cos(i*.785)*r*.51,z+Math.sin(i*.785)*r*.51,r*.41)
 }
 rect(-1.73,-3.55,3.29,.71);rect(-1.1,-1.8,2.24,.74)
 for(let i=0;i<3;i++)arc(-.68+i*.68,-.79,.18)
 for(let i=0;i<4;i++)arc(.88+(i%2)*.28,-3.4+Math.floor(i/2)*.31,.107)
 rect(-1.45,-3.45,.74,.5)
 rect(-.62,1.49,2.8,1.02);rect(-.47,1.6,2.5,.77)
 for(let i=0;i<2;i++)path(.36+i*.83,1.6,.36+i*.83,2.37)
 rect(.13,2.72,1.33,.39)
 for(let i=0;i<12;i++)rect(-5.14+i*.23,-3.54,.23,1.41)
 rect(2.52,-3.54,2.26,.71);rect(3.3,-2.8,.66,.55)
 swing(-2.94,2.83,false);swing(3.6,2.8,true)
 g.lineWidth=.032
 for(let [x,z,w,d] of [[-5.5,-3.8,11,6.6],[-1.97,-3.8,3.74,3.28],[-1.97,1.28,5.57,.11],[5.4,-1.25,.11,2.87]])rect(x,z,w,d)
 g.lineWidth=.031
 for(let b of groups.brick)if(!b.layer&&b.y<.15){
  g.fillStyle='#458897';g.fillRect(b.x-b.w/2,b.z-b.d/2,b.w,b.d)
  rect(b.x-b.w/2,b.z-b.d/2,b.w,b.d)
 }
 g.font='bold .354px monospace';g.textAlign='center';g.fillStyle='#d5faff'
 for(let [name,x,z] of [['KITCHEN',0,-2.27],['STUDY',3.6,-1.45],['LOUNGE',.45,.66],['ENTRY',-3.73,.56],['POOL',.65,4.3]])g.fillText(name,x,z)
 return new T.CanvasTexture(sheet)
}
const planBase=new T.Mesh(new T.PlaneGeometry(15,11),new T.ShaderMaterial({
 transparent:true,depthWrite:false,
 uniforms:{diagram:{value:drawing()},sweep:{value:0},strength:{value:1},light:{value:0}},
 vertexShader:'varying vec2 v;void main(){v=uv;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}',
 fragmentShader:`varying vec2 v;uniform sampler2D diagram;uniform float sweep,strength,light;
 void main(){
 float delta=sweep-v.x*.70-(1.-v.y)*.30;
 vec4 tex=texture2D(diagram,v);
 float ink=smoothstep(-.022,.036,delta);
 float beam=exp(-abs(delta)*34.);
 vec3 shade=mix(vec3(.04,.112,.179),tex.rgb,min(1.,tex.a*1.42)*(.36+.64*ink));
 vec3 dark=shade+vec3(.29,.75,.8)*beam*(.44+tex.a);
 vec3 paperShade=mix(vec3(.957,.945,.918),vec3(.08,.3,.38),min(1.,tex.a*1.42)*(.36+.64*ink));
 vec3 lit=mix(paperShade,vec3(.1,.55,.66),clamp(beam*(.6+tex.a),0.,1.));
 gl_FragColor=vec4(mix(dark,lit,light),strength);
 }`
}))
planBase.rotation.x=-Math.PI/2;planBase.position.y=.205;root.add(planBase)
// Drafting lines rise directly from the wall footprint.
const tracePoints=[]
function segment(x,y,z,x1,y1,z1){tracePoints.push(x,y,z,x1,y1,z1)}
function outline(x,y,z,w,d){
 segment(x,y,z,x+w,y,z);segment(x+w,y,z,x+w,y,z+d)
 segment(x+w,y,z+d,x,y,z+d);segment(x,y,z+d,x,y,z)
}
for(let [x,y,z,w,d] of [[-5.5,0,-3.8,11,6.6],[-5.93,3.23,-4.07,12,7.68],[-5.29,3.23,-3.5,10.16,6.1],[-5.72,6.46,-4,10.6,6.42]]){
 outline(x,y,z,w,d)
 if(x===-5.5||x===-5.29){
  for(let j of [0,1])for(let k of [0,1])segment(x+j*w,y,z+k*d,x+j*w,y+3.23,z+k*d)
  for(let j=0;j<6;j++)segment(-1.6+j*.82,y,z+d,-1.6+j*.82,y+3,z+d)
  outline(x,y+3,z,w,d)
 }
}
const trace=new T.LineSegments(new T.BufferGeometry().setAttribute('position',new T.Float32BufferAttribute(tracePoints,3)),new T.ShaderMaterial({
 transparent:true,depthWrite:false,blending:T.AdditiveBlending,uniforms:{edge:{value:0},opacity:{value:0},light:{value:0}},
 vertexShader:'varying float h;void main(){h=position.y;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}',
 fragmentShader:'varying float h; uniform float edge,opacity,light;void main(){float a=smoothstep(-.02,.16,edge-h);gl_FragColor=vec4(mix(vec3(.36,.82,.96),vec3(.08,.36,.46),light),a*opacity*(.54+.46*exp(-abs(edge-h)*3.)));}'
}))
root.add(trace)
// Light theme: ink-coloured lines on paper instead of glowing cyan on navy.
let lightMode=false
function themeScene(t){
 const L=t==='light';lightMode=L
 lineMat.color.set(L?0x1d4a5a:0x6fd3e8);dims.material.color.set(L?0x1d4a5a:0x6fd3e8);dims.material.opacity=L?.75:.67
 guide.children.forEach(o=>{if(o.isMesh&&o.material.map)o.material.color.set(L?0x2a5664:0xffffff)})
 planBase.material.uniforms.light.value=L?1:0
 trace.material.uniforms.light.value=L?1:0;trace.material.blending=L?T.NormalBlending:T.AdditiveBlending;trace.material.needsUpdate=true
 if(window.dust)dust.visible=!L
 try{dirty=true}catch(e){}
}
addEventListener('brixine:theme',e=>themeScene(e.detail))
themeScene(document.documentElement.dataset.theme==='light'?'light':'dark')
const colors=['#c16441','#ce9e68','#dfd3bb','#464b52']
let clay=colors[0]
const body=document.body,range=$('#build'),play=$('#play'),stage=$('#stage'),chapters=[...$$('#exhibit section')],reduced=matchMedia('(prefers-reduced-motion:reduce)').matches
let t=1,playing=false,expanded=false,drag=null,spin=0,tilt=0,zoom=1,scrollPos=0,current=0,last=0,dirty=true,pos=0
let shot=0,sectionHeight=1,held=false,view=0,dolly=1
let tiltView=0,orbitView=0,splitView=.75,wallView=0,timeView=19.5,cutPrev=-1,splitPrev=-1,prevTime=-1,prevHour=-1
const space=$('#space'),narrow=matchMedia('(max-width:760px),(max-aspect-ratio:4/5)')
if(narrow.matches)sun.shadow.mapSize.set(512,512)
const phase=$('#state'),screen=$('#scene'),percent=$('#percent'),skip=$('#skip')
const tintClay=new T.Color(clay),lerp=(x,y,k)=>x+(y-x)*k
const duration=7.4
function finish(){
 t=1;shot=0;pause();progress()
}
skip.onclick=finish
function controlsMode(){
 const active=shot>0&&current===0&&!expanded
 body.classList.toggle('intro',active)
 skip.hidden=!active
}

function meter(el){
 el.style.setProperty('--v',100*(Number(el.value)-Number(el.min||0))/(Number(el.max||100)-Number(el.min||0))+'%')
}
function update(){
 for(const el of $$('#exhibit section input'))meter(el)
 $('#height').textContent=(.03*$('#rise').value).toFixed(1)+' m'
 $('#gap').textContent=(.03*$('#split').value).toFixed(2)+' m'
 let mins=Math.round($('#time').value*60)
 $('#hour').textContent=Math.floor(mins/60)+':'+String(mins%60).padStart(2,'0')
 dirty=true
}
update()
for(const el of $$('#exhibit section input'))el.oninput=update
$$('#palette button').forEach((b,i)=>{
 b.style.backgroundColor=colors[i]
 b.onclick=()=>{clay=colors[i];$$('#palette button').forEach(v=>v.setAttribute('aria-pressed',v===b));$('#materialName').textContent=b.getAttribute('aria-label');dirty=true}
})
function controls(){
 play.innerHTML=playing?'<svg><path d="M8 5v14m8-14v14" stroke-width="3"/></svg>':t>=1?'<svg><path d="M4 10a8 8 0 1 1 1 7M4 4v6h6"/></svg>':'<svg><path d="M7 4v16l13-8z"/></svg>'
 let label=playing?'Pause':t>=1?'Replay':'Play'
 play.setAttribute('aria-label',label+' construction');play.title=label+' construction'
 phase.textContent=playing?'Blueprint':t>=1?'Replay build':'Resume'
}
function progress(){
 const m=Math.round(t*100)
 if(!held)range.value=Math.round(t*1000)
 meter(range)
 const label=m+'%'
 if(percent.textContent!==label)percent.textContent=label
 if(playing){
 const message=t<.16?'Blueprint':t<.43?'Masonry':t<.7?'Upper floor':t<.85?'Roofline':'Lighting'
 if(phase.textContent!==message)phase.textContent=message
 }
 dirty=true
}
function pause(){
 playing=false;controls();controlsMode();dirty=true
}
function reset(){spin=tilt=0;orbitView=Math.atan2(Math.sin(orbitView),Math.cos(orbitView));zoom=1;dirty=true}
function cueFilm(){
 if(scrollPos>.001){
  const full=expanded
  if(window.__lenis)window.__lenis.scrollTo(0,{immediate:true});else window.scrollTo({top:0,behavior:'instant'})
  scrollCheck()
  pos=0
  if(full)canvas.focus({preventScroll:true})
 }
}
function start(fullIntro=true){
 cueFilm()
 if(t>=1){t=0;reset();orbitView=tiltView=0;dolly=1}
 playing=true;last=0
 shot=(fullIntro&&!expanded&&scrollPos<.03&&t<.93)?1:0
 controlsMode()
 controls();dirty=true
}
play.onclick=()=>playing?pause():start()
range.oninput=()=>{const value=range.value/1000;cueFilm();t=value;shot=current===0&&!expanded&&t<.93?1:0;pause();progress()}
range.onpointerdown=()=>held=true
range.onlostpointercapture=range.onpointercancel=range.onpointerup=()=>held=false
function expand(value){
 expanded=value;scrollCheck();body.classList.toggle('expanded',value)
 const fb=$('#full');if(fb){fb.setAttribute('aria-label',value?'Close expanded view':'Expand model')
 fb.title=value?'Close expanded view':'Expand model'
 fb.innerHTML=value?'<svg><path d="M5 5l14 14M19 5 5 19"/></svg>':'<svg><path d="M4 9V4h5m6 0h5v5m0 6v5h-5m-6 0H4v-5"/></svg>'}
 $('#scroll').style.visibility=value?'hidden':''
 if(value){finish();canvas.focus({preventScroll:true})}
 dirty=true
}
const onClick=(s,f)=>{const e=$(s);if(e)e.onclick=f}
onClick('#full',()=>expand(!expanded));onClick('#explore',()=>expand(true))
window.addEventListener('keydown',e=>{if(e.key==='Escape'){if(expanded)expand(false);else if(shot)finish()}})
function magnify(k){zoom=Math.max(.6,Math.min(2.2,zoom*k));dirty=true}
onClick('#plus',()=>magnify(1.14));onClick('#minus',()=>magnify(1/1.14))
onClick('#reset',()=>{reset();finish()})
canvas.onpointerdown=e=>{
 if(playing)pause()
 
 drag=[e.clientX,e.clientY,spin,tilt];canvas.setPointerCapture(e.pointerId)
}
canvas.onpointermove=e=>{if(!drag)return;spin=drag[2]-(e.clientX-drag[0])*.009;tilt=drag[3]+(e.clientY-drag[1])*.008;dirty=true}
canvas.onlostpointercapture=canvas.onpointercancel=canvas.onpointerup=()=>drag=null
canvas.onwheel=e=>{if(expanded){e.preventDefault();magnify(Math.exp(-e.deltaY*.001))}}
canvas.onkeydown=e=>{
 if(!['ArrowLeft','ArrowRight','ArrowDown','ArrowUp','+','-','='].includes(e.key))return
 e.preventDefault()
 if(e.key==='ArrowLeft')spin+=.12
 else if(e.key==='ArrowRight')spin-=.12
 else if(e.key==='ArrowUp')tilt+=.09
 else if(e.key==='ArrowDown')tilt-=.09
 else magnify(e.key==='-'?.9:1.1)
 dirty=true
}
let settleTimer,goal=0
const rail=$('.chapter-rail')
function scrollCheck(){
 scrollPos=clamp(scrollY/(sectionHeight*4))*4
 goal=scrollPos
 clearTimeout(settleTimer)
 if(Math.abs(scrollPos-Math.round(scrollPos))>.24)settleTimer=setTimeout(()=>{goal=Math.round(scrollPos);dirty=true},240)
 if(scrollPos>.03&&shot)finish()
 let idx=Math.round(scrollPos)
 if(idx!==current){
  if(t!==1)finish()
  current=idx;reset()
  rail&&rail.style.setProperty('--c',idx)
 }
 dirty=true
}
addEventListener('scroll',scrollCheck,{passive:true})
let lastDraw=0
function resize(){
 const w=canvas.clientWidth,h=canvas.clientHeight
 sectionHeight=chapters[0].getBoundingClientRect().height
 camera.aspect=w/h;camera.updateProjectionMatrix()
 renderer.setDrawingBufferSize(w,h,Math.min(devicePixelRatio,2))
 scrollCheck()
}
body.classList.add('has-model')
new ResizeObserver(resize).observe(canvas)
window.screen.orientation?.addEventListener('change',()=>requestAnimationFrame(resize))
resize()
// The camera and the building use the same normalized time, including when scrubbing.
function follow(value,target,speed,dt){
 if(reduced||Math.abs(target-value)<.0002)return target
 dirty=true
 return lerp(value,target,1-Math.exp(-speed*dt))
}
const shade=new T.Color(),warm=new T.Color()
// Pointer parallax and a slow idle drift keep the model alive between interactions.
let mx=0,my=0,px=0,py=0,stageVisible=true,clock=0,driftV=0
const fine=matchMedia('(pointer:fine)').matches
if(fine&&!reduced)addEventListener('pointermove',e=>{mx=e.clientX/innerWidth*2-1;my=e.clientY/innerHeight*2-1},{passive:true})
new IntersectionObserver(([en])=>{stageVisible=en.isIntersecting;dirty=true},{threshold:0}).observe(stage)
window.addEventListener('scroll',()=>{dirty=true},{passive:true})
function compose(intro,wide){
 const phone=narrow.matches
 const side=(1-intro)*(1-wide)
 screen.style.transform=phone?'translate3d(0,'+(side*18)+'vh,0)':'translate3d('+(side*(innerWidth<=1100?21:14.7))+'vw,0,0)'
 chapters.forEach((el,i)=>{
  const distance=pos-i
  const inView=Math.abs(distance)<.55
  const fade=(1-ease(.17,.5,Math.abs(distance)))*(1-wide)*(1-ease(.0,.7,intro))
  if(inView||el.dataset.on==='1'){
   el.style.opacity=fade
   el.style.setProperty('--shift',((scrollPos-i)*sectionHeight-distance*72+intro*26)+'px')
   el.dataset.on=inView?'1':'0'
  }
  const block=!inView||fade<.15||expanded
  if(el.inert!==block)el.inert=block
 })
}
function draw(now){
 requestAnimationFrame(draw)
 const alive=stageVisible&&!reduced&&!document.hidden&&!drag
 if(!stageVisible){last=0;return}
 if(!dirty&&!playing&&!alive){last=0;return}
 // Save mobile GPU work during idle drift without lowering canvas resolution.
 if(narrow.matches&&!dirty&&!playing&&alive&&now-lastDraw<40)return
 lastDraw=now
 const delta=last?Math.min(.06,Math.max(0,(now-last)*.001)):1/60
 last=now;dirty=false;clock+=delta
 px=follow(px,mx,2.2,delta);py=follow(py,my,2.2,delta)
 if(playing){
  t=clamp(t+delta/duration)
  if(t>=.935&&shot){shot=0;controlsMode()}
  if(t===1)pause()
  progress()
 }
 pos=follow(pos,goal,13,delta)
 view=follow(view,+expanded,8,delta)
 orbitView=follow(orbitView,spin,drag?27:10,delta)
 tiltView=follow(tiltView,tilt,drag?27:10,delta)
 dolly=follow(dolly,zoom,12,delta)
 splitView=follow(splitView,$('#split').value*.01,19,delta)
 wallView=follow(wallView,$('#rise').value*.01,19,delta)
 timeView=follow(timeView,Number($('#time').value),16,delta)
 const intro=shot*(1-ease(.655,.93,t))
 const cinematic=shot*(1-ease(.08,.92,t))
 compose(intro,view)
 const a=1-ease(0,1,Math.abs(pos-1)),b=1-ease(0,1,Math.abs(pos-2)),c=1-ease(0,1,Math.abs(pos-3)),d=ease(3,4,pos)
 const cut=a*(1-wallView*.78),split=b*splitView
 if(prevTime!==t||cut!==cutPrev||split!==splitPrev){
  pose(t,cut,split);prevTime=t;cutPrev=cut;splitPrev=split
 }
 const reveal=1-ease(.128,.288,t)
 const plan= Math.max(reveal,ease(.61,.997,cut))
 planBase.visible=plan>.001
 planBase.material.uniforms.strength.value=plan
 planBase.material.uniforms.sweep.value=lerp(-.1,1.2,ease(0,.18,t))
 const ghost=ease(.085,.168,t)*(1-ease(.33,.74,t))
 trace.visible=ghost>.001
 trace.material.uniforms.opacity.value=ghost
 trace.material.uniforms.edge.value=7*ease(.1,.358,t)
 shade.set(clay)
 if(!tintClay.equals(shade)){
  tintClay.lerp(shade,reduced?1:1-Math.exp(-delta*10));dirty=true
  if(Math.abs(tintClay.r-shade.r)+Math.abs(tintClay.g-shade.g)+Math.abs(tintClay.b-shade.b)<.001)tintClay.copy(shade)
 }
 brick.color.copy(tintClay).lerp(tint.set(0x6fd3e8),ease(.52,.96,cut))
 const hour=lerp(16.92,timeView,d)
 if(hour!==prevHour){
  const angle=(hour-8)/12*Math.PI
  sun.position.set(18*Math.cos(angle),Math.max(2,18*Math.sin(angle)),12)
  renderer.shadowMap.needsUpdate=true;prevHour=hour
 }
 const night=ease(15,20.2,hour),lit=ease(.74,.97,t)
 sun.intensity=2.37*(1-night*.87)
 sky.intensity=1.48-night*.99;sky.color.set(0xdae8ff).lerp(tint.set(0x81b7fa),night)
 light.color.set(0xffdc9f).lerp(warm.set(0xffb65e),night)
 rig.warmth.value=(.32+night*.85)*lit*(1-a)*(1-b)
 lamps.forEach((l,i)=>{l.intensity=(1.85+night*6)*(1-a)*(1-b)*ease(.72+i*.027,.87+i*.027,t)})
 glows.forEach((glow,i)=>{
  const delay=.748+.008*(glow.position.x+5)+.01*glow.position.y
  glow.material.opacity=(i<2?.7:.21)*(.67+night*.9)*ease(delay,delay+.112,t)*(1-a)*(1-b)
  glow.visible=glow.material.opacity>.001
 })
 stage.style.setProperty('--night',night)
 lineMat.opacity=(.084+.038*a+.07*intro)*(lightMode?2.3:1)
 // A high plan view descends in one arc, keeping the top course in frame.
 driftV=follow(driftV,alive&&!playing?1:0,1.5,delta)
 const drift=Math.sin(clock*.23)*.06*driftV*(1-view)
 const yaw=-px*.13+drift+.56*(1-cut)+b*.34-c*1.08-d*.28+orbitView-.91*cinematic+.35*(1-ease(0,.35,t))*shot
 const incline=.392+cut*1.17+b*.125-c*.16-d*.13
 const pitch=Math.max(.055,Math.min(1.569,incline+tiltView+py*.05+shot*(.96*(1-ease(.035,.515,t))+.155*(1-ease(.15,.915,t)))))
 const target=2.21*(1-cut)+2.78*split-shot*2.14*(1-ease(.105,.73,t))
 let distance=Math.max(32+split*11.5+a*2,45/camera.aspect)
 if(narrow.matches)distance=Math.max(49+split*14,36/camera.aspect)
 const introDist=Math.max(28.4+3*ease(.04,.54,t)+3.2*ease(.1,.26,t)*(1-ease(.35,.55,t)),37/camera.aspect)
 const dist=lerp(distance, introDist,intro)*(1-view*.095)/dolly
 camera.position.set(dist*Math.cos(pitch)*Math.sin(yaw),target+dist*Math.sin(pitch),dist*Math.cos(pitch)*Math.cos(yaw))
 camera.lookAt(0,target,0)
 if(window.dust){dust.rotation.y=clock*.012;dust.material.opacity=.5*(1-ease(.2,.9,t)*.4)}
 renderer.render(scene,camera)
}
document.addEventListener('visibilitychange',()=>{last=0;dirty=true})
progress();controls()
pos=scrollPos
// Build beside the headline on first load. Replay retains the full camera sequence.
function autoStart(){if(!reduced&&scrollY<10&&(!location.hash||location.hash==="#top"))start(false)}
if(window.__brixineReady)autoStart();else addEventListener('brixine:ready',autoStart,{once:true})
window.heroControls={finish,start,expand:v=>expand(v)}
requestAnimationFrame(draw)
