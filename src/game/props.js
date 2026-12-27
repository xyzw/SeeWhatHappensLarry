import * as T from '../../vendor/three/three.module.js';
import { LaneSim } from '../sim/lane.js';
import { buildPlate } from '../sim/platemesh.js';
import { getMaterial } from '../sim/materials.js';
import { strikeNodes, localContact, finishFEM, advanceDebris, debris } from './impulse.js';
import { DEFAULT_DETAIL, DETAILS } from './detail.js';

// Equivalent bulk properties for the cabinet and its contents. Preserve
// the mass of the hollow assembly and scale stiffness with its density.
// [preset, assembled kg, effective tensile strength / Young's modulus]
const clock=()=>globalThis.performance?.now() ?? Date.now();
const construction={
  guitar:['ceramic',4,.0042], trophy:['castIron',3.8,.0012],
  camera:['acrylic',2.1,.0019], stereo:['acrylic',6,.0019],
  amp:['ceramic',10,.002], tv:['glass',15,.0013],
};

function assembly(skins,id,detail) {
  const bounds=new T.Box3(),tmp=new T.Box3();
  for(const {geometry} of skins) {
    bounds.union(geometry.boundingBox ?? tmp.setFromBufferAttribute(geometry.attributes.position));
  }
  const {x:width,y:height,z:depth}=bounds.getSize(new T.Vector3());
  // For the guitar, the stand extends far beyond the actual soundboard.
  const thickness=id==='guitar' ? .079 : depth;
  // Refine in the plane of the cabinet. Keep the through-depth layers
  // and the physical footprint of the blow independent of mesh detail.
  const spacing=Math.sqrt(width*height/(id==='guitar'?58:32));
  const layers=id==='guitar'?1:Math.max(1,Math.min(4,Math.round(depth/(spacing*1.1))));
  const h=spacing*DETAILS[detail].spacing;
  const mesh=buildPlate({width:width+.0001,height:height+.0001,h,layers,thickness,seed:203});
  if(id==='guitar') {
    for(let i=0;i<mesh.X.length;i+=3) {
      const y=mesh.X[i+1];
      // Keep a narrow connected load path from the body to the peghead.
      mesh.X[i]*=1-.68*Math.max(0,Math.min(1,(y-.56)/.14));
      mesh.X[i+2]+=.021;
    }
  }
  const [key,mass,strength]=construction[id];
  // The guitar uses the brittle isotropic law for a wood-like response;
  // the grain in its finish is visual, not a direction-dependent modulus.
  const material=getMaterial(key);
  if(id==='guitar') material.label='Guitar wood';
  material.density=mass/(width*height*thickness*(id==='guitar' ? .69 : 1));
  material.young=material.density*160**2;
  material.toughness=material.young*strength;
  return {mesh,material,radius:1.62*spacing};
}

// Each fracture cell consists of the three tetrahedra of one triangular
// prism. Store corner *offsets* instead of node IDs so separated vertices
// automatically follow the correct copy when Fracture duplicates a node.
function prisms(mesh) {
  const {X,tets,layers}=mesh;
  const cells=[];
  // buildPlate reorders triangles for spatial locality. Read the three
  // base nodes directly from each contiguous run of twelve tet corners.
  for(let start=0;start<tets.length;start+=12) {
    const l=(start/12)%layers;
    const corners=[],xy=[];
    for(let j=start;j<start+12;j++) {
      const n=tets[j];
      if(n%(layers+1)!==l || tets.indexOf(n,start)!==j) continue;
      xy.push(X[n*3],X[n*3+1]);
      corners.push(j,tets.indexOf(n+1,start));
    }
    const [a,b,c,d,e,f]=xy,inv=1/((c-a)*(f-b)-(e-a)*(d-b));
    const edges=[[a,b,c,d],[c,d,e,f],[e,f,a,b]].map(([u,v,x,y])=>{
      const k=Math.sign(inv);
      return [(v-y)*k,(x-u)*k,0,(u*y-v*x)*k];
    });
    const z=X[3*tets[corners[0]]+2],end=X[3*tets[corners[1]]+2];
    if(l>0) edges.push([0,0,1,-z]);
    if(l<layers-1) edges.push([0,0,-1,end]);
    cells.push({corners,edges,minZ:l>0?z:-Infinity,maxZ:l<layers-1?end:Infinity,minX:Math.min(a,c,e),minY:Math.min(b,d,f),
      maxX:Math.max(a,c,e),maxY:Math.max(b,d,f),z,
      a,b,ux:(f-b)*inv,uy:(a-e)*inv,vx:(b-d)*inv,vy:(c-a)*inv});
  }
  return cells;
}

