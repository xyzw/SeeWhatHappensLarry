import { Engine } from './engine.js';
import { getMaterial, OBRIEN_FIG3 } from './sim/materials.js';
import { DEFAULT_BALL } from './sim/lane.js';
import { DEFAULT_DROP } from './sim/drop.js';
import { TARGETS } from './sim/targets.js';
import { View } from './render/view.js';
import { RoomView } from './render/room.js';
import { stateColors } from './render/plate.js';
import { icon } from './ui/icons.js';
import { $, pick, slider, numberField } from './ui/controls.js';
import { materials, families, populateMaterials } from './ui/materials.js';

const defaults = () => ({
  keys:['glass','steel'], walls:[0,7], custom:[{},{}], thickness:12, resolution:'10', seed:7, integration:'realtime',
  paperResolution:'25', paperIntegration:'adaptive',
  speed:DEFAULT_BALL.speed, mass:DEFAULT_BALL.mass, diameter:80, shape:'plate', aims:{},
  method:'projectile', dropHeight:DEFAULT_DROP.height, tilt:DEFAULT_DROP.tilt,
});
let state=defaults(), experiment='single', selected=0, family='Popular';
const materialUnits={toughness:1e6,gamma1:1,gamma2:1,relaxation:.01,relaxTime:.001};
const engines=[];
let frames=[], view, running=false, fired=false, stepTarget=null, failed=false;
let room, setExperiment;
let pendingStep=null, playbackTarget=null;
const paper=()=>experiment==='paper';
const realtime=()=>!paper() && state.integration==='realtime';
const shape=()=>paper()?'plate':state.shape;
const target=()=>TARGETS[shape()];
const dropping=()=>!paper() && state.method==='drop';
// Preserve the focused mesh selection for the next shot at a plate.
const canFocus=()=>shape()==='plate' && !dropping();
const spacing=()=>paper()?state.paperResolution:
  !canFocus() && state.resolution.startsWith('focus') ? '25' : state.resolution;
const count=()=>experiment==='single'?1:2;
const material=i=> paper()?OBRIEN_FIG3[state.walls[i]]:{...getMaterial(state.keys[i]),...state.custom[i]};
const name=i=>paper()?'Wall '+(state.walls[i]+1):materials[state.keys[i]];
const pieces=frame=>frame.stats.pieces+frame.stats.rigid+frame.stats.anchored;
const loaded=()=>frames.length===count() && !frames.includes(null);
const active=()=>frames.some(f=>f?.busy);
const focused=()=>spacing().startsWith('focus');
let aimLane=0, aimDepth;

function fail(error) {
  console.error(error);
  failed=true;
  running=false;
  $('error').hidden=false;
  $('error').textContent=error.message || 'The simulation stopped. Reset the impact to start again.';
  $('status').textContent='Error';
  $('status').style.setProperty('--lamp','#ff602e');
  $('fire').disabled=true;
}

function status() {
  if(failed || room) return;
  const busy=active();
  const value=!loaded()?'Loading':!fired?'Ready':running?'Running':!busy?'Settled':'Paused';
  if ($('status').textContent!==value) {
    $('status').textContent=value;
    $('status').style.setProperty('--lamp',value==='Paused'?'#ffc56b':'#7cdda5');
  }
  $('fire').disabled=!loaded();
  const label=dropping() ? (fired?'Drop again':'Drop object') : 'Fire projectile';
  if ($('actionLabel').textContent!==label) $('actionLabel').textContent=label;
  $('dropHint').hidden=!dropping() || fired;
  const playIcon=running?'pause':'play';
  if ($('play').dataset.iconName!==playIcon) {
    $('play').dataset.iconName=playIcon;
    $('play').innerHTML=icon(playIcon);
  }
  $('play').disabled=!busy;
  $('step').disabled=!busy || stepTarget!==null || pendingStep!==null;
}

