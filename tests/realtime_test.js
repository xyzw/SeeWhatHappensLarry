import { check, approx, summary } from './harness.js';
import { LaneSim } from '../src/sim/lane.js';
import { getMaterial } from '../src/sim/materials.js';
import { TARGETS } from '../src/sim/targets.js';
import { solveImpulse } from '../src/sim/impulse.js';
import { sweepNodes } from '../src/sim/realtime.js';

// Two unit masses and a unit spring have inverse [[2,1],[1,2]] / 3.
const pair={mass:[1,1],a:[0],b:[1],stiff:[1],load:[1,0],broken:[0],clamp:[0,0]};
for(const name of ['u','p','r','inv','ap']) pair[name]=new Float64Array(2);
approx(solveImpulse(pair),2/3,1e-12,'free pair contact compliance');
approx(pair.u[1],1/3,1e-12,'the unloaded neighbour moves');
pair.clamp[1]=1;
approx(solveImpulse(pair),.5,1e-12,'eliminating a constrained neighbour');
pair.broken[0]=1;
approx(solveImpulse(pair),1,1e-12,'a broken bond carries no force');
pair.clamp[0]=1;
check(solveImpulse(pair)===0 && pair.u.every(v=>v===0),'a fully fixed load has zero compliance');

const w0={x:[0,0,0,0,0,.3]}, staticBody={nodes:[0,1],minZ:0,maxZ:.3};
const sweep=(x,d)=>sweepNodes(w0,staticBody,[x,0,1],[0,0,d],.1);
const hit=sweep(0,-2);
approx(hit.t,.3,1e-12,'sweeping through both surfaces returns the earlier impact');
check(hit.nz===-1 && sweep(.101,-2)===null && sweep(0,1)===null,
  'the sweep distinguishes approach, near misses and separation');

const cache={};
const make=(shape,key,drop=null,h=.01)=>new LaneSim({
  material:getMaterial(key),wall:{shape,h},realtime:true,drop,
},cache);
function valid(s,label) {
  const w=s.world,fr=s.fragments;
  const f=s.frame(),bodies=fr.rigids.filter(Boolean);
  check(f.pos.every(Number.isFinite) && f.balls.every(Number.isFinite) &&
    f.pos.every((v,i)=>i%3!==1 || v>=-1e-6),label+' has finite geometry above the floor');
  check(f.stats.impulse.hits>0 && f.stats.impulse.residual<.005 &&
    f.stats.activeTets===0 && w.nActiveNodes===0,label+' solves the impulse and hands off to rigid bodies');
  approx(bodies.reduce((m,b)=>m+b.mass,0),w.bodies[0].mass,1e-10,label+' conserves mass');
  check(bodies.every(b=>b.nodes.every(v=>fr.nodeRigid[v]===b.id)) &&
    bodies.reduce((n,b)=>n+b.nodes.length,0)===w.nNodes,label+' each node belongs to one piece');
  const surface=s._topology();
  check(surface.skin.every(i=>i<w.nNodes) && surface.flat.every(i=>i<w.nNodes) &&
    surface.flatKind.some(Boolean),label+' exposes valid cut faces');
  check(w.tetNbr.every((other,i)=>other<0 || fr.nodeRigid[w.tet[4*other]]===fr.nodeRigid[w.tet[4*(i>>2)]]),
    label+' has no bonds between disconnected pieces');
}
for(const shape of Object.keys(TARGETS)) {
  const s=make(shape,'glass'),t=TARGETS[shape];
  const before=s.frame(), ball=s.shoot({aim:t.aim});
  check(!!s.realtime.flight,shape+' can plan its undisturbed approach');
  const when=s.realtime.flight.at;
  s.advance(when-1e-6,Infinity);
  check(!s.world.stats.splits && !ball.hits,shape+' is intact before contact');
  s.advance(.18,Infinity);
  check(ball.hits>0 && s.world.stats.splits>0 && s.world.nTets===before.stats.tets,
    shape+' splits on its actual fine mesh');
  valid(s,'shot at '+shape);
  for(const mode of ['stress','solver','fragments','plastic']) {
    s.viewMode=mode;
    const f=s.frame();
    check(f.scalar.length===f.nNodes && f.scalar.every(Number.isFinite),shape+' '+mode+' field');
  }
  const d=make(shape,'glass',{height:1,tilt:18});
  const energy=d.fragments.rigidEnergy();
  d.advance(.1,Infinity);
  check(d.time===0 && !d.busy(),shape+' waits for release');
  d.drop();
  d.advance(d.release.flightTime,Infinity);
  check(d.world.stats.splits>0 && d.fragments.rigidEnergy()<=energy*1.001,
    shape+' drop releases pieces without creating energy');
  d.advance(.8,Infinity);
  valid(d,'drop of '+shape);
}

const steel=make('plate','steel'), v=steel.world.x.slice();
steel.shoot(); steel.advance(.15,Infinity);
check(steel.world.stats.splits===0 && steel.world.x.some((a,i)=>Math.abs(v[i]-a)>1e-5),
  'the same shot dents mild steel without punching through');
steel.viewMode='plastic';
check(steel.frame().scalar.some(x=>x>0),'yielded steel reports a plastic strain');
check(steel.world.x.every((a,i)=>!steel.world.clamped[(i/3)|0] || a===v[i]),'supports do not move');

const repeated=make('plate','glass');
repeated.shoot({aim:[-.115,.31]}); repeated.advance(.15,Infinity);
const first=repeated.world.stats.splits;
repeated.shoot({aim:[.115,.31]}); repeated.advance(.32,Infinity);
check(first>0 && repeated.world.stats.splits>first,'a second hit transfers load only across surviving bonds');
valid(repeated,'repeated shot');
const rapid=make('vase','glass');
rapid.shoot(); rapid.advance(.02,Infinity); rapid.shoot();
check(!rapid.realtime.flight,'overlapping shots cancel the isolated trajectory');
rapid.advance(.25,Infinity);
valid(rapid,'rapid shots');

const compare=make('plate','glass');
compare.shoot(); compare.advance(.1,Infinity);
const split=make('plate','glass');
split.shoot();
for(let t=.007;t<.1;t+=.007) split.advance(t,Infinity);
split.advance(.1,Infinity);
check(split.world.stats.splits===compare.world.stats.splits &&
  split.world.tet.every((i,j)=>i===compare.world.tet[j]),'the initial crack pattern is independent of display cadence');
summary('realtime_test');
