import * as T from '../vendor/three/three.module.js';
import { check, summary } from './harness.js';
import { loot } from '../src/game/loot.js';
import { PropImpact, prepareProp, previewProp, cancelProp } from '../src/game/props.js';
import { inspectProp } from '../src/game/shell.js';
import { DEFAULT_DETAIL, DETAILS } from '../src/game/detail.js';

function aimProp(id) {
  const root=loot(id);
  root.position.set(-1.4,id==='guitar'?0:.86,-4.42);
  root.rotation.y=-.16;
  root.updateMatrixWorld(true);
  const aim=new T.Box3().setFromObject(root).getCenter(new T.Vector3());
  if(id==='guitar') aim.y=.27;
  const eye=new T.Vector3(-1.4,1.55,-3);
  const ray=new T.Raycaster(eye,aim.clone().sub(eye).normalize());
  const hit=ray.intersectObject(root,true)[0];
  const normal=hit.face.normal.clone().transformDirection(hit.object.matrixWorld);
  if(normal.dot(ray.ray.direction)>0) normal.negate();
  return [{root,item:{id}},hit,normal];
}

for(const id of ['tv','stereo','camera','amp','guitar','trophy']) {
  const effect=new PropImpact(...aimProp(id));
  const {sim,stats}=effect;
  check(effect.step(0,.02) && effect.step(Infinity,0) && !sim.steps &&
    !sim.realtime && sim.world.nActiveTets>0,id+' starts in FEM and respects pause and time budgets');
  effect.step(Infinity,1/60);
  check(sim.time>0 && sim.time<.001 && stats.steps>0 &&
    effect.cells.every(c=>c.corners.length===6 && c.corners.every((n,i,a)=>n>=0 && Math.floor(n/12)===Math.floor(a[0]/12))),
    id+' maps every render cell to six corners in the same deforming prism');
  const first=effect.skins[0].geometry.attributes.position.array.slice();
  for(let frame=0;frame<16;frame++) effect.step(Infinity,1/60);
  check(stats.splits>0 && !sim.world.nActiveTets && stats.pieces>1 && sim.world.lastFemStep>0,
    id+' splits under stress and transfers to moving rigid fragments');
  const pieces=sim.fragments.rigids.filter(Boolean);
  const total=pieces.reduce((sum,b)=>sum+b.mass,0);
  check(pieces.some(b=>b.mass>.25*total) && pieces.every(b=>Math.hypot(...b.vel)<5),
    id+' retains a substantial piece and releases slower fragments');
  const start=sim.time;
  for(let i=0;i<10;i++) effect.step(Infinity,1/144);
  check(Math.abs(sim.time-start-10/144)<=sim.fragments.dtCoarse+1e-10,
    id+' tracks elapsed time on a high refresh rate display');
  check(effect.skins.every(({geometry:g})=>g.attributes.position.count>0 &&
    g.attributes.position.array.every(Number.isFinite) && g.attributes.normal.array.every(Number.isFinite))
    && first.some((x,i)=>Math.abs(x-effect.skins[0].geometry.attributes.position.array[i])>.005),
    id+' original finishes deform and separate with finite vertices');

  let previous=0;
  for(let level=0;level<DETAILS.length;level++) {
    const shot=level===DEFAULT_DETAIL ? effect : new PropImpact(...aimProp(id),level);
    if(shot!==effect) for(let i=0;i<17;i++) shot.step(Infinity,1/60);
    const {world:w}=shot.sim;
    check(w.nTets>previous && !w.nActiveTets && shot.stats.splits>0 && shot.stats.pieces>1 &&
      shot.skins.every(s=>s.geometry.attributes.position.array.every(Number.isFinite)),
      id+' level '+level+' increases the element count and produces finite fragments');
    previous=w.nTets;
  }
}
// Identical material, mesh and tool energy. Only the strike moves.
function pattern(x) {
  const root=loot('tv');
  const point=new T.Vector3(x,.27,.25);
  const effect=new PropImpact({root,item:{id:'tv'}},{point},new T.Vector3(0,0,1));
  effect.sim.advance(.006,Infinity);
  return effect.sim.world.faceCrack;
}
const left=pattern(-.24),right=pattern(.24);
check(left.some((c,i)=>c!==right[i]),'left and right impacts open different faces on the same television');

