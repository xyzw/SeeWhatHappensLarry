import { check, approx, summary } from './harness.js';
import { LaneSim } from '../src/sim/lane.js';
import { getMaterial, MATERIALS } from '../src/sim/materials.js';
import { materials, families } from '../src/ui/materials.js';
import { limitCombinedDent } from '../src/sim/dent.js';
import { TP, TP_VOL } from '../src/sim/world.js';

const library=Object.keys(MATERIALS), groups=Object.values(families).flat();
check(library.every(key=>materials[key] && groups.includes(key)) &&
  [...groups,...Object.keys(materials)].every(key=>MATERIALS[key]),
  'every preset is available through the material picker and filters');

const cache={};
function plate(key,custom={}) {
  return new LaneSim({material:{...getMaterial(key),...custom},wall:{h:.01},realtime:true},cache);
}
function depth(w,side=0) {
  let max=0;
  for(let n=0;n<w.nNodes;n++) {
    const i=3*w.nodeOrigin[n];
    if(side && side*w.X[i]<.08) continue;
    max=Math.max(max,Math.abs(w.x[3*n+2]-w.X[i+2]));
  }
  return max;
}

const response={};
for(const key of ['rubber','silicone','gel','nylon','hdpe','tpu','putty']) {
  const s=plate(key), w=s.world, g=s.realtime.graph, m=s.cfg.material;
  const ball=s.shoot(), contact=s.realtime.flight.at;
  s.advance(contact,Infinity);
  const peak=depth(w), rebound=ball.vel[2];
  check(!w.maxwell && g.mu<w.bodies[0].mu && g.mu>(1-m.relaxation)*w.bodies[0].mu,
    key+' uses a pulse-averaged modulus without per-element histories');
  check(peak>.005 && w.stats.splits===0 && s.realtime.recovery.active,
    key+' deforms without splitting under the default shot');
  check(w.clamped.every((c,n)=>!c || w.x[3*n+2]===w.X[3*n+2]),
    key+' leaves the support fixed');
  ball.live=false;
  check(s.busy(),key+' animates the dent even after the ball is gone');
  const initial=w.x.slice();
  s.advance(contact+m.relaxTime,Infinity);
  const after=w.x.slice();
  s.advance(contact+2,Infinity);
  const permanent=depth(w);
  let err=0;
  for(let i=0;i<w.nNodes*3;i++)
    err=Math.max(err,Math.abs(after[i]-w.x[i]-(initial[i]-w.x[i])/Math.E));
  check(err<1e-10 && !s.busy(),key+' recovers exponentially to its resting shape and stops');
  check(m.gamma2>0 ? permanent>.005 && permanent<peak && g.plastic.some(v=>v>0) :
    permanent<1e-10 && g.plastic.every(v=>!v),key+' distinguishes permanent and temporary strain');
  response[key]={peak,rebound,permanent};
}
check(response.rubber.rebound>response.silicone.rebound && response.silicone.rebound>response.gel.rebound,
  'rubber rebounds more strongly than silicone and gel');
check(response.putty.permanent>.01 && response.putty.permanent>response.tpu.permanent,
  'putty retains a deeper dent than TPU');

const off=plate('gel',{relaxation:0});
off.shoot();
off.advance(.2,Infinity);
check(!off.realtime.recovery && depth(off.world)===0,'zero viscous share disables the temporary dent');

const two=plate('gel',{relaxTime:.4});
two.shoot({aim:[-.14,.36]});
two.advance(.13,Infinity);
const left=depth(two.world,-1);
two.shoot({aim:[.14,.36]});
two.advance(.24,Infinity);
check(two.realtime.hits===2 && depth(two.world,1)>.005 && depth(two.world,-1)>.6*left,
  'a second impact leaves the first dent recovering');
two.advance(4,Infinity);
check(!two.realtime.recovery.active && depth(two.world)<1e-10,
  'overlapping dents recover to the original plate');

{
  // The two endpoints are pure shears with determinant 1, but the
  // interpolation has determinant 1 - 9*s*(1-s) without a volume limit.
  const w={tet:[0,1,2,3],nodeOrigin:[0,1,2,3],tp:new Float64Array(TP),
    x:[0,0,0, 1,0,0, 3,1,0, 0,0,1]};
  w.tp[TP_VOL]=1/6;
  const prev=[0,0,0, 0,0,0, 3,0,0, 0,0,0];
  const scale=limitCombinedDent(w,[0],[0,3,0,0],[0,0,0,0],prev,0,1,0);
  approx(scale,.3,1e-12,'the cubic bound protects against inversion between valid endpoints');
}

const drop=new LaneSim({material:getMaterial('silicone'),wall:{shape:'vase',h:.015},
  drop:{height:.8,tilt:21},realtime:true});
drop.drop();
drop.advance(drop.release.flightTime,Infinity);
const recovering=drop.realtime.recovery;
check(recovering.active,'a tilted silicone vase deforms on landing');
for(const [body,mode] of recovering.modes) {
  const mean=[0,0,0];
  for(let k=0;k<body.nodes.length;k++)
    for(let i=0;i<3;i++) mean[i]+=drop.world.mass[body.nodes[k]]*mode.offset[3*k+i];
  check(Math.hypot(...mean)<1e-10,'recovery has zero net displacement of the free body’s centre of mass');
}
drop.advance(1.5,Infinity);
const {pos}=drop.frame();
check(!recovering.active && pos.every((v,i)=>Number.isFinite(v) && (i%3!==1 || v>=-1e-6)),
  'the moving vase completes recovery and stays above the floor');
summary('recovery_test');