function metrics() {
  if (!loaded()) return;
  $('time').innerHTML=(1000*Math.min(...frames.map(f=>f.time))).toFixed(2)+' <small>ms</small>';
  $('pieces').textContent=frames.map(pieces).join(' / ');
  $('splits').textContent=frames.map(f=>f.stats.splits).join(' / ');
  if(count()===2) {
    frames.forEach((f,i)=>{
      $('labels').children[i].querySelector('small').textContent=
        `${(f.time*1000).toFixed(1)} ms · ${pieces(f)} ${pieces(f)===1?'piece':'pieces'}`;
    });
  }
}

function updateStep(stats) {
  if (realtime()) {
    const result=stats?.impulse;
    $('lastStep').textContent=result?.hits ? result.iterations : '—';
    $('activeTets').textContent=result?.hits ? (100*result.residual).toFixed(2)+'%' : '—';
    return;
  }
  $('lastStep').textContent=stats?.lastFemStep ? (stats.lastFemStep*1e6).toFixed(2)+' μs' : '—';
  $('activeTets').textContent=stats ? stats.activeTets.toLocaleString('en-US') : '—';
}

function properties() {
  const m=material(selected);
  const stats=frames[selected]?.stats;
  $('elements').textContent=stats ? stats.tets.toLocaleString('en-US') : '—';
  $('timestep').textContent=stats?.impulse ? stats.impulse.patches.toLocaleString('en-US') :
    stats ? (stats.dtFem*1e6).toFixed(2)+' μs' : '—';
  updateStep(stats);
  $('density').textContent=m.density.toLocaleString('en-US')+' kg/m³';
  $('young').textContent=(m.young/1e6)+' MPa';
}

// A dense fractured plate can send over 100,000 coordinates per frame.
function allFinite(array) {
  for (let i=0; i<array.length; i++) if (!Number.isFinite(array[i])) return false;
  return true;
}
function showFrame(i,frame) {
  try {
    if (!allFinite(frame.pos) || !allFinite(frame.balls)) {
      throw new Error('The simulation became unstable. Reset the target or reduce the '+(dropping()?'drop height.':'projectile speed.'));
    }
    frames[i]=frame;
    if (i===0 && frame.stats.drop && !frame.time) $('impactSpeed').textContent=frame.stats.drop.speed.toFixed(2)+' m/s';
    if (i===selected && !frame.time) properties();
    else if (i===selected && $('advanced').open) updateStep(frame.stats);
    view.update(i,frame);
    if (!loaded()) return;
    if (!fired && shape()!=='plate') aim();
    if (fired && !active() && !engines.some(e=>e.pending)) {
      running=false;
      pendingStep=stepTarget=null;
    }
    status();
    metrics();
  } catch(error){fail(error);}
}

function launchParams() {
  const {mass,speed,diameter}=state;
  const [x,y]=state.aims[shape()] ?? target().aim;
  const radius=diameter/2000;
  const point=[x,Math.max(radius+.002,y)];
  if (aimDepth!==undefined) point.push(aimDepth);
  return {speed,mass,radius,standoff:target().standoff,aim:point};
}
function aim() {
  if (dropping()) return;
  aimDepth=undefined;
  const shot=launchParams();
  $('energy').textContent=(.5*shot.mass*shot.speed**2).toFixed(2)+' J';
  if (shape()!=='plate') {
    if (!loaded()) return;
    aimDepth=view.depthAt(aimLane,...shot.aim) ?? 0;
    shot.aim.push(aimDepth);
  }
  view.aim(shot,state.thickness/1000,!fired);
}
function fire() {
  if (!loaded() || failed) return;
  if ($('scene').getBoundingClientRect().top<0) window.scrollTo(0,0);
  if (dropping() && fired) reset();
  fired=running=true;
  playbackTarget=null;
  pendingStep=stepTarget=null;
  if (dropping()) engines.forEach(engine=>engine.drop());
  else {
    view.hideAim();
    const shot=launchParams();
    engines.forEach(engine=>engine.shoot(shot));
  }
  status();
}

