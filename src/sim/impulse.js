// Reduced elastic response to an impact. Each graph vertex owns a connected
// patch of prisms. Retain the fine mesh for mass, bond area, contact and the
// cut itself. Only one displacement component (the load direction) is solved.
import { hash01 } from './rng.js';

function area(x,a,b,c) {
  const ux=x[b]-x[a], uy=x[b+1]-x[a+1], uz=x[b+2]-x[a+2];
  const vx=x[c]-x[a], vy=x[c+1]-x[a+1], vz=x[c+2]-x[a+2];
  return .5*Math.hypot(uy*vz-uz*vy,uz*vx-ux*vz,ux*vy-uy*vx);
}

function patches(w,wall) {
  const n=w.nCells, ids=new Int32Array(n).fill(-1), queue=new Int32Array(n);
  const spacing=Math.max(.022, Math.min(.037,wall.h*1.55));
  const targetMass=spacing**2*wall.thickness*w.bodies[0].material.density;
  let count=0;
  for(let i=0;i<n;i++) {
    let mass=0;
    for(let t=w.cellStart[i];t<w.cellStart[i]+w.cellSize[i];t++) mass+=4*w.tetMassQ[t];
    // Area-weighted seeding keeps the density roughly uniform even on the
    // graded plate. Grow along shared faces, never across a hollow interior.
    if(hash01(i,wall.seed+1027)<mass/targetMass) {
      ids[i]=count;
      queue[count++]=i;
    }
  }
  if(!count) {ids[0]=0;queue[count++]=0;}
  let end=count;
  for(let j=0;j<end;j++) {
    const i=queue[j];
    for(let f=4*w.cellStart[i];f<4*(w.cellStart[i]+w.cellSize[i]);f++) {
      const t=w.tetNbr[f];
      if(t<0) continue;
      const k=w.tetCell[t];
      if(ids[k]<0) { ids[k]=ids[i]; queue[end++]=k; }
    }
  }
  if(end!==n) throw new Error('The impact solver needs a connected target.');
  return {count,ids};
}

// (M + h² K) u = q. The edge arrays store one entry per undirected
// spring. Fixed rows are eliminated by zeroing the search directions there.
// Return the compliance qᵀu, in inverse kg, for the contact impulse.
export function solveImpulse(g) {
  const {mass,clamp,a,b,stiff,broken,load,u,inv,r,p,ap}=g;
  const n=mass.length;
  u.fill(0);
  inv.set(mass);
  for(let j=0;j<a.length;j++) {
    if(broken[j]) continue;
    inv[a[j]]+=stiff[j]; inv[b[j]]+=stiff[j];
  }
  let rho=0;
  for(let i=0;i<n;i++) {
    inv[i]=clamp[i]?0:1/inv[i];
    r[i]=load[i];
    p[i]=r[i]*inv[i];
    rho+=p[i]*r[i];
  }
  const start=rho;
  let k=0;
  // Jacobi-preconditioned CG. A cap bounds work even on skinny patches.
  for(; k<96 && rho>start*1e-6;k++) {
    for(let i=0;i<n;i++) ap[i]=mass[i]*p[i];
    for(let j=0;j<a.length;j++) {
      if(broken[j]) continue;
      const s=a[j], t=b[j], d=stiff[j]*(p[s]-p[t]);
      ap[s]+=d; ap[t]-=d;
    }
    let denom=0;
    for(let i=0;i<n;i++) denom+=p[i]*ap[i];
    if(!(denom>0)) break;
    const alpha=rho/denom;
    let next=0;
    for(let i=0;i<n;i++) {
      u[i]+=alpha*p[i]; r[i]-=alpha*ap[i];
      next+=r[i]*r[i]*inv[i];
    }
    const beta=next/rho;
    for(let i=0;i<n;i++) p[i]=inv[i]*r[i]+beta*p[i];
    rho=next;
  }
  g.iterations=k;
  g.residual=start>0?Math.sqrt(rho/start):0;
  let compliance=0;
  for(let i=0;i<n;i++) compliance+=u[i]*load[i];
  return compliance;
}

