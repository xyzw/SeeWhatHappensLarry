import { Scene, Vector3, Box3, Raycaster } from '../vendor/three/three.module.js';
import { car } from '../src/game/car.js';
import { Chassis } from '../src/game/chassis.js';
import { MetalImpact } from '../src/game/metal.js';
import { Damage } from '../src/game/damage.js';
import { DEFAULT_DETAIL, DETAILS } from '../src/game/detail.js';
import { check, summary } from './harness.js';

function coupe() {
  const scene=new Scene(),parts=car(scene);
  scene.updateMatrixWorld(true);
  for(const t of parts) t.bounds=new Box3().setFromObject(t.root).expandByScalar(.03);
  return {scene,parts};
}
function aim(parts,name,eye,point) {
  const target=parts.find(t=>t.name===name);
  const dir=new Vector3(...point).sub(new Vector3(...eye)).normalize();
  const hit=new Raycaster(new Vector3(...eye),dir).intersectObject(target.root,true)[0];
  const normal=hit.face.normal.clone().transformDirection(hit.object.matrixWorld);
  if(normal.dot(dir)>0) normal.negate();
  return {target,hit,dir,normal};
}
const hood=parts=>aim(parts,'Hood',[2.9,1.55,.5],[1.5,.75,.25]);
const door=parts=>aim(parts,'Right door',[0,1.3,2],[0,.6,.85]);
const equal=(a,b)=>a.length===b.length && a.every((v,i)=>v===b[i]);

// Traverse *faces*, not just coincident vertices. This catches gaps between
// sections or incompatible tetrahedron diagonals across a common quad.
const frame=new Chassis(),w=frame.world;
function connected(w) {
  const seen=new Set([0]);
  for(const t of seen) for(let j=4*t;j<4*t+4;j++) if(w.tetNbr[j]>=0) seen.add(w.tetNbr[j]);
  return seen.size===w.nTets && w.nActiveTets===w.nTets;
}
check(w.nTets===1716 && connected(w),
  'floor, roof, pillars and body form a single connected FEM volume');
const mounts=[];
for(let i=0;i<w.nNodes;i++) if(w.clamped[i]) mounts.push(i);
check(mounts.length===4 && new Set(mounts.map(i=>[Math.sign(w.X[3*i]),Math.sign(w.X[3*i+2])].join())).size===4,
  'one fixed suspension mount per corner');

function strike(frame,shot) {
  return new MetalImpact(shot.target,shot.hit,shot.normal,frame,frame.detail);
}
function solve(frame,patches,dt) {
  for(let i=0;i<200;i++) {
    for(const patch of patches) patch.step(Infinity,dt);
    if(!frame.step(Infinity,dt)) return;
  }
  throw Error('Chassis did not settle');
}
let previous=0;
for(let detail=0;detail<DETAILS.length;detail++) {
  const body=new Chassis(detail),grid=body.world;
  const fixed=[];
  for(let i=0;i<grid.nNodes;i++) if(grid.clamped[i]) fixed.push(grid.X.slice(3*i,3*i+3));
  check(grid.nTets>previous && connected(grid) && fixed.length===4 &&
    mounts.every(i=>fixed.some(p=>equal(p,w.X.subarray(3*i,3*i+3)))) &&
    Math.abs(grid.bodies[0].mass/w.bodies[0].mass-1)<.005,
    DETAILS[detail].name+' refines the connected chassis with unchanged mounts and mass within 0.5%');
  previous=grid.nTets;
  if(detail===DEFAULT_DETAIL) {
    check(equal(grid.X,w.X) && equal(grid.tet,w.tet),'the default chassis matches the middle slider position');
    continue;
  }
  solve(body,[strike(body,hood(coupe().parts))],1/60);
  check(body.stats.peakPlastic>0 && grid.x.every(Number.isFinite) && grid.v.every(v=>v===0) &&
    body.stress.some((s,i)=>grid.X[3*i]<-1 && s>100),
    DETAILS[detail].name+' carries the hood strike through the frame and settles');
}
const shot=hood(coupe().parts),first=strike(frame,shot);
const ball=first.world.balls[0],initialMomentum=ball.mass*ball.vel[2];
first.step(Infinity);
check(frame.step(0,.1) && frame.step(Infinity,0) && w.stepCount===0,
  'pause and exhausted budget leave queued reactions intact');