function reset() {
  failed=running=fired=false;
  playbackTarget=null;
  $('fps').textContent='— FPS';
  aimLane=0;
  aimDepth=undefined;
  pendingStep=stepTarget=null;
  $('error').hidden=true;
  $('viewport').classList.toggle('pair',count()===2);
  $('labels').innerHTML=count()===1?'':[0,1].map(i=>
    `<div>${i===0?'A':'B'} · ${name(i)}<small></small></div>`).join('');
  frames=Array(count()).fill(null);
  while (engines.length>count()) engines.pop().dispose();
  const h=Number(spacing().replace('focus',''))/1000;
  const focus=focused() ? { aim:launchParams().aim, radius:.072, outer:.025 } : null;
  const conservative=(paper()?state.paperIntegration:state.integration)==='conservative';
  const fast=realtime();
  $('fastOption').disabled=paper();
  $('integration').value=fast?'realtime':conservative?'conservative':'adaptive';
  $('solverNote').textContent=fast?'Approximate impact and rigid fragments':
    paper()?'Figure 3 uses finite elements':'Full deformation and crack propagation';
  $('stepTitle').textContent=fast?'Impact patches':'FEM step limit';
  $('lastTitle').textContent=fast?'PCG iterations':'Last FEM step';
  $('activeTitle').textContent=fast?'Relative residual':'Active elements';
  const drop=dropping() ? {height:state.dropHeight,tilt:state.tilt} : null;
  $('impactType').hidden=paper();
  $('dropMode').setAttribute('aria-pressed',!!drop);
  $('projectileMode').setAttribute('aria-pressed',!drop);
  $('dropSettings').hidden=!drop;
  $('projectileSettings').hidden=$('aimHint').hidden=!!drop;
  $('fire').querySelector('i').innerHTML=icon(drop?'drop':'fire');
  $('focusHint').hidden=!focus;
  $('refine').hidden=$('refine').disabled=!canFocus();
  $('resolution').value=spacing();
  const configs=frames.map((_,i)=>({
    drop,
    realtime:fast,
    material:material(i),
    wall:{shape:shape(),h,focus,thickness:state.thickness/1000,seed:state.seed},
    world:conservative ? {filteredDamping:false,safety:.65} : {},
    fragments:conservative ? {dtCoarse:.0004} : {},
  }));
  view.reset(configs);
  configs.forEach((cfg,i)=>{
    engines[i]??=new Engine(f=>showFrame(i,f),fail);
    engines[i].reset(cfg,$('mode').value);
  });
  aim();
  status();
}

function relaxationUI() {
  const m=material(selected);
  $('relaxTime').disabled=!m.relaxation;
  $('relaxHint').textContent=!m.relaxation ? 'Raise the viscous share to enable relaxation.' :
    realtime() ? 'Longer times slow the recovery of the temporary dent.' :
    'Under a held deformation, the viscous part of the shear stress fades over time.';
}

