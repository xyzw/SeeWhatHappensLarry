import { Job, LETTERS, QUOTA, cash } from './job.js';
import { Driveway } from './driveway.js';
import { WalkControls } from '../ui/walk.js';
import { Foley } from './audio.js';
import { cancelProp } from './props.js';
import { DEFAULT_DETAIL, DETAILS } from './detail.js';
import { previewMesh } from './meshPreview.js';
import { CYCLE, FOLLOW } from './swing.js';
import { CROWBAR } from './impulse.js';

const $=id=>document.getElementById(id);
const job=new Job(),audio=new Foley();
const canvas=$('world');
const slider=$('meshDetail');
let mode='title',world,controls;
let elapsed=Infinity,contact=false,messageUntil=0,flashUntil=0,flashPoint,lastFrame=0;

function showDetail() {
  const detail=slider.valueAsNumber;
  $('meshLevel').value=DETAILS[detail].name;
  slider.setAttribute('aria-valuetext',DETAILS[detail].name);
  slider.style.setProperty('--fill',100*detail/slider.max+'%');
  if(world?.opening) {
    const {glass,frame}=previewMesh($('meshPlot'),world.opening,detail);
    $('glassCount').textContent=glass.toLocaleString('en-US');
    $('frameCount').textContent=frame.toLocaleString('en-US');
    $('meshPreview').hidden=false;
  }
}

function applyDetail() {
  const detail=slider.valueAsNumber;
  if(detail===world.damage.detail) return;
  world.setDetail(detail);
  try { localStorage.setItem('larry-mesh-detail',String(detail)); } catch {}
}

function screen(name) {
  mode=document.body.dataset.mode=name;
  const playing=mode==='play',intro=mode==='title';
  $('title').hidden=!intro && mode!=='help';
  $('hud').hidden=$('inventory').hidden=$('menu').hidden=!playing;
  $('overlay').hidden=playing || intro;
  document.querySelector('.tools').inert=!(playing || intro);
  $('title').inert=!intro;
  const settings=mode==='help' || mode==='pause';
  $('meshSettings').hidden=!settings;
  $('meshLocked').hidden=!world.damage.frameLoaded &&
    !Array.from(world.damage.impacts.values()).some(impact=>impact.solving || impact.stats.steps);
  $(settings?'meshSettings':'title').prepend($('meshControl'));
  if(!playing) controls.release();
}

function resume(event) {
  if(!world) return;
  applyDetail();
  const first=!$('title').hidden;
  screen('play');
  if(first) {
    controls.reset();
    world.resize(false);
    refreshAim();
    updateMeters();
  }
  if(event && event.pointerType!=='touch' && !matchMedia('(pointer:coarse)').matches) controls.lock();
  document.activeElement.blur();
  audio.start();
  audio.sound('ui');
  lastFrame=performance.now();
}

function say(from,text,life=2.75) {
  $('sender').textContent=from;
  $('note').textContent=text;
  $('toast').hidden=false;
  messageUntil=job.seconds+life;
}
function updateMeters() {
  $('paid').textContent=cash(job.payment)+' / '+cash(QUOTA);
  $('pressure').style.width=job.pressure+'%';
  $('sales').textContent=cash(job.sales)+' / '+cash(QUOTA);
  $('proceeds').style.width=Math.min(100,100*job.sales/QUOTA)+'%';
  $('offer').textContent=cash(job.offer);
  $('goal').textContent=job.sales>=QUOTA ? 'Wreck the coupe to collect the balance.'
    :job.sales+job.offer>=QUOTA?'Open your bag to pawn the haul.'
    :job.pressure===100?'Take valuables from the driveway tables.'
    :'Hit the coupe. Take valuables by the garage.';
}
function refreshAim() {
  const focus=world.aim();
  world.damage.inspect(focus);
  const hint=$('hint'),sight=$('sight');
  hint.hidden=!focus;
  sight.classList.toggle('active',!!(focus?.canTake || (focus?.near && !focus.spent)));
  sight.classList.toggle('prize',!!focus?.canTake);
  if(!focus) return;
  const {target:t,near,spent}=focus;
  hint.textContent=t.name+'  ·  ';
  if(!near && !focus.canTake) hint.append('Move closer');
  else if(spent) hint.append('Wrecked');
  else if(t.item && t.item.state==='display') {
    const take=document.createElement('b');
    take.textContent=(matchMedia('(pointer:coarse)').matches?'Take ':'[E] Take ')+cash(t.item.price);
    hint.append(take);
    if(!near) hint.append(' · Move closer to hit');
  } else hint.append(t.hits?'Hit again':'Smash');
}

