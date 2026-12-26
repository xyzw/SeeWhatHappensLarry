import { ROOM } from './layout.js';
import { getMaterial } from './materials.js';
import { LaneSim } from './lane.js';
import { World } from './world.js';
import { sweepNodes } from './realtime.js';
import { surfacePoint } from './targets.js';

const gravity=9.81;
export const BALL_RADIUS=.047, BALL_MASS=1.25, MAX_THROWS=16;

// The camera, architecture and balls share a world coordinate system. Each
// solver can keep its own mesh, support constraints and topology history.
function local(s,x,y,z) {
  const c=Math.cos(s.yaw), sn=Math.sin(s.yaw);
  return [c*x-sn*z,y,sn*x+c*z];
}
function point(s,p) { return local(s,p[0]-s.x,p[1]-s.y,p[2]-s.z); }
function world(s,x,y,z) {
  const c=Math.cos(s.yaw), sn=Math.sin(s.yaw);
  return [c*x+sn*z,y,-sn*x+c*z];
}

// Sweep the ball centre against room planes and the expanded slabs of the
// plinths. The same tests with radius zero give the occlusion depth for aiming.
// Normals point into the obstacle to match the impulse solver.
export function roomContact(p,d,r=0) {
  const w=ROOM.width/2-r, h=ROOM.height-r, z=ROOM.depth/2-r;
  const lo=[-w,r,-z], hi=[w,h,z];
  let t=Infinity, axis=-1;
  for(let i=0;i<3;i++) {
    if(!d[i]) continue;
    const entry=((d[i]>0?hi[i]:lo[i])-p[i])/d[i];
    if(entry<=1 && entry<t) { t=Math.max(0,entry); axis=i; }
  }
  for(const s of ROOM.stands) {
    const a=s.half+r;
    if(Math.min(p[1],p[1]+d[1])>s.y+r ||
       Math.abs(p[0]-s.x)>a+Math.abs(d[0]) || Math.abs(p[2]-s.z)>a+Math.abs(d[2])) continue;
    lo[0]=s.x-a; lo[1]=-r; lo[2]=s.z-a;
    hi[0]=s.x+a; hi[1]=s.y+r; hi[2]=s.z+a;
    let enter=-Infinity, leave=1, side=-1;
    for(let i=0;i<3;i++) {
      if(!d[i]) {
        if(p[i]<lo[i] || p[i]>hi[i]) { leave=-Infinity; break; }
        continue;
      }
      const ta=(lo[i]-p[i])/d[i], tb=(hi[i]-p[i])/d[i];
      if(Math.min(ta,tb)>enter) { enter=Math.min(ta,tb); side=i; }
      leave=Math.min(leave,Math.max(ta,tb));
    }
    if(enter>=-1e-9 && enter<=leave && enter<t) { t=Math.max(0,enter); axis=side; }
  }
  if(axis<0) return null;
  const n=[0,0,0];
  n[axis]=Math.sign(d[axis]);
  return {t,n,axis};
}

// Pick actual surface triangles, including newly exposed rims and holes.
// The picked point is used only to choose the launch angle. The moving ball
// can still miss, hit another object first, or carry through the opening.
export function roomAim(p,dir,targets) {
  const wall=roomContact(p,dir.map(x=>16*x));
  let distance=16*(wall?.t??1), index=-1;
  for(let i=0;i<targets.length;i++) {
    const s=ROOM.stands[i], target=targets[i];
    if(!target?.topo) continue;
    const [x,y,z]=point(s,p), [dx,dy,dz]=local(s,...dir);
    // Only identify exhibits near their mounts, not loose debris across
    // the room. This also keeps picking cheap while walking.
    const a=Math.max(0,Math.min(distance,-(x*dx+(y-.27)*dy+z*dz)));
    if((x+a*dx)**2+(y-.27+a*dy)**2+(z+a*dz)**2>.6**2) continue;
    const hit=surfacePoint(target.pos,target.topo,{x,y,z},{x:dx,y:dy,z:dz});
    if(!hit) continue;
    const t=(hit.x-x)*dx+(hit.y-y)*dy+(hit.z-z)*dz;
    if(t<distance) { distance=t; index=i; }
  }
  return {index,distance,point:dir.map((v,k)=>p[k]+v*distance)};
}

// Solve |(target-p)/t + g*t*up/2| = speed for the low arc. Use the
// rationalized root for short throws. Beyond reach, throw at maximum range.
export function launchVelocity(p,target,speed) {
  const dx=target[0]-p[0],dy=target[1]-p[1],dz=target[2]-p[2];
  const length2=dx*dx+dy*dy+dz*dz;
  const a=speed*speed-gravity*dy;
  const radicand=a*a-gravity*gravity*length2;
  const t=radicand<0 ? Math.sqrt(2*Math.sqrt(length2)/gravity) :
    Math.sqrt(2*length2/Math.max(a+Math.sqrt(radicand),1e-8));
  const v=[dx,dy+.5*gravity*t*t,dz];
  const scale=speed/(Math.hypot(...v)||1);
  return v.map(u=>scale*u);
}