function materialsUI() {
  $('geometry').hidden=paper();
  $('materialHeading').textContent=paper()?'Target plate':'Material';
  $('height').textContent=Math.round(target().height*1000)+' mm high';
  for (const b of $('shapes').children) b.setAttribute('aria-pressed',b.dataset.shape===shape());
  $('lanes').hidden=count()===1;
  $('paper').hidden=!paper();
  $('more').hidden=$('materials').hidden=$('families').hidden=$('materialInfo').hidden=paper();
  $('parameters').hidden=paper();
  const expanded=family==='All';
  $('more').setAttribute('aria-expanded',expanded);
  $('more').firstChild.textContent=expanded?'Show less':'All '+Object.keys(materials).length+' materials';
  for(const b of $('families').children) b.setAttribute('aria-pressed',b.textContent===family);
  [...$('lanes').children].forEach((b,i)=>{
    b.setAttribute('aria-pressed',i===selected);
    b.textContent=(i===0?'A':'B')+' · '+name(i);
  });
  const visible=expanded?Object.keys(materials):families[family].slice();
  if(family==='Popular' && !visible.includes(state.keys[selected])) visible[5]=state.keys[selected];
  const grid=$('materials');
  for (const b of grid.children) {
    const key=b.dataset.key;
    b.hidden=!visible.includes(key);
    b.setAttribute('aria-pressed',state.keys[selected]===key);
  }
  // Keep keyboard navigation in the same order as the swatches.
  visible.forEach((key,i)=>{
    if(grid.children[i].dataset.key!==key)
      grid.insertBefore(grid.querySelector('[data-key="'+key+'"]'),grid.children[i]);
  });
  for(const b of $('walls').children) b.setAttribute('aria-pressed',+b.dataset.key===state.walls[selected]);
  const m=material(selected);
  $('materialInfo').firstElementChild.textContent=m.label;
  $('materialInfo').lastElementChild.textContent=m.blurb;
  $('parameterTitle').textContent=name(selected);
  for(const [key,unit] of Object.entries(materialUnits)) $(key).value=+(m[key]/unit).toFixed(6);
  relaxationUI();
  properties();
}
// The studio stays paused in the background. Both modes share its WebGL
// context and environment map, but use separate cameras and physics workers.
function openRoom() {
  if(room) return;
  running=false;
  stepTarget=pendingStep=playbackTarget=null;
  setExperiment('room');
  view.suspended=true;
  view.controls.enabled=false;
  document.body.classList.add('inRoom');
  $('roomHud').hidden=$('roomBar').hidden=false;
  $('scene').setAttribute('aria-label','First-person room. Move with WASD, drag to look, click to throw.');
  $('scene').setAttribute('aria-describedby','roomKeys');
  window.scrollTo(0,0);
  room=new RoomView(view,closeRoom);
}

function closeRoom() {
  room.dispose();
  room=null;
  if(location.hash==='#room') history.replaceState(null,'',location.pathname+location.search);
  setExperiment(experiment);
  document.body.classList.remove('inRoom');
  $('roomHud').hidden=$('roomBar').hidden=true;
  $('scene').setAttribute('aria-label','3D impact scene. Drag to orbit, scroll to zoom.');
  $('scene').setAttribute('aria-describedby','hint');
  view.suspended=false;
  view.controls.enabled=true;
  view.resize();
  view.dirty=true;
  $('fps').textContent='— FPS';
  if(failed) reset();
  else { $('error').hidden=true; status(); }
}

function switchExperiment(value) {
  if(value==='room') return openRoom();
  if(room) {
    closeRoom();
    if(value===experiment) return;
    setExperiment(value);
  }
  experiment=value;
  selected=0;
  family='Popular';
  materialsUI();
  reset();
}
function choose(value) {
  if(paper()) state.walls[selected]=value;
  else {
    state.keys[selected]=value;
    state.custom[selected]={};
  }
  materialsUI();
  reset();
}
function switchMode(mode) {
  engines.forEach(e=>e.setMode(mode));
  const legend=$('legend');
  legend.hidden=mode==='material'||mode==='fragments';
  if (mode==='solver') {
    legend.innerHTML=['FEM','Rigid','Asleep','Fixed'].map((label,i)=>
      `<span class="key" style="background:${stateColors[i]}"></span>${label}`).join('');
  } else {
    legend.innerHTML='0<span class="scale"></span>'+(mode==='stress'?'1× strength or more':'100% of limit');
  }
}
function pause() {
  if (!active()) return;
  running=!running;
  playbackTarget=null;
  // Finish any in-flight command and align the two clocks before inspection.
  pendingStep=running?null:0;
  stepTarget=null;
  status();
}
function step() {
  if (!active() || stepTarget!==null || pendingStep!==null) return;
  running=false;
  pendingStep=(+$('speed').value)/60;
  status();
}

