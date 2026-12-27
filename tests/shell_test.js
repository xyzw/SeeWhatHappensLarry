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

  const colors=plate.skin.geometry.attributes.color.array;
  const diagnostic=plate.mesh.visible && colors.subarray(0,3*w.nNodes).every(Number.isFinite);
  shell.setView('material');
  check(diagnostic && !plate.mesh.visible && plate.skin.material===plate.finishes[0] &&
    (!shell.target || shell.target.meshes.includes(plate.skin)),
    name+' keeps the cracked surface when leaving the stress display');
  const before=w.x.slice(0,3*w.nNodes), endSteps=stats.steps;
  for(let i=0;i<20;i++) shell.step(Infinity,1/60);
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
if(followup) strike('Repeat swing',left.shell,followup);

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
summary('shell_test');