export class RoomSim {
  constructor() {
    this.time=0;
    this.shots=0;
    this.world=new World();
    this.balls=this.world.balls;
    this.targets=ROOM.stands.map((stand,i)=>{
      const material=getMaterial(stand.key);
      const lane=new LaneSim({
        material, realtime:true, world:{groundY:-stand.y},
        wall:{shape:stand.shape,h:.015,thickness:.012,seed:7+i},
      });
      lane.fragments.pedestalHalf=stand.half;
      lane.fragments.pedestalYaw=stand.yaw;
      lane.fragments.roomBounds={x:stand.x,y:stand.y,z:stand.z,
        width:ROOM.width,depth:ROOM.depth,height:ROOM.height};
      return {stand,lane,dirty:true,active:false};
    });
  }

  shoot({origin,aim,speed=14}) {
    if(this.balls.length>=MAX_THROWS) this.balls.shift();
    const ball=this.world.addBall({pos:origin,vel:launchVelocity(origin,aim,speed),
      radius:BALL_RADIUS,mass:BALL_MASS,restitution:.36});
    ball.id=++this.shots;
    ball.cooldown=0;
    ball.rest=0;
    ball.asleep=false;
    return ball;
  }

  sweep(p,d,r) {
    let hit=roomContact(p,d,r);
    for(const target of this.targets) {
      const {stand:s,lane}=target;
      // Reject most stands without looking at individual nodes.
      if(Math.abs(p[0]-s.x)>.55+r+Math.abs(d[0]) || Math.abs(p[2]-s.z)>.55+r+Math.abs(d[2]) ||
         Math.abs(p[1]-s.y-.3)>.55+r+Math.abs(d[1])) continue;
      const start=point(s,p), delta=local(s,...d);
      for(const body of lane.fragments.rigids) {
        if(!body?.fixed) continue;
        const h=sweepNodes(lane.world,body,start,delta,r);
        if(h && (!hit || h.t<hit.t))
          hit={...h,n:world(s,h.nx,h.ny,h.nz),target};
      }
    }
    return hit;
  }

  impact(ball,hit,vn) {
    const {stand:s,lane}=hit.target;
    const localBall={pos:point(s,ball.pos),vel:local(s,...ball.vel),radius:ball.radius,
      invMass:ball.invMass,hits:0,restitution:lane.cfg.material.rebound??.1};
    const solved=lane.realtime.impact(hit.body,localBall,hit.nx,hit.ny,hit.nz,vn);
    if(solved) {
      ball.vel.set(world(s,...localBall.vel));
      ball.hits++;
      ball.cooldown=this.time+.025;
      hit.target.dirty=hit.target.active=true;
      // A lodged ball may have lost its support.
      for(const other of this.balls) if(other.asleep && other.pos[1]>=s.y &&
        Math.abs(other.pos[0]-s.x)<.55 && Math.abs(other.pos[2]-s.z)<.55) {
        other.asleep=false;
        other.rest=0;
      }
    }
    return solved;
  }

  moveBall(ball,dt) {
    const p=ball.pos,v=ball.vel,r=ball.radius;
    // Follow a ballistic arc in short chords, splitting the step at contact.
    // Cap contact iterations when a ball wedges against multiple surfaces.
    let left=dt;
    for(let pass=0;pass<4 && left>1e-8;pass++) {
      const d=[v[0]*left,(v[1]-.5*gravity*left)*left,v[2]*left];
      const hit=this.sweep(p,d,r);
      const t=hit?.t??1;
      for(let k=0;k<3;k++) p[k]+=d[k]*t;
      v[1]-=gravity*left*t;
      if(!hit) break;
      left*=1-t;
      const n=hit.n, vn=v[0]*n[0]+v[1]*n[1]+v[2]*n[2];
      for(let k=0;k<3;k++) p[k]-=n[k]*((hit.overlap||0)+1e-6);
      if(vn<=0) continue;
      if(hit.target && vn>.8 && this.time>=ball.cooldown && this.impact(ball,hit,vn)) continue;
      const bounce=hit.target ? hit.target.lane.cfg.material.rebound??.1 : .38;
      const e=vn>.45 ? bounce : 0;
      for(let k=0;k<3;k++) v[k]-=(1+e)*vn*n[k];
      if(n[1]===-1) {
        const slow=Math.max(0,1-(.14*vn+.7*dt)/(Math.hypot(v[0],v[2])||1));
        v[0]*=slow; v[2]*=slow;
      } else if(hit.target && vn<.45) {
        // Sliding resistance where a ball is cradled inside a broken vessel.
        const k=Math.max(0,1-.25*vn/(Math.hypot(...v)||1));
        for(let j=0;j<3;j++) v[j]*=k;
      }
    }
    ball.rest=Math.hypot(...v)<.075 ? ball.rest+dt : 0;
    if(ball.rest>.12) {
      v.fill(0);
      ball.asleep=true;
    }
  }