// The reaction equals the drop in total momentum. Compare its magnitude
// with the momentum lost along the plate normal before distributing it.
const patch=first.world,tool=patch.balls[0],reaction=new Vector3();
for(const sample of first.support.pending) reaction.add(sample);
let finalMomentum=tool.mass*tool.vel[2];
for(let i=0;i<patch.nNodes;i++) finalMomentum+=patch.mass[i]*patch.v[3*i+2];
check(Math.abs(reaction.dot(shot.normal)-(initialMomentum-finalMomentum))<1e-9 && reaction.dot(shot.normal)<0,
  'contact and rebound pass their measured support impulse into the body');
solve(frame,[first],Infinity);
check(w.lastFemStep>0 && w.stepCount>100 && frame.stats.peakPlastic>0 &&
  frame.stress.some((s,i)=>w.X[3*i]<-1 && s>100),
  'a hood strike yields steel and transmits stress through the rear of the car');
check(mounts.every(i=>[0,1,2].every(k=>w.x[i*3+k]===w.X[i*3+k])) &&
  w.v.every(v=>v===0) && w.x.some((v,i)=>Math.abs(v-w.X[i])>.0001),
  'the four suspension mounts stay put while residual deformation survives settling');
const other=new Chassis();
solve(other,[strike(other,hood(coupe().parts))],1/144);
check(equal(w.x,other.world.x) && equal(w.ep,other.world.ep),
  'slicing the same hit across frames preserves deformations and plastic history');

const pair=new Chassis(),vehicle=coupe();
solve(pair,[strike(pair,hood(vehicle.parts)),strike(pair,door(vehicle.parts))],1/60);
check(!pair.supports.size && Math.abs(pair.world.time-w.time)<=w.dtFem &&
  !equal(pair.world.x,w.x) && pair.world.x.every(Number.isFinite),
  'overlapping blows both load the same car without doubling its simulation time');

const yard=coupe(),damage=new Damage(yard.scene,yard.parts),{chassis,bodywork}=damage;
const panel=hood(yard.parts).target;
const attr=panel.root.children[0].geometry.attributes.position,rest=attr.array.slice();
const fender=()=>aim(yard.parts,'Right front fender',[2.79,1.55,2.33],[1.3,.75,.88]);
function swing({target,hit,dir}) {
  const impact=damage.hit(target,hit,dir);
  for(let i=0;i<300 && damage.active.size;i++) damage.step(1/60);
  check(!damage.active.size && impact.stats.chassisTets===chassis.world.nTets &&
    damage.shadowDirty,target.name+' and the frame settle within the shared stepping loop');
}
swing(fender());
const after=attr.array.slice(),history=chassis.world.ep.slice();
check(bodywork.panels.length===13 && after.some((x,i)=>Math.abs(x-rest[i])>.0001) &&
  after.every((x,i)=>Math.abs(x-rest[i])<.02),
  'all metal zones are bound and a fender strike moves the adjacent hood');
damage.setView('stress');
const colors=panel.root.children[0].geometry.attributes.color.array;
const stress=colors.slice(),wire=bodywork.wire;
check(wire.visible && wire.geometry.attributes.position.array.every((x,i)=>x===Math.fround(chassis.world.x[i])) &&
  stress.some((c,i)=>c!==stress[i%3]),'the stress view follows the deformed volume and paints neighbouring panels');
damage.setView('fragments');
check(!wire.visible && !equal(stress,colors),'plastic strain and stress have separate displays');
damage.setView('material');
check(equal(after,attr.array) && colors.every(v=>v===1),'view changes preserve geometry and restore unscuffed neighbouring paint');
swing(fender());
check(chassis.stats.steps>500 && !equal(history,chassis.world.ep) &&
  chassis.world.x.every(Number.isFinite) && !equal(after,attr.array),
  'the second hit continues from the same deformed structure');
summary('chassis_test');