function invalidate(shadows=true) {
  if(shadows) world.renderer.shadowMap.needsUpdate=true;
  world.refreshObstacles();
  updateMeters();
  refreshAim();
}
function take() {
  if(mode!=='play' || job.state!=='active' || contact) return;
  const f=world.aim(),item=f?.target.item;
  if(!f?.canTake || !job.take(item)) {
    say('Repo tip','Aim at a valuable on the driveway and get within reach.',2);
    return;
  }
  cancelProp(f.target);
  audio.sound('take');
  f.target.root.visible=false;
  invalidate();
  say('In the bag  +'+cash(item.price),item.name+' · '+cash(job.offer)+' ready to pawn.',1.9);
}

function swing() {
  if(mode!=='play' || elapsed<CYCLE || job.state!=='active') return;
  world.beginSwing();
  job.swings++;
  audio.sound('swing');
  elapsed=0;
  contact=true;
}

function impact(f) {
  contact=false;
  if(!f?.target || f.spent || f.target.shell?.solving || f.hit.tool.speed<1.15) {
    if(f) audio.sound('tap',.4+.6*f.hit.tool.speed/CROWBAR.speed);
    if(f?.spent) say('Wrecked','Try a fresh panel, window or tire.',1.6);
    else if(!f) say('Missed','Get close and center the sight on your target.',1.6);
    else if(!f.target) say('Blocked','Make room for the swing.',1.2);
    else if(!f.target.shell?.solving) say('Glancing blow','Try a more direct hit.',1.2);
    return;
  }
  const old=job.payment,first=job.smashed===0,t=f.target;
  const repeat=t.hits>0 && !!t.shell;
  const amount=job.strike(t);
  world.damage.hit(t,f.hit,f.hit.tool.velocity);
  showUntil=job.seconds+4;
  audio.sound(t.kind,.35+.65*f.hit.tool.speed/CROWBAR.speed);
  flashUntil=job.seconds+.12;
  flashPoint=f.hit.point;
  // Windows never cast shadows. Update a panel's shadow after it settles.
  invalidate(t.item || (t.kind!=='glass' && t.kind!=='metal'));
  if(repeat) return;
  const lost=t.item?' · Lost '+cash(t.item.price):'';
  if(job.payment>old) {
    audio.sound('paid');
    say('Larry  +$200'+lost,LETTERS[job.payment/200]);
  } else if(t.item) say('Pawn value lost  −'+cash(t.item.price),t.name+' smashed. '+cash(job.possible)+' still recoverable.');
  else if(first) say('Larry',t.kind==='glass'?'That glass cost me a fortune!':LETTERS[0]);
  else if(job.seconds>messageUntil || !$('sender').textContent.startsWith('Larry'))
    say(t.name,amount?'Pressure +'+amount+'%':'Larry has paid his share.',1.1);
}

function line(label,value) {
  const row=document.createElement('div'),b=document.createElement('b');
  b.textContent=value;
  row.append(label,b);
  $('receipt').append(row);
}
function dialog(name,title,text,action,other) {
  screen(name);
  $('heading').textContent=title;
  $('description').textContent=text;
  $('instructions').hidden=name!=='help' && name!=='pause';
  $('instructions').open=name==='help';
  $('receipt').hidden=!$('instructions').hidden;
  $('receipt').replaceChildren();
  $('confirm').textContent=action;
  $('back').textContent=other;
  $('back').hidden=!other;
  $('confirm').focus({preventScroll:true});
  document.querySelector('.sheet').scrollTop=0;
}

const brief='Get $600 from Larry by damaging his property. Raise another $600 at the pawn shop.';
function help() {
  dialog('help','How to play',brief,'Start job','Back');
}
function pause() {
  if(mode!=='play') return;
  if(job.state!=='active') { finish(); return; }
  dialog('pause','Job paused',brief,'Resume','Restart job');
}
function pawn() {
  if(mode!=='play' || job.state!=='active' || contact) return;
  const offer=job.offer;
  dialog('pawn','Pawn shop',offer?'Cash in the items in your bag. Sales are final.':
    'Your bag is empty. Get close to a valuable by the garage and take it intact.',
    offer?'Sell all · '+cash(offer):'Back to job',offer?'Keep looking':'');
  for(const item of job.items) line(item.name,cash(item.price));
  line('Sales so far',cash(job.sales)+' / '+cash(QUOTA));
  if(offer) line('After sale',cash(job.sales+offer));
}
function finish() {
  const won=job.state==='won';
  dialog('result',won?'Paid in full!':'Job blown',won?
    'Larry paid his share and the pawn shop bought your haul. You keep the surplus.':
    'Too much was broken. Even selling everything intact leaves you '+cash(QUOTA-job.possible)+' short at the pawn shop.',
    'Play again','Main menu');
  line('Larry paid',cash(job.payment));
  line('Pawn sales',cash(job.sales));
  line('Targets wrecked',job.smashed+' in '+job.swings+' swings');
  const s=Math.floor(job.seconds);
  line('Time',Math.floor(s/60)+'m '+s%60+'s');
  if(won) line('Your cut',cash(job.sales-QUOTA));
  else line('Lost pawn value',cash(job.stock.filter(i=>i.state==='lost').reduce((a,i)=>a+i.price,0)));
}