// Keep both lanes within a display step of one another. A lane that ran out
// of its CPU budget catches up before the other can move substantially ahead.
function advance(seconds) {
  if (failed || !loaded()) return;
  const t=Math.min(...frames.map(f=>f.time));
  const deltaTime=seconds*(+$('speed').value);
  // Carry elapsed time across a busy worker or a late frame. Bound the
  // queue so returning from a background tab does not launch a long job.
  if (running && realtime()) playbackTarget=Math.min(t+.1,(playbackTarget??t)+deltaTime);
  if (engines.some(e=>e.pending)) return;
  if (pendingStep!==null) {
    stepTarget=Math.max(...frames.map(f=>f.time))+pendingStep;
    pendingStep=null;
  }
  if (!running && stepTarget===null) return;
  const target=stepTarget??playbackTarget??t+deltaTime;
  if(stepTarget!==null && t>=target-1e-10) {
    stepTarget=null;
    status();
    return;
  }
  for(let i=0; i<frames.length; i++) {
    const delta=target-frames[i].time;
    if (delta>1e-10) engines[i].advance(delta,engines[i].worker?12:6);
  }
}

let last=0, start=0, ticks=0, measuringPlayback=false, simStart=0;
function animate(now) {
  const dt=Math.min(.1,(now-last)/1000);
  if(room) {
    last=now;
    try { room.update(now,dt); } catch(e) { room.error(e); }
    requestAnimationFrame(animate);
    return;
  }
  const simTime=loaded()?Math.min(...frames.map(f=>f.time)):0;
  if(now-last>500 || measuringPlayback!==running || simTime<simStart) {
    start=now;
    simStart=simTime;
    ticks=0;
    measuringPlayback=running;
  }
  last=now;
  if (running && view.dirty) ticks++;
  if(running && now-start>500) {
    const rate=(simTime-simStart)*1000/(now-start);
    $('fps').textContent=Math.round(1000*ticks/(now-start))+' FPS · '+rate.toFixed(2)+'×';
    simStart=simTime;
    start=now;
    ticks=0;
  }
  try {
    advance(dt);
    view.draw();
  } catch(error) {fail(error);}
  requestAnimationFrame(animate);
}

