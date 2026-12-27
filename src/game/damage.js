import * as T from 'three';
import { delaunay } from '../sim/delaunay.js';
import { mulberry32 } from '../sim/rng.js';
import { LaneSim } from '../sim/lane.js';
import { getMaterial } from '../sim/materials.js';
import { Plate } from '../render/plate.js';

const V=T.Vector3, noise=mulberry32(819);
const jitter=()=>noise()*2-1;
const rotation=new T.Quaternion();
const tmp=new V(), axis=new V(), up=new V(0,1,0);
const m=new T.Matrix4(), v=new T.Matrix4(), unit=new V(1,1,1);
const colors={metal:0xf75122,tire:0x211f2a,wood:0xbb6b32,electronics:0x484551,glass:0x9be6f8,lamp:0xffc34b};

export class China {
  constructor() {
    this.root=new T.Group();
    // Brittle porcelain with lower bond strength than the lab's stoneware.
    const material=getMaterial('ceramic');
    material.toughness*=.35;
    this.sim=new LaneSim({realtime:true,material,
      world:{groundY:-.86},wall:{shape:'vase',h:.019,thickness:.009,seed:133}});
    this.sim.fragments.pedestalHalf=.35;
    this.plate=new Plate(this.root,material);
    this.plate.update(this.sim.frame());
    this.running=false;
  }
  break(point,dir) {
    const p=this.root.worldToLocal(point.clone()).addScaledVector(dir,-.035);
    const ball={pos:p.toArray(),radius:.09,invMass:.5,vel:dir.clone().multiplyScalar(17).toArray(),
      restitution:.08,hits:0};
    const lane=this.sim;
    lane.realtime.impact(lane.fragments.rigids[0],ball,dir.x,dir.y,dir.z,17);
    this.plate.skin.castShadow=this.plate.rim.castShadow=false;
    this.running=true;
  }
  step(dt) {
    if(!this.running) return;
    this.sim.advance(this.sim.time+dt,6);
    const f=this.sim.frame();
    this.plate.update(f);
    this.running=f.busy;
  }
}

// Sheets of safety glass are triangulated in the impact tangent plane.
// Preserve the actual pane's curvature by lifting every Delaunay vertex
// back to its corresponding position on the original mesh.
function breakPane(root,normal,origin,effects) {
  const cloud=[];
  root.traverse(o=>{
    const attr=o.geometry?.attributes.position;
    if(!o.isMesh || !attr) return;
    for(let i=0;i<attr.count;i++) cloud.push(new V().fromBufferAttribute(attr,i).applyMatrix4(o.matrixWorld));
  });
  if(!cloud.length) return;
  const a=new V().crossVectors(Math.abs(normal.y)>.9?new V(1,0,0):up,normal).normalize();
  const b=new V().crossVectors(normal,a);
  const points=[],uv=[],seen=new Set();
  function push(p) {
    const x=a.dot(p),y=b.dot(p),key=Math.round(x*1000)+','+Math.round(y*1000);
    if(seen.has(key)) return;
    seen.add(key);
    points.push(p);uv.push(x,y);
  }
  push(origin);
  const step=Math.max(1,Math.floor(cloud.length/104));
  for(let i=0;i<cloud.length;i+=step) push(cloud[i]);
  for(let i=0;i<90;i++) {
    const other=cloud[Math.floor(noise()*cloud.length)];
    push(origin.clone().lerp(other,.04+noise()**2*.94));
  }
  const indices=delaunay(new Float64Array(uv));
  for(let j=0;j<indices.length;j+=3) {
    const p=points[indices[j]], q=points[indices[j+1]], r=points[indices[j+2]];
    const e=q.clone().sub(p),f=r.clone().sub(p);
    const cross=new V().crossVectors(e,f);
    if(cross.lengthSq()<1e-10) continue;
    const pos=p.clone().add(q).add(r).multiplyScalar(1/3);
    const mat=new T.Matrix4().makeBasis(e,f,cross.normalize().multiplyScalar(.005));
    const dir=pos.clone().sub(origin).normalize().multiplyScalar(.7+noise()*1.6);
    dir.addScaledVector(normal,1.7*jitter()).y+=noise()*1.25;
    effects.spawn(pos,dir,mat,noise()<.35?0xcaf3f9:0x6389a2,true);
  }
}

function dent(root,point,normal,kind) {
  const center=kind==='tire'?new T.Box3().setFromObject(root).getCenter(new V()):null;
  root.traverse(o=>{
    if(!o.isMesh) return;
    const g=o.geometry, p=g.getAttribute('position');
    const inv=o.matrixWorld.clone().invert();
    if(kind==='tire') {
      for(let i=0;i<p.count;i++) {
        tmp.fromBufferAttribute(p,i).applyMatrix4(o.matrixWorld);
        tmp.y=Math.max(.012,tmp.y-.12*Math.exp(-((tmp.y-center.y)**2)/.065));
        tmp.applyMatrix4(inv);
        p.setXYZ(i,tmp.x,tmp.y,tmp.z);
      }
    } else {
      const radius=.26;
      if(!g.attributes.color) {
        g.setAttribute('color',new T.BufferAttribute(new Float32Array(p.count*3).fill(1),3));
        o.material.vertexColors=true; o.material.needsUpdate=true;
      }
      const tint=g.attributes.color;
      for(let i=0;i<p.count;i++) {
        tmp.fromBufferAttribute(p,i).applyMatrix4(o.matrixWorld);
        const t=tmp.distanceTo(point)/radius;
        if(t>=1) continue;
        const w=(1-t*t)**2, depth=.076*w*(.73+.27*Math.cos(11*t));
        tmp.addScaledVector(normal,-depth).applyMatrix4(inv);
        p.setXYZ(i,tmp.x,tmp.y,tmp.z);
        const f=1-.61*w;
        tint.setXYZ(i,tint.getX(i)*f,tint.getY(i)*f,tint.getZ(i)*f);
      }
      tint.needsUpdate=true;
    }
    p.needsUpdate=true;
    g.computeVertexNormals();g.computeBoundingSphere();g.computeBoundingBox();
  });
}