// Cut each painted triangle exactly at the coarse cells' side planes.
// Interpolate all paint, texture and lighting coordinates across each cut.
function clip(poly,edges) {
  for(const [a,b,c,d] of edges) {
    const out=[];
    let p=poly[poly.length-1],s=a*p[0]+b*p[1]+c*p[2]+d;
    for(const q of poly) {
      const t=a*q[0]+b*q[1]+c*q[2]+d;
      if((s<0)!==(t<0)) {
        const u=s/(s-t);
        const cut=[];
        for(let i=0;i<q.length;i++) cut.push(p[i]+u*(q[i]-p[i]));
        out.push(cut);
      }
      if(t>=0) out.push(q);
      p=q;s=t;
    }
    if(out.length<3) return null;
    poly=out;
  }
  return poly;
}

// Preparing a highly detailed skin can span several frames. Work one
// small batch at a time while the stress pulse moves through the mesh.
function* bind(skins,cells,thickness) {
  const bindings=[];
  for(const skin of skins) {
    const src=skin.geometry,{position,color,uv}=src.attributes,index=src.index.array;
    const coords=[],colors=[],tex=[],weights=[],ids=[],indices=[];
    const vertices=[];
    for(let i=0;i<position.count;i++) {
      if(i && i%512===0) yield;
      vertices.push([
        position.getX(i),position.getY(i),position.getZ(i),
        color.getX(i),color.getY(i),color.getZ(i),
        uv?.getX(i)??0,uv?.getY(i)??0
      ]);
    }
    for(let i=0;i<index.length;i+=3) {
      if(i%768===0) yield;
      const p=vertices[index[i]],q=vertices[index[i+1]],r=vertices[index[i+2]];
      const x0=Math.min(p[0],q[0],r[0]),x1=Math.max(p[0],q[0],r[0]);
      const y0=Math.min(p[1],q[1],r[1]),y1=Math.max(p[1],q[1],r[1]);
      const z0=Math.min(p[2],q[2],r[2]),z1=Math.max(p[2],q[2],r[2]);
      for(let n=0;n<cells.length;n++) {
        const cell=cells[n];
        if(cell.minZ>z1 || cell.maxZ<z0 || cell.minX>x1 || cell.maxX<x0 || cell.minY>y1 || cell.maxY<y0) continue;
        const poly=clip([p,q,r],cell.edges);
        if(!poly) continue;
        const start=ids.length;
        for(const [x,y,z,red,green,blue,u,v] of poly) {
          coords.push(x,y,z);colors.push(red,green,blue);tex.push(u,v);
          const dx=x-cell.a,dy=y-cell.b;
          const b=dx*cell.ux+dy*cell.uy,c=dx*cell.vx+dy*cell.vy,a=1-b-c;
          const t=(z-cell.z)/thickness;
          weights.push(a*(1-t),a*t,b*(1-t),b*t,c*(1-t),c*t);
          ids.push(n);
        }
        for(let k=1;k<poly.length-1;k++) indices.push(start,start+k,start+k+1);
      }
    }
    const g=new T.BufferGeometry();
    g.setAttribute('position',new T.Float32BufferAttribute(coords,3).setUsage(T.DynamicDrawUsage));
    g.setAttribute('color',new T.Float32BufferAttribute(colors,3));
    if(uv) g.setAttribute('uv',new T.Float32BufferAttribute(tex,2));
    g.setIndex(indices);
    bindings.push({skin,g,ids:Uint16Array.from(ids),weights:Float32Array.from(weights)});
  }
  return bindings;
}

// The mesh and the mapping from its fracture cells to the painted skin
// depend on local geometry and detail. Keep the clipped buffers detached until
// the player actually strikes the object. A pickup never needs an impact.
const pending=new WeakMap();
function planFor(target,detail) {
  const plan=pending.get(target);
  if(plan?.detail===detail) return plan;
  // A diagnostic overlay is a sibling of the painted meshes. Never clip
  // it into the cabinet, and reuse its render buffers across detail changes.
  const skins=plan?.skins ?? target.root.children.filter(o=>o.isMesh);
  return {target,detail,skins,overlay:plan?.overlay,plate:plan?.plate,
    ...assembly(skins,target.item.id,detail)};
}

function initialize(plan) {
  if(plan.sim) return;
  const {mesh,material,skins}=plan;
  plan.sim=new LaneSim({mesh,material,clamp:()=>false,
    wall:{layers:mesh.layers},fracture:{sideWeight:2.5,cutFloor:.2},
    fragments:debris});
  plan.stats={tets:mesh.nTets,steps:0,splits:0,pieces:1};
  plan.cells=prisms(mesh);
  plan.binding=bind(skins,plan.cells,mesh.X[5]-mesh.X[2]);
}

// The mesh is ready after the first preparation slice. Aiming at it can
// initialize its solver immediately, leaving texture clipping to idle time.
export function previewProp(target) {
  const plan=pending.get(target);
  if(!plan || (target.item.state && target.item.state!=='display')) return null;
  initialize(plan);
  return plan;
}