export class ImpulseGraph {
  constructor(w,wall,drop) {
    const {count:n,ids}=patches(w,wall);
    const {material,mu}=w.bodies[0];
    this.mat=material;
    this.thickness=wall.thickness;
    // Elastic response interval, separate from the rigid flight clock.
    this.h=drop ? .00114 : .00048;
    // Average the standard linear solid's shear relaxation modulus over
    // the impact interval. Bulk compression is not a mode of this graph.
    const f=material.relaxation??0, tau=material.relaxTime;
    const retained=f>0 && tau>0 ? 1-f+f*(-Math.expm1(-this.h/tau))*tau/this.h : 1;
    this.mu=mu*retained;
    const mass=this.mass=new Float64Array(n), clamp=this.clamp=new Uint8Array(n);
    const patch=this.patch=new Int32Array(w.nTets);
    const xyz=this.xyz=new Float64Array(3*n);
    this.kick=new Float64Array(3*n);
    for(let t=0;t<w.nTets;t++) {
      const i=patch[t]=ids[w.tetCell[t]], m=w.tetMassQ[t];
      mass[i]+=4*m;
      for(let f=4*t;f<4*t+4;f++) {
        const v=w.tet[f], j=3*v;
        if(w.clamped[v]) clamp[i]=1;
        xyz[3*i]+=m*w.x[j]; xyz[3*i+1]+=m*w.x[j+1]; xyz[3*i+2]+=m*w.x[j+2];
      }
    }
    for(let i=0;i<3*n;i++) xyz[i]/=mass[(i/3)|0];
    const a=[],b=[],areas=[],edges=new Map();
    for(let f=0;f<w.tetNbr.length;f++) {
      const t=f>>2,k=w.tetNbr[f];
      if(k<=t || patch[t]===patch[k]) continue;
      const i=Math.min(patch[t],patch[k]), j=Math.max(patch[t],patch[k]);
      const key=i*n+j;
      let id=edges.get(key);
      if(id===undefined) {
        edges.set(key,id=a.length);
        a.push(i); b.push(j); areas.push(0);
      }
      const off=t*4;
      areas[id]+=area(w.x,3*w.tet[off+((f+1)&3)],3*w.tet[off+((f+2)&3)],3*w.tet[off+((f+3)&3)]);
    }
    this.a=Int32Array.from(a); this.b=Int32Array.from(b);
    this.stiff=new Float64Array(a.length);
    this.lengths=new Float64Array(a.length);
    this.strength=new Float64Array(a.length);
    this.broken=new Uint8Array(a.length);
    this.flow=new Float64Array(a.length);
    for(let k=0;k<a.length;k++) {
      const i=3*a[k], j=3*b[k];
      const l=this.lengths[k]=Math.max(.25*wall.h,Math.hypot(xyz[i]-xyz[j],xyz[i+1]-xyz[j+1],xyz[i+2]-xyz[j+2]));
      this.stiff[k]=this.h*this.h*this.mu*areas[k]/l;
      this.strength[k]=material.toughness*(1+(material.toughnessVar??0)*(2*hash01(k,wall.seed+55)-1));
    }
    for(const name of ['load','u','inv','r','p','ap','stress','plastic','dent']) this[name]=new Float64Array(n);
    this.root=new Int32Array(n);
    this.iterations=0;
    this.residual=0;
  }

  // Integrate a contact footprint over the original fine surface nodes.
  // With no ball the entire bottom strip is in contact with the floor.
  response(w,body,ball,clearance=0) {
    const {load,patch}=this;
    const radius=ball?.radius??0;
    const reach=ball?1.9*radius:.023;
    const x=w.x,center=ball?.pos;
    load.fill(0);
    let sum=0;
    for(let i=0;i<body.nodes.length;i++) {
      const v=body.nodes[i], j=3*v;
      let q;
      if(ball) {
        const dx=x[j]-center[0],dy=x[j+1]-center[1],dz=x[j+2]-center[2];
        q=1-(dx*dx+dy*dy+dz*dz)/(reach*reach);
      } else q=1-(x[j+1]-clearance-w.groundY)/reach;
      if(q<=0) continue;
      const weight=q*q;
      for(let c=w.nodeHead[v];c>=0;c=w.cornerNext[c]) {
        const t=c>>2,m=weight*w.tetMassQ[t];
        load[patch[t]]+=m;
        sum+=m;
      }
    }
    if(!(sum>0)) return 0;
    for(let i=0;i<load.length;i++) load[i]/=sum;
    return solveImpulse(this);
  }