function chipShape() {
  const g=new T.BufferGeometry();
  const v=[];
  for(const z of [-.5,.5]) v.push(-1/3,-1/3,z,2/3,-1/3,z,-1/3,2/3,z);
  g.setAttribute('position',new T.Float32BufferAttribute(v,3));
  g.setIndex([0,2,1,3,4,5,0,1,4,4,3,0,1,2,5,5,4,1,2,0,3,3,5,2]);
  const flat=g.toNonIndexed();flat.computeVertexNormals();g.dispose();
  return flat;
}

export class Damage {
  constructor(scene) {
    this.china=new China();
    this.bits=[];
    this.pool=new T.InstancedMesh(chipShape(),new T.MeshStandardMaterial({
      roughness:.34,metalness:.32,side:T.DoubleSide
    }),1800);
    this.pool.count=0;
    this.pool.frustumCulled=false;
    this.pool.castShadow=false;
    scene.add(this.pool);
    this.flares=new T.InstancedMesh(new T.BoxGeometry(),new T.MeshBasicMaterial({color:0xffdd73}),45);
    this.flares.count=0; this.flares.frustumCulled=false;
    scene.add(this.flares);
    this.sparks=[];
  }
  spawn(p,velocity,shape,color,glass=false) {
    const n=new V(jitter(),jitter(),jitter()).normalize();
    this.bits.push({p,velocity,shape,color:new T.Color(color),n,q:new T.Quaternion(),
      age:0,spin:jitter()*19,glass,rest:false});
  }
  hit(target,hit,dir) {
    const {root,kind,item}=target, point=hit.point.clone();
    const normal=hit.face.normal.clone().transformDirection(hit.object.matrixWorld);
    if(normal.dot(dir)>0) normal.negate();
    if(kind==='ceramic') {
      this.china.break(point,dir);return;
    }
    if(item || kind==='glass'||kind==='lamp') {
      if(kind==='glass') breakPane(root,normal,point,this);
      else {
        const bounds=new T.Box3().setFromObject(root),span=bounds.getSize(new V());
        for(let i=0;i<(item?102:36);i++) {
          const p=new V(noise()*span.x,noise()*span.y,noise()*span.z).add(bounds.min);
          const velocity=p.clone().sub(point).normalize().multiplyScalar(2.7*noise());
          velocity.addScaledVector(dir,1.5);velocity.y+=1.7;
          const size=(.018+noise()*.13)*(item?1:.4);
          this.spawn(p,velocity,new T.Matrix4().makeScale(size,size*noise()+.015,.012),
            noise()<.62?colors[kind]:noise()<.45?0x181523:0xc4a97e);
        }
      }
      root.visible=false;
    } else {
      dent(root,point,normal,kind);
      target.bounds.setFromObject(root).expandByScalar(.03);
      if(kind==='metal') for(let i=0;i<18;i++) {
        const speed=new V(jitter(),jitter(),jitter()).addScaledVector(normal,1.12).multiplyScalar(2.8);
        this.sparks.push({p:point.clone(),speed,age:0,life:noise()*.17+.08});
      }
    }
    if(this.bits.length>1800) this.bits.splice(0,this.bits.length-1800);
  }
  step(dt) {
    this.china.step(dt);
    let count=0;
    for(const b of this.bits) {
      b.age+=dt;
      if(b.age>9) continue;
      if(!b.rest) {
        b.velocity.y-=9.81*dt;b.p.addScaledVector(b.velocity,dt);
        b.q.premultiply(rotation.setFromAxisAngle(b.n,dt*b.spin));
        if(b.p.y<.008) {
          b.p.y=.008;
          b.velocity.y=Math.abs(b.velocity.y)*.28;
          b.velocity.x*=.54;b.velocity.z*=.54;b.spin*=.44;
          if(b.velocity.y<.6) {
            b.rest=true;
            b.q.setFromUnitVectors(axis.setFromMatrixColumn(b.shape,2).normalize(),up);
          }
        }
      }
      const shrink=Math.min(1,9-b.age);
      m.compose(b.p,b.q,tmp.copy(unit).multiplyScalar(shrink)).multiply(b.shape);
      this.pool.setMatrixAt(count,m);this.pool.setColorAt(count,b.color);
      this.bits[count++]=b;
    }
    this.bits.length=this.pool.count=count;
    if(count) {this.pool.instanceMatrix.needsUpdate=true;this.pool.instanceColor.needsUpdate=true;}
    let n=0;
    for(const s of this.sparks) {
      s.age+=dt;if(s.age>=s.life || n>=45) continue;
      s.speed.y-=9.81*dt;s.p.addScaledVector(s.speed,dt);
      v.lookAt(s.p,tmp.copy(s.p).add(s.speed),up);
      v.scale(axis.set(.005,.005,.095*(1-s.age/s.life))).setPosition(s.p);
      this.flares.setMatrixAt(n,v);
      this.sparks[n++]=s;
    }
    this.flares.count=this.sparks.length=n;
    if(n) this.flares.instanceMatrix.needsUpdate=true;
  }
}
