import { ImpulseGraph } from './impulse.js';
import { limitDent } from './dent.js';
import { Recovery } from './recovery.js';

// Earliest point inside a sphere swept from p to p+d. Broad-phase slab
// rejection is especially useful on thin walls and shots through a hole.
export function sweepNodes(w,body,p,d,r) {
  const endZ=p[2]+d[2];
  if(Math.min(p[2],endZ)>body.maxZ+r || Math.max(p[2],endZ)<body.minZ-r) return null;
  const {nodes}=body, x=w.x, R=r*r;
  const [u,v,z]=d, len2=u*u+v*v+z*z;
  if(!len2) return null;
  let best=Infinity, closest=Infinity, node=-1;
  for(let i=0;i<nodes.length;i++) {
    const j=3*nodes[i], dx=x[j]-p[0];
    if(Math.abs(dx)>r+Math.abs(u)) continue;
    const dy=x[j+1]-p[1];
    if(Math.abs(dy)>r+Math.abs(v)) continue;
    const dz=x[j+2]-p[2], proj=dx*u+dy*v+dz*z;
    if(proj<=0) continue;
    const c=dx*dx+dy*dy+dz*dz-R;
    const discr=proj*proj-len2*c;
    if(discr<0) continue;
    const t=c<=0?0:c/(proj+Math.sqrt(discr));
    if(t>1 || t>best || (t===best && c>=closest)) continue;
    best=t; node=j; closest=c;
  }
  if(node<0) return null;
  const nx=x[node]-p[0]-best*u,ny=x[node+1]-p[1]-best*v,nz=x[node+2]-p[2]-best*z;
  const norm=Math.hypot(nx,ny,nz);
  if(norm<1e-10) return null;
  return {t:best,body,nx:nx/norm,ny:ny/norm,nz:nz/norm,overlap:Math.max(0,r-norm)};
}

// The graph is evaluated only at a new impact. Free pieces use the same
// inertia, rotation, friction, sleeping and floor solver as FEM debris.
export class Realtime {
  constructor(w,wall,drop) {
    this.w=w;
    this.fr=w.fragments;
    this.graph=new ImpulseGraph(w,wall,drop);
    const mat=this.graph.mat;
    if(mat.relaxation>0 && mat.relaxTime>0) this.recovery=new Recovery(w,mat);
    this.fr.rigidEnabled=false; // subsequent shard contacts remain rigid
    this.fr.wakeStaticSpeed=Infinity; // anchored impacts are handled by strike()
    this.stepLimit=w.dt=1/360;
    this.events=[];
    this.hits=0;
    this.owner=new Int32Array(w.maxNodes);
    this.next=new Int32Array(w.maxNodes);
    this.speed=new Float64Array(w.maxNodes);
    this.bend=new Float64Array(w.maxNodes);
    this.delta=new Float64Array(3);
    // A held target translates without rotating. Its footprint at first
    // contact is known exactly, so factor the load out of the impact frame.
    if(drop) this.landing=this.graph.response(w,this.fr.rigids[0],null,drop.height);
  }

  // For an undisturbed first shot the initial arc is known as well. Sweep
  // short chords of the parabola on launch. The sagitta is below 10 µm at
  // 360 Hz. Later shots cancel the prediction and go through live sweeps.
  launch(ball) {
    this.flight=null;
    const w=this.w, body=this.fr.rigids[0];
    if(w.balls.length!==1 || !body?.fixed || w.time!==0) return;
    const p=ball.pos.slice(), v=ball.vel.slice(), origin=p.slice();
    const dt=this.stepLimit, d=this.delta;
    for(let t=0;t<1;t+=dt) {
      d[0]=dt*v[0]; d[1]=dt*(v[1]-w.gravity*(t+.5*dt)); d[2]=dt*v[2];
      if(p[1]+d[1]<w.groundY+ball.radius || p[2]<body.minZ-ball.radius) return;
      const hit=sweepNodes(w,body,p,d,ball.radius);
      if(hit) {
        for(let j=0;j<3;j++) p[j]+=hit.t*d[j];
        const inv=this.graph.response(w,body,{pos:p,radius:ball.radius});
        if(inv>0) this.flight={...hit,at:t+hit.t*dt,point:p,origin,v,ball,inv};
        return;
      }
      for(let j=0;j<3;j++) p[j]+=d[j];
    }
  }

  fly(target) {
    const {w,flight}=this;
    const {ball,origin,v,at,point,body,nx,ny,nz,inv}=flight;
    const t=Math.min(at,target);
    for(let j=0;j<3;j++) ball.pos[j]=origin[j]+v[j]*t;
    ball.pos[1]-=.5*w.gravity*t*t;
    ball.vel[1]=v[1]-w.gravity*t;
    w.dtLast=t-w.time; w.time=t; w.stepCount++;
    if(t===at) {
      this.flight=null;
      ball.pos.set(point);
      const approach=nx*v[0]+ny*ball.vel[1]+nz*v[2];
      if(approach>.5) this.impact(body,ball,nx,ny,nz,approach,inv);
    }
  }

