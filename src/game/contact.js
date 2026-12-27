import { Box3, Matrix4, Triangle, Vector3 } from '../../vendor/three/three.module.js';
import { CROWBAR } from './impulse.js';
import { RADII, WINDUP, FOLLOW } from './swing.js';
import { sweepCapsule } from './sweep.js';

// Rigid camera motion between frames, plus the rotating wrist. Bound the
// chord length in time and angle so a slow frame still traces the hook.
export function swingPath(swing,from,to,start,end) {
  const lo=Math.max(from,WINDUP),hi=Math.min(to,FOLLOW);
  if(hi<=lo) return [];
  const turn=start.quaternion.angleTo(end.quaternion)*(hi-lo)/(to-from);
  const count=Math.max(1,Math.ceil((hi-lo)/.01),Math.ceil(turn/.045));
  const poses=[];
  function sample(t) {
    const f=(t-from)/(to-from);
    poses.push(swing.sample(t,start.position.clone().lerp(end.position,f),
      start.quaternion.clone().slerp(end.quaternion,f)));
  }
  sample(lo);
  for(let i=1;i<=count;i++) {
    const t=lo+(hi-lo)*i/count;
    if(poses.at(-1).time<swing.extension && swing.extension<t) sample(swing.extension);
    sample(t);
  }
  return poses;
}

function spans(poses,bounds) {
  const list=[];
  for(let i=1;i<poses.length;i++) {
    const prev=poses[i-1],next=poses[i];
    for(let j=0;j<RADII.length;j++) {
      const a0=prev.points[j], b0=prev.points[j+1], a1=next.points[j], b1=next.points[j+1];
      const radius=RADII[j];
      const box=new Box3().setFromPoints([a0,b0,a1,b1]).expandByScalar(radius);
      bounds.union(box);
      list.push({a0,b0,a1,b1,radius,box,start:prev.time,dt:next.time-prev.time,segment:j});
    }
  }
  return list;
}

// A frame's swept bounds reject distant targets. Check only live draw
// indices against the individual cylinder bounds, including exposed rims.
// Blocking scenery competes with breakable parts for the same first hit.
export function firstContact(poses,targets,blockers=[]) {
  if(poses.length<2) return null;
  const bounds=new Box3(),sweeps=spans(poses,bounds);
  const local=new Box3(),triangle=new Box3(),inverse=new Matrix4();
  const a=new Vector3(),b=new Vector3(),c=new Vector3();
  let first=Infinity,result=null;
  function visit(object,target) {
    const g=object.geometry,positions=g.attributes.position;
    const matrix=object.matrixWorld;
    local.copy(bounds).applyMatrix4(inverse.copy(matrix).invert());
    if(!g.boundingBox) g.computeBoundingBox();
    if(!local.intersectsBox(g.boundingBox)) return;
    const idx=g.index?.array,begin=g.drawRange.start;
    const end=Math.min(idx?.length ?? positions.count,begin+g.drawRange.count);
    for(let i=begin;i+2<end;i+=3) {
      const ia=idx?idx[i]:i,ib=idx?idx[i+1]:i+1,ic=idx?idx[i+2]:i+2;
      a.fromBufferAttribute(positions,ia);
      b.fromBufferAttribute(positions,ib);
      c.fromBufferAttribute(positions,ic);
      triangle.makeEmpty().expandByPoint(a).expandByPoint(b).expandByPoint(c);
      if(!local.intersectsBox(triangle)) continue;
      a.applyMatrix4(matrix);b.applyMatrix4(matrix);c.applyMatrix4(matrix);
      triangle.makeEmpty().expandByPoint(a).expandByPoint(b).expandByPoint(c);
      for(const s of sweeps) {
        if(s.start>=first) break;
        if(!triangle.intersectsBox(s.box)) continue;
        const event=sweepCapsule(s.a0,s.b0,s.a1,s.b1,s.radius,a,b,c,(first-s.start)/s.dt);
        if(!event) continue;
        const {time,point,normal,along}=event;
        const at=s.start+time*s.dt;
        if(at>=first) continue;
        const face={a:ia,b:ib,c:ic,normal:Triangle.getNormal(a,b,c,new Vector3())};
        if(target?.shell && !target.shell.attached({face})) continue;
        const velocity=s.a1.clone().sub(s.a0).lerp(s.b1.clone().sub(s.b0),along)
          .divideScalar(s.dt).clampLength(0,CROWBAR.speed);
        const speed=-velocity.dot(normal);
        if(speed<=0) continue;
        const tool={a:s.a0.clone().lerp(s.a1,time),b:s.b0.clone().lerp(s.b1,time),
          normal,velocity,speed,radius:s.radius,segment:s.segment,along};
        first=at;
        result={time:at,target,hit:{object,face,faceIndex:i/3,point,tool}};
      }
    }
  }
  for(const t of targets) {
    if(!t.root.visible || (t.item && t.item.state!=='display' && !t.shell) ||
        !bounds.intersectsBox(t.bounds)) continue;
    for(const object of t.meshes) visit(object,t);
  }
  for(const object of blockers) visit(object,null);
  return result;
}