  // Return whether the hit opened bonds. A bond first yields, then uses
  // its plastic allowance. Each pulse can add permanent strain and damage.
  damage(impulse,nx,ny,nz) {
    const {a,b,lengths,mat,mu,h,load,mass,broken,flow,u,root,stress,plastic,dent}=this;
    const yieldAt=mat.gamma1||0, limit=mat.gamma2||0;
    stress.fill(0); dent.fill(0);
    this.kick.fill(0);
    let released=0;
    let changed=false;
    for(let i=0;i<root.length;i++) root[i]=i;
    for(let k=0;k<a.length;k++) {
      if(broken[k]) continue;
      const i=a[k], j=b[k];
      const shear=h*impulse*Math.abs(u[i]-u[j])/lengths[k];
      // At a flat landing the in-plane gradient can vanish. Include a
      // lateral stress estimate from contact pressure on the loaded area.
      const pressure=mat.poisson*impulse*mat.density*this.thickness/h*Math.max(load[i]/mass[i],load[j]/mass[j]);
      const strain=shear+pressure/mu;
      const yielded=Math.min(Math.max(0,limit-flow[k]),Math.max(0,strain-yieldAt));
      if(yielded>0) {
        flow[k]+=yielded;
        const fraction=flow[k]/limit;
        plastic[i]=Math.max(plastic[i],fraction); plastic[j]=Math.max(plastic[j],fraction);
        const d=yielded/strain;
        dent[i]=Math.max(dent[i],d); dent[j]=Math.max(dent[j],d);
      }
      const sigma=mu*(strain-yielded);
      stress[i]=Math.max(stress[i],sigma); stress[j]=Math.max(stress[j],sigma);
      if(sigma>this.strength[k]) {
        broken[k]=1; changed=true;
        // Recoil across a broken interface. Use equal and opposite
        // impulses in the plane perpendicular to the incident load.
        const s=3*i,t=3*j,x=this.xyz,q=this.kick;
        const dx=x[s]-x[t],dy=x[s+1]-x[t+1],dz=x[s+2]-x[t+2];
        const dot=dx*nx+dy*ny+dz*nz;
        const work=this.stiff[k]*(impulse*(u[i]-u[j]))**2;
        const jn=Math.sqrt(work/(1/mass[i]+1/mass[j]))/lengths[k];
        const jx=jn*(dx-dot*nx),jy=jn*(dy-dot*ny),jz=jn*(dz-dot*nz);
        q[s]+=jx; q[s+1]+=jy; q[s+2]+=jz;
        q[t]-=jx; q[t+1]-=jy; q[t+2]-=jz;
        released+=work;
      } else {
        let s=i,t=j;
        while(root[s]!==s) s=root[s]=root[root[s]];
        while(root[t]!==t) t=root[t]=root[root[t]];
        if(s!==t) root[s]=t;
      }
    }
    let energy=0;
    for(let i=0;i<root.length;i++) {
      let p=i;
      while(root[p]!==p) p=root[p];
      root[i]=p;
      for(let j=3*i;j<3*i+3;j++) energy+=this.kick[j]**2/mass[i];
    }
    // Correlated impulses can add constructively. Bound their combined
    // kinetic energy by a fraction of the energy stored in the cut bonds.
    if(energy>0) {
      const scale=Math.sqrt(.45*released/energy);
      for(let i=0;i<this.kick.length;i++) this.kick[i]*=scale/mass[(i/3)|0];
    }
    return changed;
  }
}