  land(b) {
    this.fr.syncPositions();
    this.impact(b,null,0,1,0,-b.vel[1],this.landing);
  }

  impact(body,ball,nx,ny,nz,approach,prepared) {
    const w=this.w,g=this.graph;
    const inv=prepared??g.response(w,body,ball);
    if(!(inv>0)) return false;
    // The contact point on the target changes velocity by (qᵀu) J.
    // Uniform translation is a null mode of K on a free target.
    const bounce=ball?ball.restitution:w.groundRestitution;
    const impulse=(1+bounce)*approach/(inv+(ball?.invMass??0));
    const broken=g.damage(impulse,nx,ny,nz);
    this.hits++;
    const added=this.separate(body,impulse,nx,ny,nz,broken);
    if(ball) {
      // If still supported the projectile cannot pass through the wall.
      const dv=added ? impulse*ball.invMass : (1+bounce)*approach;
      ball.vel[0]-=nx*dv; ball.vel[1]-=ny*dv; ball.vel[2]-=nz*dv;
      ball.hits++;
      ball.nextImpact=w.time+.012;
      if(added) this.events.push(...ball.pos,1,0);
    }
    return true;
  }

  // Remap each original node once per connected component. Reuse its old
  // index for the first component. Rebuild only this body's corner lists
  // and masses, so later shots can load the remaining plate or vessel.
  separate(body,J,nx,ny,nz,broken) {
    const {w,graph:g,fr,owner,next,speed,bend,recovery}=this;
    const previous=recovery?.take(body);
    const peak=recovery?.peak;
    const {nodes,tets}=body, {tet,tetNbr,x,mass,nodeHead}=w, n0=w.nNodes;
    for(let i=0;i<nodes.length;i++) {
      const n=nodes[i];
      owner[n]=next[n]=nodeHead[n]=-1;
      mass[n]=speed[n]=bend[n]=0;
      if(peak) peak[n]=0;
      w.v[3*n]=w.v[3*n+1]=w.v[3*n+2]=0;
    }
    for(let k=0;k<tets.length;k++) {
      const t=tets[k], p=g.patch[t], piece=g.root[p], m=w.tetMassQ[t];
      const du=J*g.u[p];
      // Preserve a limited amount of the yielded normal deflection. Average
      // over incident cells so that unbroken shell edges remain continuous.
      const dent=Math.max(-.035,Math.min(.035,4*g.h*du*g.dent[p]));
      w.sNorm2[t]=g.stress[p]*g.stress[p];
      w.ep[6*t]=.5*g.plastic[p]*g.mat.gamma2;
      for(let c=4*t;c<4*t+4;c++) {
        const other=tetNbr[c];
        if(broken && other>=0 && g.root[g.patch[other]]!==piece) {
          tetNbr[c]=-1; w.faceCrack[c]=1;
        }
        let n=tet[c];
        if(owner[n]===-1) owner[n]=piece;
        while(owner[n]!==piece) {
          if(next[n]<0) {
            const j=next[n]=w.nNodes++;
            next[j]=-1; owner[j]=piece;
            w.nodeOrigin[j]=w.nodeOrigin[n];
            w.clamped[j]=w.clamped[n];
            x[3*j]=x[3*n]; x[3*j+1]=x[3*n+1]; x[3*j+2]=x[3*n+2];
          }
          n=next[n];
        }
        tet[c]=n;
        w.cornerNext[c]=nodeHead[n]; nodeHead[n]=c;
        mass[n]+=m;
        speed[n]+=m*du;
        bend[n]+=m*dent;
        if(peak) peak[n]+=m*Math.min(.035,Math.max(-.035,4*g.h*du));
        w.v[3*n]+=m*g.kick[3*p]; w.v[3*n+1]+=m*g.kick[3*p+1]; w.v[3*n+2]+=m*g.kick[3*p+2];
      }
    }
    const added=w.nNodes-n0;
    if(added) {
      w.topologyVersion++;
      w.stats.splits+=added; w.stats.newNodes+=added;
    }
    // Project velocities onto each new rigid piece, preserving the linear
    // and angular momentum of the nodal field. The support takes the rest.
    w.activeNodes.set(nodes);
    w.nActiveNodes=nodes.length+added;
    for(let i=nodes.length;i<w.nActiveNodes;i++) w.activeNodes[i]=n0+i-nodes.length;
    for(let i=0;i<w.nActiveNodes;i++) {
      const n=w.activeNodes[i], j=3*n;
      const s=speed[n]/mass[n];
      w.v[j]=body.vel[0]+nx*s+w.v[j]/mass[n];
      w.v[j+1]=body.vel[1]+ny*s+w.v[j+1]/mass[n];
      w.v[j+2]=body.vel[2]+nz*s+w.v[j+2]/mass[n];
      bend[n]=w.clamped[n]?0:bend[n]/mass[n];
      if(peak) peak[n]=w.clamped[n]?0:peak[n]/mass[n];
      if(ny*bend[n]<w.groundY-x[j+1] && ny!==0) bend[n]=(w.groundY-x[j+1])/ny;
      w.invMass[n]=w.clamped[n]?0:1/mass[n];
    }
    if(recovery) recovery.apply(tets,bend,nx,ny,nz,previous);
    else if(g.mat.gamma2>0) {
      const scale=limitDent(w,tets,bend,nx,ny,nz);
      for(let i=0;i<w.nActiveNodes;i++) {
        const n=w.activeNodes[i], j=3*n, d=scale*bend[n];
        x[j]+=nx*d; x[j+1]=Math.max(w.groundY,x[j+1]+ny*d); x[j+2]+=nz*d;
      }
    }
    w.nActiveTets=tets.length;
    w.activeTets.set(tets);
    fr.rigids[body.id]=null;
    fr.freeSlots.push(body.id);
    if(body.fixed) fr.nStatic--; else fr.nRigid--;
    fr.epoch++;
    fr.rigidEnabled=true;
    fr.scan(true,w.time,true,owner);
    fr.rigidEnabled=false;
    recovery?.attach(tets,nx,ny,nz,previous);
    return added;
  }