export function* prepareProp(target,detail=DEFAULT_DETAIL) {
  if(!construction[target.item?.id] || (target.item.state && target.item.state!=='display')) return;
  const plan=planFor(target,detail);
  pending.set(target,plan);
  yield;
  if(pending.get(target)!==plan) return;
  initialize(plan);
  while(plan.binding) {
    yield;
    // PropImpact takes ownership even if this iterator was mid-clip.
    if(pending.get(target)!==plan || !plan.binding) return;
    const result=plan.binding.next();
    if(result.done) {
      plan.binding=null;
      plan.bound=result.value;
    }
  }
}

export function cancelProp(target) {
  const plan=pending.get(target);
  pending.delete(target);
  if(!plan?.overlay) return;
  plan.overlay.removeFromParent();
  for(const skin of plan.skins) skin.visible=true;
  const {skin,rim,edge,mesh,diagnostic,finishes}=plan.plate;
  for(const g of [skin.geometry,rim.geometry,edge.geometry]) g.dispose();
  for(const m of [mesh.material,edge.material,diagnostic,...finishes]) m.dispose();
}

export class PropImpact {
  constructor(target,hit,normal,detail=DEFAULT_DETAIL) {
    const {root}=target;
    this.detail=detail;
    this.target=target;
    const plan=planFor(target,detail);
    pending.delete(target);
    initialize(plan);
    const {sim,radius,skins,cells,binding,bound}=plan;
    this.sim=sim;
    this.skins=skins;
    this.overlay=plan.overlay;
    this.plate=plan.plate;
    this.cells=cells;
    this.binding=binding;
    this.ready=bound;
    this.offsets=new Int32Array(6*cells.length);
    // worldToLocal updates matrixWorld, including parent transforms. Height
    // and orientation may have changed since the idle preparation.
    const point=root.worldToLocal(hit.point.clone());
    const direction=normal.clone().negate().transformDirection(root.matrixWorld.clone().invert());
    const elevation=root.matrixWorld.elements[13];
    sim.world.groundY=-elevation;
    if(elevation>0) sim.fragments.pedestalHalf=.386;
    strikeNodes(sim,point,direction,radius,undefined,localContact(root,hit));
    this.stats=plan.stats;
    for(const skin of this.skins) skin.castShadow=false;
  }
  step(budgetMs,dt) {
    if(this.done) return false;
    if(dt<=0 || budgetMs<=0) return true;
    const start=clock(),sim=this.sim,w=sim.world;
    const end=.006;
    if(sim.time<end) {
      sim.advance(Math.min(end,sim.time+dt*.03),budgetMs*.55);
      this.stats.steps=sim.steps;
      this.stats.splits=w.stats.splits;
      if(sim.time>=end) {
        finishFEM(sim);
        this.debrisTime=sim.time;
      }
    }
    this.stats.pieces=sim.fragments.nRigid+sim.fragments.nPieces;
    if(this.binding) {
      do {
        const result=this.binding.next();
        if(result.done) {
          this.binding=null;
          this.ready=result.value;
          break;
        }
      } while(clock()-start<budgetMs);
      if(this.binding) return true;
    }
    // A draw can precede the first budgeted step. Swap geometry only when
    // its deformed positions and normals will be written in this same step.
    if(this.ready) {
      this.bound=this.ready;
      this.ready=null;
      for(const {skin,g} of this.bound) {
        skin.geometry.dispose();
        skin.geometry=g;
        skin.frustumCulled=false;
      }
    }
    if(sim.time>=end) advanceDebris(this,dt,Math.max(.1,budgetMs-(clock()-start)));
    sim.fragments.syncPositions();
    const x=w.x,offsets=this.offsets;
    for(let i=0;i<this.cells.length;i++) {
      const c=this.cells[i].corners;
      for(let k=0;k<6;k++) offsets[6*i+k]=3*w.tet[c[k]];
    }
    for(const {g,ids,weights} of this.bound) {
      const attr=g.attributes.position,out=attr.array;
      for(let i=0;i<ids.length;i++) {
        const m=ids[i]*6,j=i*6;
        for(let k=0;k<3;k++) out[i*3+k]=
          weights[j]*x[offsets[m]+k]+weights[j+1]*x[offsets[m+1]+k]+
          weights[j+2]*x[offsets[m+2]+k]+weights[j+3]*x[offsets[m+3]+k]+
          weights[j+4]*x[offsets[m+4]+k]+weights[j+5]*x[offsets[m+5]+k];
      }
      attr.needsUpdate=true;
      g.computeVertexNormals();
    }
    if(sim.busy() && sim.time<5) return true;
    for(const {skin,g} of this.bound) {
      g.computeBoundingSphere();
      skin.frustumCulled=true;
    }
    this.bound=null;
    this.done=true;
    return false;
  }
}
