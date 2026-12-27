import { Vector3 } from '../vendor/three/three.module.js';
import { sweepCapsule } from '../src/game/sweep.js';
import { mulberry32 } from '../src/sim/rng.js';
import { check, summary } from './harness.js';

const v=(x,y,z)=>new Vector3(x,y,z);
const a=v(0,0,0),b=v(2,0,0),c=v(0,2,0);
const close=(x,y)=>Math.abs(x-y)<1e-6;

const cap=[v(.4,.5,1),v(.4,.5,2),v(.4,.5,-1),v(.4,.5,-3)];
const hit=sweepCapsule(...cap,.1,a,b,c);
check(hit && close(hit.time,.38) && hit.along===1 && hit.point.distanceTo(v(.4,.5,0))<1e-8 &&
  hit.normal.z===1,'the faster end overtakes the nearer end and strikes the face first');
const reverse=sweepCapsule(...cap,.1,a,c,b);
check(reverse && close(reverse.time,hit.time) && reverse.normal.equals(hit.normal),
  'contact direction is independent of surface winding');
check(!sweepCapsule(...cap,.1,a,b,c,.379) && sweepCapsule(...cap,.1,a,b,c,.38),
  'an earlier cutoff excludes later contacts and includes equality');

// Neither end intersects the triangle. The moving shaft crosses an edge
// between frames with the end centres remaining outside throughout.
const shaft=[v(-1,.5,10),v(3,.5,10),v(-1,.5,-10),v(3,.5,-10)];
const side=sweepCapsule(...shaft,.016,a,b,c);
check(side && close(side.time,(10-.016)/20) && side.along>0 && side.along<1 &&
  close(side.point.x,-1+4*side.along) && close(side.point.y,.5) && close(side.point.z,0),
  'a high-speed shaft cannot tunnel through a thin triangle');
const rim=[v(-1,-1,.06),v(3,-1,.06),v(-1,1,.06),v(3,1,.06)];
const edge=sweepCapsule(...rim,.1,a,b,c);
check(edge && close(edge.time,.46) && edge.normal.distanceTo(v(0,-.8,.6))<1e-5,
  'parallel stock glances off the rim with the local edge normal');
const arc=[v(-1.5,0,-.4),v(.5,0,.6),v(-.5,0,.6),v(1.5,0,-.4)];
const vertex=[a,v(0,.05,-.05),v(0,-.05,-.05)];
const graze=sweepCapsule(...arc,.1,...vertex);
check(graze && Math.abs(graze.time-.5)<.0005 && graze.point.equals(a) &&
  !sweepCapsule(...arc,.09999,...vertex),'a rotating shaft resolves tangency and a 10 micrometre near miss');
check(!sweepCapsule(v(-1,-1,0),v(1,-1,0),v(1,1,0),v(-1,1,0),.1,
  v(.8,0,0),v(.8,.1,0),v(.9,0,0)), 'the swept bounding box alone cannot trigger damage');

const p=v(.2,.2,1),q=v(.2,.2,-1);
const piercing=sweepCapsule(p,q,p,q,.01,a,b,c,0);
check(piercing?.time===0 && close(piercing.along,.5) && close(piercing.normal.length(),1) &&
  !sweepCapsule(p,p,p,p,.01,a,b,c),'stationary overlap and separation are distinguished at time zero');
const sphere=sweepCapsule(p,p,q,q,.1,a,b,c);
const collapsed=sweepCapsule(p,p,q,q,.1,v(.2,.2,0),v(.2,.2,0),v(.2,.2,0));
check(sphere && collapsed && close(sphere.time,.45) && close(collapsed.time,.45),
  'a zero-length capsule and a collapsed face still give finite first contact');

// Construct guaranteed crossings without relying on frame-rate sampling.
// Each random flight contains one known axis point inside the triangle.
const rand=mulberry32(838);
const random=()=>v(rand(),rand(),rand());
let valid=true;
for(let i=0;i<400;i++) {
  const p=random(),q=random(),r=random(),s=random();
  const x=random(),y=random(),z=random();
  const time=.1+.9*rand(),along=rand();
  const target=x.clone().lerp(y,rand()).lerp(z,rand());
  const axis=p.clone().lerp(r,time).lerp(q.clone().lerp(s,time),along);
  const shift=target.sub(axis).multiplyScalar(1/time);
  r.add(shift);
  s.add(shift);
  const h=sweepCapsule(p,q,r,s,.017,x,y,z,time);
  if(!h) { valid=false;break; }
  const center=p.clone().lerp(r,h.time).lerp(q.clone().lerp(s,h.time),h.along);
  valid &&= h.time>=0 && h.time<=time && h.along>=0 && h.along<=1 &&
    close(h.normal.length(),1) && (h.time===0 ? center.distanceTo(h.point)<=.017001 :
      center.sub(h.point).distanceTo(h.normal.multiplyScalar(.017))<1e-6);
}
check(valid,'randomly rotating and translating shafts make contact by their guaranteed crossing time');
summary('sweep_test');
