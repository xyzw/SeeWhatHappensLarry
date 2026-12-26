import { limitDent, limitCombinedDent } from './dent.js';

// One recoverable displacement mode per piece. Evaluate it in the body
// frame so it follows a tumbling target and participates in floor contact.
// Permanent flow stays in the underlying mesh at the end of the transient.
export class Recovery {
  constructor(w,material) {
    this.w=w;
    this.time=material.relaxTime;
    this.share=material.relaxation;
    this.peak=new Float64Array(w.maxNodes);
    this.modes=new Map();
    this.R=new Float64Array(9);
  }

  get active() { return this.modes.size>0; }

  // Only anchored pieces receive new graph impacts. Their frame is the
  // world frame. Preserve the remaining transient across any new cuts.
  take(body) {
    const mode=this.modes.get(body);
    if(!mode) return;
    this.modes.delete(body);
    const prev=this.previous??=new Float64Array(this.w.X.length);
    for(let i=0;i<body.nodes.length;i++) {
      const j=3*this.w.nodeOrigin[body.nodes[i]];
      for(let k=0;k<3;k++) prev[j+k]=mode.offset[3*i+k]*mode.scale;
    }
    return prev;
  }

  apply(tets,bend,nx,ny,nz,prev) {
    const {w,peak}=this;
    // Smooth the patch response across the fine nodes. A displacement
    // jump between patches would create spikes on otherwise soft shells.
    for(let pass=0;pass<2;pass++) {
      for(let i=0;i<w.nActiveNodes;i++) {
        const n=w.activeNodes[i];
        let sum=0, plastic=0, count=0;
        for(let c=w.nodeHead[n];c>=0;c=w.cornerNext[c]) {
          const j=c&~3;
          const a=w.tet[j],b=w.tet[j+1],d=w.tet[j+2],e=w.tet[j+3];
          sum+=peak[a]+peak[b]+peak[d]+peak[e];
          plastic+=bend[a]+bend[b]+bend[d]+bend[e];
          count+=4;
        }
        w.f[3*n]=w.clamped[n]?0:sum/count;
        w.f[3*n+1]=w.clamped[n]?0:plastic/count;
      }
      for(let i=0;i<w.nActiveNodes;i++) {
        const n=w.activeNodes[i];
        peak[n]=w.f[3*n]; bend[n]=w.f[3*n+1];
        w.f[3*n]=w.f[3*n+1]=0;
      }
    }
    for(let i=0;i<w.nActiveNodes;i++) {
      const n=w.activeNodes[i];
      // The recoverable share of a fully yielded patch is smaller than
      // that of an elastomer. The rest of the dent is permanent.
      bend[n]*=1-.4*this.share;
      peak[n]=bend[n]+(peak[n]-bend[n])*Math.sqrt(this.share);
      if(ny!==0) {
        const floor=w.groundY-w.x[3*n+1];
        if(ny*peak[n]<floor) peak[n]=floor/ny;
        const atRest=floor+(prev?prev[3*w.nodeOrigin[n]+1]:0);
        if(ny*bend[n]<atRest) bend[n]=atRest/ny;
      }
    }
    // With a single contact normal the volume varies linearly between
    // peak and permanent shapes. Successive hits may have different normals.
    const scale=prev ? limitCombinedDent(w,tets,bend,peak,prev,nx,ny,nz)
      : Math.min(limitDent(w,tets,bend,nx,ny,nz),limitDent(w,tets,peak,nx,ny,nz));
    for(let i=0;i<w.nActiveNodes;i++) {
      const n=w.activeNodes[i], j=3*n, d=scale*peak[n];
      w.x[j]+=nx*d; w.x[j+1]=Math.max(w.groundY,w.x[j+1]+ny*d); w.x[j+2]+=nz*d;
      peak[n]=d-scale*bend[n];
    }
  }

  // Called after the contact velocities have been condensed to rigid pieces.
  attach(tets,nx,ny,nz,prev) {
    const {w,peak,R}=this, fr=w.fragments, groups=new Set();
    for(let i=0;i<tets.length;i++) groups.add(fr.nodeRigid[w.tet[4*tets[i]]]);
    for(const id of groups) {
      const b=fr.rigids[id], nodes=b.nodes, offset=new Float64Array(3*nodes.length);
      let mx=0, my=0, mz=0, max=0;
      for(let i=0;i<nodes.length;i++) {
        const n=nodes[i],j=3*w.nodeOrigin[n],d=peak[n],m=w.mass[n];
        mx+=m*(offset[3*i]=nx*d+(prev?prev[j]:0));
        my+=m*(offset[3*i+1]=ny*d+(prev?prev[j+1]:0));
        mz+=m*(offset[3*i+2]=nz*d+(prev?prev[j+2]:0));
      }
      fr._rotation(b,R);
      if(!b.fixed) {
        // Preserve the centre of mass as the shell recovers.
        mx/=b.mass; my/=b.mass; mz/=b.mass;
      } else {
        mx=my=mz=0;
      }
      for(let i=0;i<offset.length;i+=3) {
        const x=offset[i]-mx,y=offset[i+1]-my,z=offset[i+2]-mz;
        max=Math.max(max,x*x+y*y+z*z);
        offset[i]=x*R[0]+y*R[3]+z*R[6];
        offset[i+1]=x*R[1]+y*R[4]+z*R[7];
        offset[i+2]=x*R[2]+y*R[5]+z*R[8];
      }
      max=Math.sqrt(max);
      if(max===0) continue;
      // A conservative broad phase covers both endpoints of the motion.
      b.radius+=max;
      if(b.fixed) { b.minZ-=max; b.maxZ+=max; }
      this.modes.set(b,{offset,scale:1,max});
    }
  }

  move(b,mode,scale) {
    const {x}=this.w, {offset}=mode, r=b.r0;
    const shift=scale-mode.scale;
    for(let i=0;i<b.nodes.length;i++) {
      const j=3*i,dx=offset[j]*shift,dy=offset[j+1]*shift,dz=offset[j+2]*shift;
      r[j]+=dx; r[j+1]+=dy; r[j+2]+=dz;
      if(b.fixed) {
        const v=3*b.nodes[i];
        x[v]+=dx; x[v+1]+=dy; x[v+2]+=dz;
      }
    }
    if(!b.fixed) {
      b.synced=false;
      b.asleep=false;
      b.rest=0;
    }
    mode.scale=scale;
    if(!scale) {
      this.modes.delete(b);
      this.w.fragments.refreshShape(b);
    }
  }

  step(dt) {
    if(!this.active) return;
    const decay=Math.exp(-dt/this.time);
    for(const [body,mode] of this.modes) {
      const scale=mode.scale*decay;
      this.move(body,mode,scale*mode.max<1e-5?0:scale);
    }
  }
}
