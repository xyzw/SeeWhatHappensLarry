import { Raycaster, Scene, Vector3 } from '../vendor/three/three.module.js';
import { Fracture } from '../src/sim/fracture.js';
import { car } from '../src/game/car.js';
import { Shell } from '../src/game/shell.js';
import { check, summary } from './harness.js';

// Cast against the intact car first. A second swing must hit the new
// surface indices, which no longer match the original display triangles.
function aim(target,u,shell) {
  const p=new Vector3(...target.root.userData.glassSurface(u,.52));
  const dir=target.kind==='lamp' ? new Vector3(-Math.sign(p.x),0,0) : new Vector3(-.5,-.85,0).normalize();
  const hits=new Raycaster(p.addScaledVector(dir,-.5),dir).intersectObjects(target.meshes??target.root.children);
  return shell ? hits.find(hit=>shell.attached(hit)) : hits[0];
}

function strike(name,shell,hit) {
  const {sim,stats,plate}=shell, {world:w,fragments:fr}=sim;
  const nodes=w.nNodes, steps=stats.steps, splits=stats.splits;
  const component=steps ? fr.rigids[fr.nodeRigid[hit.face.a]] : null;
  const expected=component?.tets.length ?? w.nTets;
  if(steps) check(component?.fixed && expected<w.nTets,'repeat ray selects an anchored remnant');
  shell.strike(hit,hit.face.normal);
  // With a stationary patch, the largest transfer occurs when its
  // effective mass equals the tip mass: 39.375 J * (1 + .08)^2 / 4.
  let energy=0;
  for(const n of w.activeNodes.subarray(0,w.nActiveNodes))
    energy+=.5*w.mass[n]*(w.v[3*n]**2+w.v[3*n+1]**2+w.v[3*n+2]**2);
  check(energy>0 && energy<12,name+' receives a local impulse below 12 J');
  check(sim.fracture instanceof Fracture && !sim.realtime && w.nActiveTets===expected &&
    w.activeNodes.subarray(0,w.nActiveNodes).some(n=>w.v[3*n] || w.v[3*n+1] || w.v[3*n+2]),
    name+' transfers the tool impulse to the struck FEM component');

  const time=sim.time;
  shell.step(0,1/60);
  shell.step(Infinity,0);
  check(shell.solving && sim.time===time && stats.steps===steps,
    name+' preserves a pending impact across zero budget and paused frames');
  shell.setView('stress');
  let peak=0;
  // Advance a fixed number of display frames without a CPU-dependent budget.
  for(let i=0;i<20 && shell.solving;i++) {
    shell.step(Infinity,1/60);
    for(const stress of w.sNorm2) peak=Math.max(peak,stress);
  }
  check(w.lastFemStep>0 && stats.steps>steps && Number.isFinite(peak) &&
    Math.sqrt(peak)>sim.cfg.material.toughness && stats.splits>splits && w.nNodes>nodes && w.faceCrack.some(Boolean),
    name+' develops stress and splits tetrahedra along crack faces');
  check(!shell.solving && w.nActiveTets===0 && fr.nRigid>0 && fr.nStatic>0 &&
    fr.rigids.reduce((n,b)=>n+(b?.tets.length??0),0)===w.nTets,
    name+' hands all elements to moving or anchored fragments');
  const moving=fr.rigids.filter(b=>b&&!b.fixed);
  check(moving.every(b=>Math.hypot(...b.vel)<5 && Math.hypot(...b.omega)<30.01),
    name+' releases shards without excessive speed or spin');

  const colors=plate.skin.geometry.attributes.color.array;
  const diagnostic=plate.mesh.visible && colors.subarray(0,3*w.nNodes).every(Number.isFinite);
  shell.setView('material');
  check(diagnostic && !plate.mesh.visible && plate.skin.material===plate.finishes[0] &&
    (!shell.target || shell.target.meshes.includes(plate.skin)),
    name+' keeps the cracked surface when leaving the stress display');
  const before=w.x.slice(0,3*w.nNodes), endSteps=stats.steps, start=sim.time;
  for(let i=0;i<20;i++) shell.step(Infinity,1/60);
  check(Math.abs(sim.time-start-20/60)<=fr.dtCoarse+1e-10,
    name+' carries fractional rigid steps across display frames');
  const positions=plate.skin.geometry.attributes.position.array;
  check(w.nActiveTets===0 && stats.steps===endSteps &&
    before.some((v,j)=>Math.abs(w.x[j]-v)>.002) &&
    before.every((_,j)=>Number.isFinite(w.x[j]) && positions[j]===Math.fround(w.x[j])),
    name+' moves debris with finite rendered positions after handoff');
}