  // Split the flight at the first contact, even when the nominal rigid
  // step would carry a fast projectile completely through the surface.
  strike(ball,dt) {
    const {w,fr,delta}=this, {pos,vel,radius}=ball;
    delta[0]=vel[0]*dt; delta[1]=(vel[1]-w.gravity*dt)*dt; delta[2]=vel[2]*dt;
    let hit=null;
    for(const b of fr.rigids) {
      if(!b?.fixed) continue;
      const contact=sweepNodes(w,b,pos,delta,radius);
      if(contact && (!hit || contact.t<hit.t)) hit=contact;
    }
    if(!hit) return;
    const {t,body,nx,ny,nz,overlap}=hit;
    const approach=nx*vel[0]+ny*vel[1]+nz*vel[2];
    if(approach<=0) return;
    const px=pos[0],py=pos[1],pz=pos[2];
    pos[0]+=delta[0]*t-nx*overlap;
    pos[1]+=delta[1]*t-ny*overlap;
    pos[2]+=delta[2]*t-nz*overlap;
    const solved=approach>.5 && w.time>=(ball.nextImpact??0) &&
      this.impact(body,ball,nx,ny,nz,approach);
    if(!solved) {
      const dv=(approach>.5?1+ball.restitution:1)*approach;
      vel[0]-=nx*dv; vel[1]-=ny*dv; vel[2]-=nz*dv;
      if(ny<-.5) ball.held=true;
    }
    // _integrateBalls advances a full dt below. Subtract the portion of
    // the new velocity preceding the hit so it acts only on the remainder.
    pos[0]=px+(delta[0]-dt*vel[0])*t-nx*overlap;
    pos[1]=py+(delta[1]-dt*(vel[1]-w.gravity*dt))*t-ny*overlap;
    pos[2]=pz+(delta[2]-dt*vel[2])*t-nz*overlap;
  }

  step(dt) {
    const {w,fr}=this;
    fr._dt=dt;
    this.recovery?.step(dt);
    for(const ball of w.balls) {
      if(!ball.live) continue;
      ball.held=false;
      this.strike(ball,dt);
    }
    w._integrateBalls(dt);
    // Gravity or a second contact can press a slow ball back into the
    // inside of a vessel. Resolve the supporting nodes together, then
    // apply sliding resistance only while there is an upward reaction.
    for(const ball of w.balls) {
      if(!ball.live || Math.hypot(...ball.vel)>.35) continue;
      const vy=ball.vel[1];
      for(let pass=0;pass<3;pass++) {
        for(const b of fr.rigids) if(b?.fixed) fr._ballVsStatic(b,ball,0);
      }
      // Several oblique contacts may jointly balance the projectile.
      if(ball.vel[1]-vy>.5*w.gravity*dt && Math.hypot(...ball.vel)<.01) ball.held=true;
      if(ball.held) {
        const speed=Math.hypot(...ball.vel);
        const k=Math.max(0,1-ball.friction*w.gravity*dt/(speed||1));
        for(let i=0;i<3;i++) ball.vel[i]*=k;
      }
    }
    for(const b of fr.rigids) {
      if(!b || b.fixed) continue;
      if(!b.asleep) fr._stepRigid(b,dt);
      for(const ball of w.balls) {
        if(!ball.live) continue;
        const x=b.com[0]-ball.pos[0],y=b.com[1]-ball.pos[1],z=b.com[2]-ball.pos[2],r=b.radius+ball.radius;
        if(x*x+y*y+z*z<=r*r) fr._ballVsRigid(b,ball);
      }
    }
    w.time+=dt; w.dtLast=dt; w.stepCount++;
  }
}