// Hit the same spot with no preparation, with only the mesh prepared, with
// a suspended clipping iterator, and with all clipped geometry ready.
function preparedShot(limit) {
  const phase=limit===Infinity?'full preparation':limit===0?'no preparation':limit===1?'mesh preparation':'partial clipping';
  const root=loot('tv'),target={root,item:{id:'tv',state:'display'}};
  const original=root.children.map(s=>({g:s.geometry,m:s.material,v:s.material.version,cast:s.castShadow}));
  let disposals=0;
  for(const {g} of original) g.addEventListener('dispose',()=>disposals++);
  const task=limit ? prepareProp(target) : null;
  let done=false;
  for(let i=0;i<limit && !done;i++) done=task.next().done;
  check(done===(limit===Infinity) && target.item.state==='display' && !disposals &&
    root.children.every((s,i)=>s.geometry===original[i].g && s.castShadow===original[i].cast),
    phase+' leaves the displayed object intact');

  // Move the entire support after preparing. This transform is deliberately
  // stale until the hit is converted from world space in the constructor.
  const stand=new T.Group();
  stand.add(root);
  stand.position.set(1,.86,-3);
  stand.rotation.y=.62;
  const point=new T.Vector3(.21,.27,.25).applyQuaternion(stand.quaternion).add(stand.position);
  const normal=new T.Vector3(0,0,1).applyQuaternion(stand.quaternion);
  target.item.state='lost';
  const effect=new PropImpact(target,{point},normal);
  check(!effect.sim.steps && effect.sim.time===0 && effect.sim.world.groundY===-.86 &&
    effect.sim.fragments.pedestalHalf===.386 && !!effect.ready===done && (!task || task.next().done),
    'the first strike after '+phase+' owns the pending work and uses current world placement');
  effect.step(0,1/60);
  check(!disposals && root.children.every((s,i)=>s.geometry===original[i].g && s.geometry.attributes.normal),
    'zero budget after '+phase+' leaves renderable geometry');
  for(let i=0;i<16;i++) effect.step(Infinity,1/60);
  check(disposals===original.length && root.children.every((s,i)=>
    s.material===original[i].m && s.material.version===original[i].v),
    'skin attachment replaces each buffer once with no material change after '+phase);
  return effect;
}
const cold=preparedShot(0);
const equal=(a,b)=>a.length===b.length && a.every((v,i)=>v===b[i]);
for(const limit of [1,5,Infinity]) {
  const shot=preparedShot(limit);
  check(shot.stats.splits>0 && equal(shot.sim.world.faceCrack,cold.sim.world.faceCrack) &&
    shot.skins.every((s,i)=>equal(s.geometry.attributes.position.array,
      cold.skins[i].geometry.attributes.position.array)),
    'idle preparation preserves the cold fracture pattern and textured motion');
}
const pickup={root:loot('camera'),item:{id:'camera',state:'display'}};
check(!previewProp(pickup),'an unprepared valuable has no diagnostic overlay');
const stale=prepareProp(pickup);
stale.next();
stale.next();
const preview=previewProp(pickup);
inspectProp(preview,'stress');
let released=false;
preview.plate.skin.geometry.addEventListener('dispose',()=>released=true);
pickup.item.state='bag';
cancelProp(pickup);
check(released && !previewProp(pickup) && !preview.overlay.parent && preview.skins.every(s=>s.visible),
  'a pickup releases its preview and restores the original finish');
check(stale.next().done && prepareProp(pickup).next().done,'a pickup cancels both suspended and newly queued preparation');
const priority={root:loot('amp'),item:{id:'amp',state:'display'}};
const background=prepareProp(priority);
background.next();
background.next();
for(const _ of prepareProp(priority)) { /* finish the aimed-at prop first */ }
check(background.next().done,'an idle iterator stops when priority preparation finishes the same skin');

const [cabinet,hit,normal]=aimProp('tv');
const old=prepareProp(cabinet,0);
old.next();
old.next();
for(const _ of prepareProp(cabinet,4)) { /* refine while the coarse clipper is suspended */ }
check(old.next().done,'a detail change retires the previous prop preparation');
const refreshed=new PropImpact(cabinet,hit,normal,1);
check(!refreshed.ready && refreshed.stats.tets<cold.stats.tets,
  'a hit before idle preparation restarts discards stale clipped geometry');

const [amp,contact,faceNormal]=aimProp('amp');
const original=amp.root.children.map(s=>s.geometry);
const coarse=prepareProp(amp,0);
coarse.next();
const low=previewProp(amp);
inspectProp(low,'stress');
const eye=new T.Vector3(-1.4,1.55,-3);
const ray=new T.Raycaster(eye,contact.point.clone().sub(eye).normalize());
amp.root.updateMatrixWorld(true);
const strikes=ray.intersectObject(amp.root,true);
check(low.target===amp && low.stats.tets===low.sim.world.nTets && low.plate.mesh.visible &&
  strikes[0].object===contact.object && strikes.every(h=>low.skins.includes(h.object)),
  'stress preview shows the prepared volume and leaves raycasts on the original skin');
inspectProp(low,'fragments');
check(low.plate.mode==='fragments' && !low.plate.mesh.visible && !low.sim.steps &&
  amp.root.children.length===original.length+1,'cycling diagnostics keeps a single unloaded mesh');
inspectProp(low,'material');
for(const _ of prepareProp(amp,4)) { /* rebuild using only the original painted surfaces */ }
const high=previewProp(amp);
inspectProp(high,'stress');
check(high.stats.tets>low.stats.tets && high.plate===low.plate && high.bound.length===original.length &&
  high.skins.every((s,i)=>s.geometry===original[i]),'refining reuses the preview and leaves the displayed geometry untouched');
inspectProp(high,'material');
const struck=new PropImpact(amp,contact,faceNormal,4);
inspectProp(struck,'stress');
struck.step(Infinity,1/60);
inspectProp(struck,'stress');
check(!previewProp(amp) && struck.sim===high.sim && struck.plate===high.plate && struck.stats.steps>0 &&
  amp.root.children.length===original.length+1,'the strike inherits the displayed solver and diagnostic buffers');
inspectProp(struck,'material');
check(amp.root.children.length===original.length && struck.skins.every(s=>s.visible),
  'material view restores the deformed skin without extra scene objects');
summary('props_test');
