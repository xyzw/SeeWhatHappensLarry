import * as T from '../../vendor/three/three.module.js';
import { finishFor, shade } from './metal.js';

// Each painted vertex follows a material point on the boundary of the
// frame. Cache the closest triangle and its barycentric coordinates once,
// before the panel is dented. Seams on adjacent panels then move together.
function boundary(w) {
  const vertices=Array.from({length:w.nNodes},(_,i)=>new T.Vector3().fromArray(w.X,3*i));
  const faces=[],bins=new Map();
  const cell=x=>Math.floor(x/.16),key=(i,j,k)=>i*4096+j*64+k;
  const box=new T.Box3(),q=new T.Vector3();
  for(let i=0;i<w.tetNbr.length;i++) {
    if(w.tetNbr[i]>=0) continue;
    const base=i&~3;
    const a=w.tet[base+((i+1)&3)],b=w.tet[base+((i+2)&3)],c=w.tet[base+((i+3)&3)];
    const tri=new T.Triangle(vertices[a],vertices[b],vertices[c]);
    const f={a,b,c,tri};
    faces.push(f);
    box.setFromPoints([tri.a,tri.b,tri.c]).expandByScalar(.16);
    const {min,max}=box;
    for(let x=cell(min.x);x<=cell(max.x);x++)
      for(let y=cell(min.y);y<=cell(max.y);y++)
        for(let z=cell(min.z);z<=cell(max.z);z++) {
          const id=key(x,y,z);
          if(!bins.has(id)) bins.set(id,[]);
          bins.get(id).push(f);
        }
  }
  function closest(p,weights,candidates) {
    let best,d2=Infinity;
    for(const face of candidates) {
      face.tri.closestPointToPoint(p,q);
      const d=p.distanceToSquared(q);
      if(d<d2) {
        d2=d;
        best=face;
        face.tri.getBarycoord(q,weights);
      }
    }
    if(candidates!==faces && d2>.16**2) return closest(p,weights,faces);
    return best;
  }
  return (p,weights)=>closest(p,weights,bins.get(key(cell(p.x),cell(p.y),cell(p.z)))??faces);
}

function bind(object,project) {
  const f=finishFor(object),position=object.geometry.attributes.position;
  const count=position.count,ids=new Uint32Array(3*count),weights=new Float32Array(3*count);
  const p=new T.Vector3(),uvw=new T.Vector3();
  // All batches in car.js are expressed in the same car space.
  for(let i=0;i<count;i++) {
    const {a,b,c}=project(p.fromBufferAttribute(position,i),uvw);
    const j=3*i;
    ids[j]=a;ids[j+1]=b;ids[j+2]=c;
    uvw.toArray(weights,j);
  }
  f.base=position.clone();
  f.structural=new Float32Array(count);
  position.setUsage(T.DynamicDrawUsage);
  return {f,ids,weights,motion:0};
}

// Show the actual deforming tetrahedra in the stress view. The wire
// overlay isn't in the player's picking or shadow lists.
function wireframe(w) {
  const edges=new Set(),index=[];
  for(let i=0;i<w.tet.length;i+=4) for(let j=0;j<3;j++) for(let k=j+1;k<4;k++) {
    const a=w.tet[i+j],b=w.tet[i+k],key=Math.min(a,b)*w.nNodes+Math.max(a,b);
    if(!edges.has(key)) { edges.add(key);index.push(a,b); }
  }
  const geometry=new T.BufferGeometry();
  geometry.setAttribute('position',new T.Float32BufferAttribute(w.x.subarray(0,w.nNodes*3),3).setUsage(T.DynamicDrawUsage));
  geometry.setIndex(index);
  const lines=new T.LineSegments(geometry,new T.LineBasicMaterial({color:0x8ceaff,transparent:true,
    opacity:.16,depthWrite:false,depthTest:false}));
  lines.name='Chassis FEM';
  lines.visible=false;
  lines.frustumCulled=false;
  lines.renderOrder=2;
  return lines;
}

export class ChassisSkin {
  constructor(scene,targets,frame) {
    this.scene=scene;
    this.targets=targets.filter(t=>t.kind==='metal' && !t.item);
    this.mode='material';
    this.rebind(frame);
  }

  // The graphics use material coordinates on the current frame's boundary.
  // Changing the rest mesh invalidates both those weights and the wire edges.
  rebind(frame) {
    if(this.wire) {
      this.wire.removeFromParent();
      this.wire.geometry.dispose();
      this.wire.material.dispose();
    }
    this.frame=frame;
    this.delta=new Float32Array(3*frame.world.nNodes);
    this.wire=wireframe(frame.world);
    this.scene.add(this.wire);
    const project=boundary(frame.world);
    this.panels=this.targets.map(target=>({
      target,bindings:target.root.children.map(object=>bind(object,project))
    }));
    if(this.mode!=='material') this.setView(this.mode);
  }

  setView(mode) {
    this.mode=mode;
    this.wire.visible=mode==='stress';
    this.update(true);
  }

  update(viewChanged=false,settled=false) {
    const {world:w,stress,plastic}=this.frame;
    const {mode,delta,wire}=this;
    const diagnostic=mode!=='material';
    const field=mode==='stress'?stress:plastic;
    // The hollow frame has much lower effective stiffness than sheet steel.
    // Use its own display ranges of 0–45 kPa and 0–3% plastic strain.
    const scale=mode==='stress'?1/45000:1/.03;
    for(let i=0;i<delta.length;i++) delta[i]=w.x[i]-w.X[i];
    if(wire.visible) {
      const position=wire.geometry.attributes.position;
      position.array.set(w.x.subarray(0,delta.length));
      position.needsUpdate=true;
    }
    for(const {target,bindings} of this.panels) {
      let moved=false;
      for(const binding of bindings) {
        const {f,ids,weights}=binding;
        const g=f.object.geometry,position=g.attributes.position;
        const out=position.array,base=f.base.array;
        let motion=0;
        for(let i=0;i<ids.length;i+=3) {
          const a=ids[i],b=ids[i+1],c=ids[i+2],u=weights[i],v=weights[i+1],z=weights[i+2];
          if(diagnostic) f.structural[i/3]=scale*(u*field[a]+v*field[b]+z*field[c]);
          for(let k=0;k<3;k++) {
            const value=Math.fround(base[i+k]+u*delta[3*a+k]+v*delta[3*b+k]+z*delta[3*c+k]);
            motion=Math.max(motion,Math.abs(value-out[i+k]));
            out[i+k]=value;
          }
        }
        // Tiny vibrations on distant panels don't warrant recomputing
        // every normal. Always refresh at rest or on the local contact.
        binding.motion+=motion;
        if(binding.motion>.00015 || (binding.motion>0 && (f.dirty || settled))) {
          g.computeVertexNormals();
          binding.motion=0;
        }
        if(diagnostic || viewChanged || f.dirty) {
          f.mode=mode;
          shade(f);
          f.dirty=false;
        }
        if(!motion) continue;
        position.needsUpdate=true;
        moved=true;
        g.computeBoundingSphere();g.computeBoundingBox();
      }
      if(moved) target.bounds?.setFromObject(target.root).expandByScalar(.03);
    }
  }
}