function bind() {
  const setCamera=pick('camera',v=>view.fit(v));
  pick('mode',switchMode);
  setExperiment=pick('experiment',switchExperiment);
  $('roomMode').onclick=openRoom;
  pick('speed',()=>{});
  view=new View($('scene'),$('axis'),(x,y,index)=>{
    state.aims[shape()]=[x,y];
    aimLane=index;
    if(focused() && !fired) reset();
    else aim();
  },()=>setCamera('perspective'));
  for (const method of ['projectile','drop']) {
    $(method+'Mode').onclick=()=>{
      if (state.method===method) return;
      state.method=method;
      $('settings').scrollTop=0;
      reset();
    };
  }
  for (const [key,{label}] of Object.entries(TARGETS)) {
    const b=document.createElement('button');
    b.type='button';
    b.dataset.shape=key;
    b.innerHTML=icon(key)+label;
    b.onclick=()=>{
      if (key===state.shape) return;
      state.shape=key;
      materialsUI();
      reset();
    };
    $('shapes').append(b);
  }
  $('home').onclick=()=>{ setCamera('perspective'); view.fit('perspective'); };
  for(const id of ['mesh','grid']) {
    $(id).onclick=()=>{
      const on=$(id).getAttribute('aria-pressed')!=='true';
      $(id).setAttribute('aria-pressed',on);
      view.toggle(id,on);
    };
  }
  populateMaterials($('materials'),$('walls'),choose);
  for(const label of Object.keys(families)) {
    const b=document.createElement('button');
    b.textContent=label;
    b.onclick=()=>{family=label; materialsUI();};
    $('families').append(b);
  }
  $('more').onclick=()=>{ family=family==='All'?'Popular':'All'; materialsUI(); };
  for(const b of $('lanes').children) b.onclick=()=>{
    selected=+b.dataset.lane;
    materialsUI();
  };
  const fields={};
  for (const [key,label,unit,min,max,stepSize] of [
    ['dropHeight','Drop height','m',.1,3,.1],
    ['tilt','Tilt','°',0,180,1],
  ]) {
    fields[key]=slider('dropSliders',key,label,unit,min,max,stepSize,state[key],value=>{
      state[key]=value;
      reset();
    });
  }
  for (const [key,label,unit,min,max,stepSize] of [
    ['thickness','Thickness','mm',6,24,1],
    ['speed','Velocity','m/s',2,24,.5],
    ['mass','Mass','kg',.5,5,.1],
    ['diameter','Diameter','mm',60,140,2],
  ]) {
    const plate=key==='thickness';
    const id=plate?key:'ball'+key[0].toUpperCase()+key.slice(1);
    fields[key]=slider(plate?'plateSliders':'ballSliders',id,label,unit,min,max,stepSize,state[key],value=>{
      const oldY=launchParams().aim[1];
      state[key]=value;
      if (plate || (focused() && !fired && oldY!==launchParams().aim[1])) reset();
      else aim();
    });
  }
  for (const key of ['resolution','integration']) {
    $(key).onchange=()=>{
      const field=paper()?'paper'+key[0].toUpperCase()+key.slice(1):key;
      state[field]=$(key).value;
      if(key==='integration') relaxationUI();
      reset();
    };
  }
  $('advanced').ontoggle=()=>{
    if ($('advanced').open) {
      properties();
      $('advanced').scrollIntoView({block:'nearest'});
    }
  };
  numberField('seed',v=>{state.seed=v;reset();});
  for(const [key,unit] of Object.entries(materialUnits)) {
    numberField(key,v=>{
      state.custom[selected][key]=v*unit;
      relaxationUI();
      reset();
    });
  }
  $('restore').onclick=()=>{
    state=defaults();
    family='Popular';
    for(const [key,set] of Object.entries(fields)) set(state[key]);
    $('seed').value=state.seed;
    $('resolution').value=state.resolution;
    $('integration').value=state.integration;
    materialsUI();
    reset();
  };
  $('reset').onclick=reset;
  $('fire').onclick=fire;
  $('play').onclick=pause;
  $('step').onclick=step;
  $('help').onclick=()=>{
    room?.controls.release();
    if(running && active()) pause();
    $('guide').showModal();
  };
  $('close').onclick=()=>$('guide').close();
  $('guide').onclick=e=>{if(e.target===$('guide')) $('guide').close();};
  // Clicking a material should leave Space available for firing. Keep the
  // normal Space activation behavior when tabbing to any button.
  document.addEventListener('click',e=>{
    if (e.detail>0) e.target.closest('button')?.blur();
  });
  $('full').hidden=!document.fullscreenEnabled;
  $('full').onclick=async()=>{
    if(document.fullscreenElement) await document.exitFullscreen();
    else await document.documentElement.requestFullscreen();
  };
  window.addEventListener('keydown',e=>{
    if (room || e.altKey || e.ctrlKey || e.metaKey || $('guide').open ||
        e.target.matches('input:not([type=range]),select,textarea,summary') || e.repeat) return;
    if(e.code==='Space' && e.target.matches('button:focus-visible') && e.target.id!=='fire') return;
    const id={Space:'fire',KeyR:'reset',KeyP:'play',Period:'step',KeyM:'mesh',KeyG:'grid',KeyC:'home'}[e.code];
    if(id){ e.preventDefault(); $(id).click(); }
  });
  materialsUI();
  reset();
  // A shared link can open straight into the first-person room. No server
  // rewrites are needed when the project lives under a GitHub Pages subpath.
  const followLink=()=>{
    if(location.hash==='#room') openRoom();
    else if(room) closeRoom();
  };
  window.addEventListener('hashchange',followLink);
  followLink();
  requestAnimationFrame(animate);
}

try {
  bind();
} catch(error) {
  fail(error);
}
