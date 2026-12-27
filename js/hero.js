'use strict'
;(()=>{
const $=s=>document.querySelector(s), $$=s=>document.querySelectorAll(s)
const clamp=x=>Math.max(0,Math.min(1,x)),smooth=x=>x*x*(3-2*x)
const ease=(a,b,x)=>smooth(clamp((x-a)/(b-a))),lerp=(x,y,k)=>x+(y-x)*k
let canvas=$('#scene')
const colors=['#c16441','#ce9e68','#dfd3bb','#464b52']
let clay=colors[0]
const body=document.body,range=$('#build'),play=$('#play'),stage=$('#stage'),chapters=[...$$('#exhibit section')],reduced=matchMedia('(prefers-reduced-motion:reduce)').matches
let t=1,playing=false,expanded=false,drag=null,spin=0,tilt=0,zoom=1,scrollPos=0,current=0,last=0,dirty=true,pos=0
let shot=0,sectionHeight=1,held=false,view=0,dolly=1
let tiltView=0,orbitView=0,splitView=.75,wallView=0,timeView=19.5
const space=$('#space'),narrow=matchMedia('(max-width:760px),(max-aspect-ratio:4/5)')
const phase=$('#state'),percent=$('#percent'),skip=$('#skip')
let w=0,h=0,dpr=1
let worker,ready=false,busy=false,localRender
async function fallback(){
 ready=false
 if(worker){
  worker.terminate()
  worker=null
  // A transferred canvas cannot acquire a new context. Preserve all its
  // attributes, position and controls on a fresh element for the fallback.
  const replacement=canvas.cloneNode(false)
  canvas.replaceWith(replacement)
  observer.disconnect()
  canvas=replacement
  bindCanvas()
  observer.observe(canvas)
 }
 const context={alpha:true,antialias:true,powerPreference:'high-performance'}
 if(!canvas.getContext('webgl2',context)&&!canvas.getContext('webgl',context)){
  stage.inert=true
  for(const el of $$('#stage > *'))el.hidden=true
  for(const section of chapters)section.style.opacity=1
  return
 }
 await import('../vendor/three.min.js')
 localRender=createBrixineScene(canvas,narrow.matches)
 busy=false;ready=true;dirty=true
}
function initRenderer(){
 if(!canvas.transferControlToOffscreen||!window.Worker||!window.OffscreenCanvas)return fallback()
 try{
  worker=new Worker('js/model.js')
  worker.onerror=e=>{e.preventDefault();fallback()}
  worker.onmessage=({data})=>{
   busy=false
   if(data==='ready'){ready=true;dirty=true}
   else if(data)dirty=true
  }
  const surface=canvas.transferControlToOffscreen()
  worker.postMessage({canvas:surface,phone:narrow.matches},[surface])
 }catch(e){fallback()}
}
addEventListener('brixine:theme',()=>{dirty=true})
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
function start(){
 cueFilm()
 if(t>=1){t=0;reset();orbitView=tiltView=0;dolly=1}
 playing=true;last=0
 shot=(!expanded&&scrollPos<.03&&t<.93)?1:0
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
function bindCanvas(){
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
}
bindCanvas()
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
let lastDraw=0,elapsed=0
function resize(){
 w=canvas.clientWidth;h=canvas.clientHeight;dpr=Math.min(devicePixelRatio,2)
 sectionHeight=chapters[0].getBoundingClientRect().height
 scrollCheck()
}
const observer=new ResizeObserver(resize)
observer.observe(canvas)
window.screen.orientation?.addEventListener('change',()=>requestAnimationFrame(resize))
resize()
// The camera and the building use the same normalized time, including when scrubbing.
function follow(value,target,speed,dt){
 if(reduced||Math.abs(target-value)<.0002)return target
 dirty=true
 return lerp(value,target,1-Math.exp(-speed*dt))
}
// Pointer parallax and a slow idle drift keep the model alive between interactions.
let mx=0,my=0,px=0,py=0,stageVisible=true,clock=0,driftV=0
const fine=matchMedia('(pointer:fine)').matches
if(fine&&!reduced)addEventListener('pointermove',e=>{mx=e.clientX/innerWidth*2-1;my=e.clientY/innerHeight*2-1},{passive:true})
new IntersectionObserver(([en])=>{stageVisible=en.isIntersecting;dirty=true},{threshold:0}).observe(stage)
window.addEventListener('scroll',()=>{dirty=true},{passive:true})
function compose(intro,wide){
 const phone=narrow.matches
 const side=(1-intro)*(1-wide)
 canvas.style.transform=phone?'translate3d(0,'+(side*18)+'vh,0)':'translate3d('+(side*(innerWidth<=1100?21:14.7))+'vw,0,0)'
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
 if(!window.__brixineReady||!ready||!w||!h||!stageVisible||document.hidden){last=0;return}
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
 const hour=lerp(16.92,timeView,d),night=ease(15,20.2,hour)
 stage.style.setProperty('--night',night)
 // A high plan view descends in one arc, keeping the top course in frame.
 driftV=follow(driftV,alive&&!playing?1:0,1.5,delta)
 const drift=Math.sin(clock*.23)*.06*driftV*(1-view)
 const yaw=-px*.13+drift+.56*(1-cut)+b*.34-c*1.08-d*.28+orbitView-.91*cinematic+.35*(1-ease(0,.35,t))*shot
 const incline=.392+cut*1.17+b*.125-c*.16-d*.13
 const pitch=Math.max(.055,Math.min(1.569,incline+tiltView+py*.05+shot*(.96*(1-ease(.035,.515,t))+.155*(1-ease(.15,.915,t)))))
 const target=2.21*(1-cut)+2.78*split-shot*2.14*(1-ease(.105,.73,t))
 let distance=Math.max(32+split*11.5+a*2,45/(w/h))
 if(narrow.matches)distance=Math.max(49+split*14,36/(w/h))
 const introDist=Math.max(28.4+3*ease(.04,.54,t)+3.2*ease(.1,.26,t)*(1-ease(.35,.55,t)),37/(w/h))
 const dist=lerp(distance, introDist,intro)*(1-view*.095)/dolly
 // Coalesce slow frames. Never make pointer, scroll or progress events
 // wait on the GPU. Keep the last dirty state until it has been drawn.
 elapsed+=delta
 if(busy){dirty=true;return}
 const frame={w,h,dpr,lightTheme:document.documentElement.dataset.theme==='light',
              t,a,b,cut,split,clay,delta:elapsed,reduced,hour,night,intro,yaw,pitch,target,dist,clock}
 elapsed=0
 if(worker){busy=true;worker.postMessage(frame)}
 else if(localRender(frame))dirty=true
}
document.addEventListener('visibilitychange',()=>{last=0;dirty=true})
progress();controls()
pos=scrollPos
function autoStart(){if(!reduced&&scrollY<10&&(!location.hash||location.hash==="#top"))start()}
if(window.__brixineReady)autoStart();else addEventListener('brixine:ready',autoStart,{once:true})
window.heroControls={finish,start,expand:v=>expand(v)}
initRenderer()
requestAnimationFrame(draw)
})()