function restart() {
  // Reload to re-create the deformed buffers, solver, and complete inventory.
  try { sessionStorage.setItem('larry-retry','1'); } catch {}
  location.reload();
}
function confirmAction(e) {
  if(mode==='result') return restart();
  if(mode==='pawn' && job.offer) {
    const sold=job.pawn();
    updateMeters();
    audio.sound('paid');
    if(job.state==='won') {finish();return;}
    say('Sold  +'+cash(sold),cash(job.sales)+' in pawn sales.');
  }
  resume(e);
}
function back(e) {
  if(mode==='result') location.reload();
  else if(mode==='help') { screen('title');$('help').focus(); }
  else if(mode==='pause') restart();
  else resume(e);
}
function sound() {
  audio.toggle();
  try { sessionStorage.setItem('larry-muted',audio.enabled?'0':'1'); } catch {}
  soundIcon();
}
function soundIcon() {
  $('audio').querySelector('use').setAttribute('href',audio.enabled?'#speaker':'#muted');
  $('audio').setAttribute('aria-label',audio.enabled?'Mute sound':'Enable sound');
}
const views=['material','stress','fragments'];
let showUntil=0;
function inspect() {
  if(mode!=='play') return;
  const damage=world.damage;
  const next=views[(views.indexOf(damage.mode)+1)%views.length];
  damage.setView(next);
  refreshAim();
  $('viewName').textContent={material:'FEM view',stress:'Stress',fragments:'Fragments'}[next];
  $('inspect').dataset.view=next;
  world.renderer.shadowMap.needsUpdate=true;
  if(next!=='material') say(next==='stress'?'Stress · Slow motion':'Fragments · Slow motion',
    next==='stress'?'Hit a panel to see stress spread through the chassis.':'Each piece has a color. Steel shows plastic strain.');
  else say('Material view','Normal speed restored.',1.5);
}
function updatePhysics() {
  const {mode:view,chassis:frame,propPreview,panelTets}=world.damage;
  const target=world.focus?.near && world.focus.target;
  const preview=target?.shell ?? (target?.kind==='ceramic'?world.damage.china:propPreview);
  const metal=target?.kind==='metal' && !target.item;
  let last=world.damage.last;
  if(view!=='material') {
    if(preview) last=preview;
    else if(metal && (last?.target!==target || last.detail!==world.damage.detail)) last=frame;
    else if(target?.kind==='tire') last=null;
  }
  $('fem').hidden=!last || (view==='material' && job.seconds>showUntil);
  if($('fem').hidden) return;
  const {tets,splits,pieces,peakPlastic,chassisTets=0}=last.stats;
  const part=(last.target??target).name+(last===frame || chassisTets?' + chassis':'');
  const text=last===frame ? 'Panel '+panelTets.toLocaleString('en-US')+' · Frame '+tets.toLocaleString('en-US')+' tets' :
    (tets+chassisTets).toLocaleString('en-US')+' tets · '+(peakPlastic!==undefined ?
    (peakPlastic*100).toFixed(1)+(chassisTets?'% panel strain':'% plastic strain') :
    splits+(splits===1?' split · ':' splits · ')+pieces+(pieces===1?' piece':' pieces'));
  const frameInfo=$('frameInfo');
  const frozen=last.detail!==undefined && last.detail!==world.damage.detail;
  frameInfo.hidden=!chassisTets && !frozen;
  if(chassisTets) {
    const detail=view==='fragments'?'Frame strain · '+(frame.stats.peakPlastic*100).toFixed(2)+'%':
      'Frame peak · '+(frame.stats.peakStress/1000).toFixed(1)+' kPa';
    if(frameInfo.textContent!==detail) frameInfo.textContent=detail;
  } else if(frozen) {
    const detail=(last===frame?'Chassis':'Damaged mesh')+' · '+DETAILS[last.detail].name;
    if(frameInfo.textContent!==detail) frameInfo.textContent=detail;
  }
  if($('part').textContent!==part) $('part').textContent=part;
  if($('numbers').textContent!==text) $('numbers').textContent=text;
}
function key(e) {
  if(e.altKey || e.metaKey || e.ctrlKey) return;
  if(e.code==='KeyM') {
    if(!e.repeat) sound();
  } else if(mode==='play') {
    if(e.code==='KeyF') { if(!e.repeat) inspect(); }
    else if(e.code==='KeyE') { if(!e.repeat) take(); }
    else if(e.code==='KeyQ') { if(!e.repeat) pawn(); }
    else if(e.code==='KeyP'||e.code==='Escape') { if(!e.repeat) pause(); }
    else return;
  } else if(mode==='title') {
    if(e.code!=='Enter' || e.target.matches?.('button')) return;
    if(!e.repeat && !$('start').disabled) resume(e);
  } else if(e.code==='Escape' || (e.code==='KeyQ' && mode==='pawn') || (e.code==='KeyP' && mode==='pause')) {
    if(!e.repeat) {
      if(mode==='pause') resume(e);
      else if(mode!=='result') back(e);
    }
  } else return;
  e.stopImmediatePropagation();
  e.preventDefault();
}
function connect() {
  // Keep drags cheap. Rebuild the intact meshes once on release.
  slider.addEventListener('input',showDetail);
  slider.addEventListener('change',applyDetail);
  window.addEventListener('keydown',key,true);
  controls=new WalkControls(canvas,world.camera,world.layout,{
    paused:()=>mode!=='play', strike:swing,
    lockChanged:locked=>{ if(!locked && mode==='play') pause(); }
  });
  window.addEventListener('blur',()=>pause());
  document.addEventListener('visibilitychange',()=>{ if(document.hidden) pause(); });
  for(const [id,fn] of Object.entries({start:resume,confirm:confirmAction,help,menu:pause,
      inventory:pawn,inspect,back,audio:sound,smash:swing,take})) $(id).addEventListener('click',fn);
  const stick=$('stick'),knob=stick.firstElementChild;
  let touch=null;
  function move(e) {
    if(e.pointerId!==touch) return;
    const rect=stick.getBoundingClientRect();
    const x=e.clientX-rect.left-rect.width/2,y=e.clientY-rect.top-rect.height/2;
    const scale=1/Math.max(34,Math.hypot(x,y));
    controls.moveX=x*scale;controls.moveZ=-y*scale;
    knob.style.transform='translate('+x*34*scale+'px,'+y*34*scale+'px)';
  }
  stick.onpointerdown=e=>{
    if(touch!==null) return;
    stick.setPointerCapture(e.pointerId);
    touch=e.pointerId;move(e);
  };
  stick.onpointermove=move;
  stick.onlostpointercapture=()=>{
    touch=null;controls.moveX=controls.moveZ=0;knob.style.transform='';
  };
}
function frame(time) {
  requestAnimationFrame(frame);
  if(mode!=='play') return;
  const duration=Math.max(0,(time-lastFrame)*.001);
  const dt=Math.min(.09,duration);
  lastFrame=time;
  job.seconds+=duration;
  elapsed+=dt;
  if(controls.update(dt) || world.damage.changed) refreshAim();
  if(contact) {
    const strike=world.sweepSwing(elapsed);
    if(strike || elapsed>=FOLLOW) impact(strike);
  }
  if(job.seconds>=messageUntil) $('toast').hidden=true;
  world.render(true,controls,elapsed,dt);
  // A shaft strike can land well away from the sight. Keep the brief
  // hit marker on that world point while the player turns.
  if(flashPoint) {
    const sight=$('sight'),p=flashPoint.clone().project(world.camera);
    if(job.seconds>=flashUntil) flashPoint=null;
    sight.classList.toggle('hit',!!flashPoint && Math.abs(p.z)<=1);
    sight.style.setProperty('--dx',50*p.x+'vw');
    sight.style.setProperty('--dy',-50*p.y+'vh');
  }
  updatePhysics();
  if(job.state!=='active' && elapsed>.9) finish();
}

function resize() {
  world.resize(!$('title').hidden);
  world.render(!$('hud').hidden,controls,elapsed,0);
}

async function init() {
  let detail=DEFAULT_DETAIL;
  try {
    const saved=Number(localStorage.getItem('larry-mesh-detail') ?? DEFAULT_DETAIL);
    if(Number.isInteger(saved) && DETAILS[saved]) detail=saved;
  } catch {}
  slider.max=DETAILS.length-1;
  slider.value=detail;
  world=new Driveway(canvas,job,detail);
  connect();
  window.addEventListener('resize',resize);
  await world.prepare();
  showDetail();
  resize();
  $('start').disabled=$('help').disabled=slider.disabled=false;
  $('startText').textContent='Start job';
  try {
    if(sessionStorage.getItem('larry-muted')==='1') {
      audio.enabled=false;
      soundIcon();
    }
    if(sessionStorage.getItem('larry-retry')) {
      sessionStorage.removeItem('larry-retry');
      resume();
    }
  } catch {}
  requestAnimationFrame(frame);
}
init().catch(error=>{
  console.error(error);
  $('startText').textContent='Couldn’t load';
  document.querySelector('.hero p').textContent='Couldn’t start the 3D scene. Check WebGL 2 and reload the page.';
});
