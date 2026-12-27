import * as T from '../vendor/three/three.module.js';
import { car } from '../src/game/car.js';
import { MetalImpact, preparePanel } from '../src/game/metal.js';
import { CROWBAR } from '../src/game/impulse.js';
import { DEFAULT_DETAIL, DETAILS } from '../src/game/detail.js';
import { check, summary } from './harness.js';

const scene=new T.Scene(),panels=car(scene).filter(t=>t.kind==='metal');
scene.updateMatrixWorld(true);
check(panels.length===13,'thirteen distinct metal zones on the coupe');
for(const target of panels) {
  const box=target.bounds=new T.Box3().setFromObject(target.root);
  const aim=box.getCenter(new T.Vector3()),eye=aim.clone();
  eye.y=1.55;
  if(Math.abs(aim.z)>.5) eye.z+=Math.sign(aim.z)*1.36;
  else if(Math.abs(aim.x)>1.8) eye.x+=Math.sign(aim.x)*1.12;
  if(target.name.includes('fender')) aim.y=box.max.y-.07;
  const ray=new T.Raycaster(eye,aim.clone().sub(eye).normalize());
  const hit=ray.intersectObject(target.root,true)[0];
  const normal=hit.face.normal.clone().transformDirection(hit.object.matrixWorld);
  if(normal.dot(ray.ray.direction)>0) normal.negate();
  const g=hit.object.geometry,attr=g.attributes.position,before=attr.clone();
  const effect=new MetalImpact(target,hit,normal);
  effect.step(Infinity);
  const {world:w,stats}=effect;
  let depth=0;
  const p=new T.Vector3(),q=new T.Vector3();
  for(let i=0;i<attr.count;i++) {
    p.fromBufferAttribute(before,i);
    q.fromBufferAttribute(attr,i);
    depth=Math.max(depth,p.sub(q).dot(normal));
  }
  check(depth>.012 && depth<.03 && w.lastFemStep>0 && w.balls[0].vel[2]>0 &&
    stats.peakPlastic>.1 && stats.peakStress>0 && stats.steps===w.stepCount &&
    stats.tets===w.nActiveTets && stats.tets>900 && stats.splits===0 &&
    attr.array.every(Number.isFinite) && g.attributes.normal.array.every(Number.isFinite),
    target.name+' retains a 12–30 mm dent after contact, yielding and rebound');
}

function flatPanel() {
  const root=new T.Mesh(new T.PlaneGeometry(.8,.8,40,40),new T.MeshStandardMaterial());
  root.position.set(-2,.6,.8);
  root.rotation.y=-Math.PI/2;
  root.updateMatrixWorld();
  const sample=detail=>new MetalImpact({root},{point:root.position},new T.Vector3(-1,0,0),null,detail);
  return {root,sample};
}

const {root,sample}=flatPanel();
const impact=sample(), {position}=root.geometry.attributes;
const middle=(position.count-1)/2;
check(impact.step(Infinity,0) && !impact.world.stepCount,'a paused animation holds the solver');
check(impact.step(Infinity,.045) && impact.world.time>=.0045 && impact.world.time<.0046 &&
  position.getZ(middle)<-.01,'display time limits progress even with an unlimited CPU budget');
check(impact.step(0,.2) && impact.world.time<.0046 && !impact.step(Infinity,0),
  'a deferred solve can catch up within a new frame budget');
const oneShot=flatPanel();
oneShot.sample().step(Infinity);
check(position.array.every((v,i)=>Math.abs(v-oneShot.root.geometry.attributes.position.array[i])<1e-6),
  'partitioning the contact across frames preserves the deformation');
check(position.getZ(0)===0 && position.getZ(middle)<-.018 && position.getZ(middle)>-.026,
  'the patch is local and its tangent frame preserves the inward direction on a rotated panel');
const paint=root.material,finish=root.geometry.attributes.color.array.slice();
impact.setView('stress');
const stress=root.geometry.attributes.color.array.slice();
impact.setView('fragments');
check(stress.some((v,i)=>v!==root.geometry.attributes.color.array[i]),'stress and plastic strain give distinct fields');
impact.setView('material');
check(paint===root.material && finish.every((v,i)=>v===root.geometry.attributes.color.array[i]),
  'the natural finish is restored exactly after diagnostics');