  // Contact corrections between balls and target nodes can push a centre
  // past a slab, where an entering sweep no longer sees the surface.
  project(ball) {
    const {pos:p,vel:v,radius:r}=ball;
    let corrected=false;
    const clamp=(i,sign,dist)=>{
      if(dist>=-1e-10) return;
      corrected=true;
      p[i]-=sign*dist;
      if(v[i]*sign<0) v[i]=0;
    };
    clamp(0,1,p[0]+ROOM.width/2-r); clamp(0,-1,ROOM.width/2-r-p[0]);
    clamp(1,1,p[1]-r); clamp(1,-1,ROOM.height-r-p[1]);
    clamp(2,1,p[2]+ROOM.depth/2-r); clamp(2,-1,ROOM.depth/2-r-p[2]);
    for(const s of ROOM.stands) {
      const x=p[0]-s.x,z=p[2]-s.z;
      const dx=Math.abs(x)-s.half-r,dy=p[1]-s.y-r,dz=Math.abs(z)-s.half-r;
      if(Math.max(dx,dy,dz)>=0) continue;
      if(dy>=dx && dy>=dz) clamp(1,1,dy);
      else if(dx>=dz) clamp(0,Math.sign(x),dx);
      else clamp(2,Math.sign(z),dz);
    }
    return corrected;
  }

  // Reuse the studio's discrete sphere vs. rigid-piece contacts. Only
  // moving balls can disturb a pile. Leave low-speed settling to the
  // support and floor solvers to avoid repeatedly waking small shards.
  debris(ball,dt) {
    if(ball.asleep || Math.hypot(...ball.vel)<.75) return;
    for(const target of this.targets) {
      const {stand:s,lane}=target, fr=lane.fragments;
      if(!fr.nRigid) continue;
      const p=point(s,ball.pos);
      let proxy;
      for(const b of fr.rigids) {
        if(!b || b.fixed) continue;
        const x=b.com[0]-p[0], y=b.com[1]-p[1], z=b.com[2]-p[2];
        if(x*x+y*y+z*z>(b.radius+ball.radius)**2) continue;
        proxy??={pos:p,vel:local(s,...ball.vel),mass:ball.mass,invMass:ball.invMass,
          radius:ball.radius,restitution:lane.cfg.material.rebound??.1};
        fr._dt=dt;
        fr._ballVsRigid(b,proxy);
        if(!b.asleep) target.active=target.dirty=true;
      }
      if(proxy) {
        const q=world(s,...p);
        ball.pos[0]=s.x+q[0]; ball.pos[1]=s.y+q[1]; ball.pos[2]=s.z+q[2];
        ball.vel.set(world(s,...proxy.vel));
      }
    }
  }

  step(dt) {
    for(const ball of this.balls) if(!ball.asleep) {
      this.moveBall(ball,dt);
      this.debris(ball,dt);
    }
    // Iterate only when a contact has actually pushed a ball into a
    // stationary surface. A common case is two balls against a stand.
    for(let pass=0;pass<6;pass++) {
      if(this.balls.length>1) this.world._ballContacts();
      let corrected=false;
      for(const b of this.balls) {
        if(this.project(b)) corrected=true;
        if(b.asleep && (b.vel[0] || b.vel[1] || b.vel[2])) {
          b.asleep=false;
          b.rest=0;
        }
      }
      if(!corrected || this.balls.length<2) break;
    }
    for(const target of this.targets) {
      if(!target.active) continue;
      target.lane.realtime.step(dt);
      target.dirty=true;
    }
    this.time+=dt;
  }

  advance(target,budget=Infinity) {
    const clock=()=>globalThis.performance?.now()??Date.now();
    const start=clock();
    while(this.time<target) {
      this.step(Math.min(1/360,target-this.time));
      if(clock()-start>=budget) break;
    }
  }

  frame() {
    const targets=this.targets.map(t=>{
      if(!t.dirty) return null;
      t.dirty=false;
      const frame=t.lane.frame();
      t.active=frame.busy;
      return frame;
    });
    const balls=this.balls.map(b=>({id:b.id,pos:Array.from(b.pos),radius:b.radius}));
    const busy=this.targets.some(t=>t.active) || this.balls.some(b=>!b.asleep);
    return {time:this.time,targets,balls,shots:this.shots,busy};
  }
}