function windshield(target,u) {
  const hit=aim(target,u), shell=new Shell(target,hit.point);
  strike('Windshield',shell,hit);
  // Track where the liberated glass originated, independent of where it
  // landed and of how many nodes were duplicated during fracture.
  const {fragments,world}=shell.sim;
  let moment=0,mass=0;
  for(const body of fragments.rigids) if(body && !body.fixed) {
    for(const n of body.nodes) {
      moment+=world.mass[n]*world.X[3*n+2];
      mass+=world.mass[n];
    }
  }
  return {shell,z:moment/mass};
}

const parts=car(new Scene()), screen=parts.find(t=>t.name==='Windshield');
const left=windshield(screen,.30);
const right=windshield(car(new Scene()).find(t=>t.name==='Windshield'),.70);
check(left.z<-.1 && right.z>.1,'moving the strike across the windshield shifts the detached mass across the centreline');
const followup=aim(screen,.70,left.shell);
check(!!followup,'the far side is still attached and can be struck');
const initial=left.shell.sim;
if(followup) strike('Repeat swing',left.shell,followup);
check(left.shell.sim===initial,'a hit outside the fine zone keeps the damaged mesh');

// The player can inspect one spot, then turn before making first contact.
// These hits also exercise a pair of different meshes with equal index counts.
const pane=car(new Scene()).find(t=>t.name==='Windshield');
const preview=new Shell(pane,aim(pane,.25).point);
preview.setView('stress');
const redirected=aim(pane,.50),direct=new Shell(pane,redirected.point);
check(preview.stats.tets===direct.stats.tets,'the two aim points exercise equal-sized windshield meshes');
preview.strike(redirected,redirected.face.normal);
const {world:w}=preview.sim;
check(preview.sim.viewMode==='stress' && preview.plate.mesh.visible &&
  preview.stats.tets===direct.stats.tets && preview.focus.equals(redirected.point) &&
  w.tet.every((n,i)=>n===direct.sim.world.tet[i]) &&
  preview.plate.edge.geometry.drawRange.count===direct.plate.edge.geometry.drawRange.count,
  'moving off the inspected spot refines at contact with no spurious crack edges');
check(preview.radius===.095 && w.bodies[0].addedMass<=w.bodies[0].mass*.02*preview.sim.cfg.mesh.massBudgetFraction,
  'refinement preserves the crowbar footprint and limits mass scaling to the fine patch');
preview.remesh(0);
check(preview.sim.world===w && preview.solving && preview.stats.steps===0,
  'changing detail between contact and the first solve step preserves the pending impulse');

for(const lamp of parts.filter(t=>t.kind==='lamp')) {
  const hit=aim(lamp,.30);
  strike(lamp.name,new Shell(lamp,hit.point),hit);
}

const vase=new Shell();
vase.root.position.set(-1.66,.86,-4.42);
vase.root.updateMatrixWorld(true);
const ray=new Raycaster(new Vector3(-1.66,1.2,-2.95),new Vector3(0,0,-1));
const hit=ray.intersectObjects([vase.plate.skin,vase.plate.rim])[0];
strike('Vase on the driveway table',vase,hit);
const {fragments:fr}=vase.sim;
const mass=fixed=>fr.rigids.reduce((sum,b)=>sum+(b?.fixed===fixed?b.mass:0),0);
check(fr.nRigid<100 && mass(true)>mass(false)/2,'a single blow leaves a substantial part of the vase on its base');
for(const rate of [30,60,120,144,165,240]) {
  const start=vase.sim.time,frames=Math.ceil(rate/5);
  for(let i=0;i<frames;i++) vase.step(Infinity,1/rate);
  check(Math.abs(vase.sim.time-start-frames/rate)<=fr.dtCoarse+1e-10,'debris stays within one substep of display time at '+rate+' Hz');
}
summary('shell_test');