impact.setView('stress');
const again=sample(),old=position.getZ(middle);
again.setView('stress');
again.step(Infinity);
again.setView('material');
check(root.material===paint && position.getZ(middle)<old-.015 && position.getZ(middle)>old-.03 && !again.step(Infinity),
  'another strike adds to the retained dent without baking diagnostic colors into the paint');
const held=flatPanel(),stationary=held.sample();
stationary.world.balls[0].vel.fill(0);
stationary.step(Infinity);
check(stationary.stats.peakPlastic===0 && Math.abs(held.root.geometry.attributes.position.getZ(middle))<1e-8,
  'removing the tool velocity removes the dent');

// Leave all five hits in flight while switching levels, then resume them.
const hits=[];
for(let level=0;level<DETAILS.length;level++) {
  preparePanel(level);
  const sheet=flatPanel(),dent=sheet.sample(level);
  dent.step(Infinity,.045);
  hits.push({dent,position:sheet.root.geometry.attributes.position});
}
check(hits[DEFAULT_DETAIL].dent.stats.tets===impact.stats.tets && hits.every(({dent},i)=>
  !i || dent.stats.tets>hits[i-1].dent.stats.tets),
  'each higher mesh setting refines the local steel solve and the middle level matches the default');
for(const {dent,position} of hits) {
  dent.step(Infinity);
  const depth=-position.getZ(middle);
  check(depth>.012 && depth<.03 && dent.world.balls[0].vel[2]>0 && dent.stats.peakPlastic>.1 &&
    position.getZ(0)===0 && position.array.every(Number.isFinite),
    dent.stats.tets+' steel tets preserve local yielding and rebound across detail changes');
}
const fresh=flatPanel().sample(0);
check(fresh.world!==hits[0].dent.world && fresh.world.time===0 && fresh.world.ep.every(v=>v===0),
  'returning to a cached mesh starts with unstressed steel');

// The sheet normal is world -X. Its two tangent directions are +Z and
// +Y, so rolling the shaft through 90 degrees must turn the long dent.
function contact(axis,level,speed=CROWBAR.speed,slide=0) {
  const {root}=flatPanel(),point=root.position,normal=new T.Vector3(-1,0,0);
  const radius=.016,center=point.clone().addScaledVector(normal,radius);
  const a=center.clone().addScaledVector(axis,axis.x<0?0:-.2);
  const b=center.clone().addScaledVector(axis,.2);
  const tool={a,b,radius,speed,velocity:new T.Vector3(speed,slide,0)};
  const dent=new MetalImpact({root},{point,tool},normal,null,level);
  const w=dent.world,ball=w.balls[0],initial=w.energy().total;
  dent.step(Infinity);
  const pos=root.geometry.attributes.position;
  const depth=(x,y)=>-pos.getZ(middle+x+41*y);
  const spread=depth(3,0)+depth(-3,0)-depth(0,3)-depth(0,-3);
  const bounded=w.balls.length===1 && ball.mass===CROWBAR.mass && ball.hits>0 && ball.vel[2]>0 &&
    initial<=.5*CROWBAR.mass*CROWBAR.speed**2+1e-8 && w.energy().total<initial;
  return {depth:depth(0,0),spread,bounded};
}
for(let d=0;d<DETAILS.length;d++) {
  const tip=contact(new T.Vector3(-1,0,.4).normalize(),d);
  const shaft=contact(new T.Vector3(0,0,1),d);
  check(tip.bounded && shaft.bounded && tip.depth>shaft.depth && shaft.depth>.008 && shaft.spread>.005,
    DETAILS[d].name+' resolves the cap and the wider shaft dent with one rebounding tool');
}
const vertical=contact(new T.Vector3(0,1,0),DEFAULT_DETAIL);
const glancing=contact(new T.Vector3(0,0,1),DEFAULT_DETAIL,2,12);
check(vertical.bounded && vertical.spread<-.005,'the long dent follows the shaft orientation');
check(glancing.bounded && glancing.depth>0 && glancing.depth<.006,
  'a sliding hit stays shallow and respects the swing energy budget');
summary('metal_test');
