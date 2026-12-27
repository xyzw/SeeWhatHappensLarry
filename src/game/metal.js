import * as T from '../../vendor/three/three.module.js';
import { World } from '../sim/world.js';
import { buildPlate } from '../sim/platemesh.js';
import { getMaterial } from '../sim/materials.js';
import { CROWBAR } from './impulse.js';
import { DEFAULT_DETAIL, DETAILS } from './detail.js';

// A fine tangent plate resolves contact and local yielding between supports.
// Its net support reaction loads the coarser, persistent chassis solve.
const half=.21, thickness=.012, duration=.018, playback=.18;
const steel=getMaterial('steel');
const panels=[];
const clock=()=>globalThis.performance?.now() ?? Date.now();

function panel({mesh,spectrumCache}) {
  const world=new World({gravity:0,groundY:-1,fractureEnabled:false});
  world.addBody({mesh,material:steel,spectrumCache,
    clamp:(x,y)=>Math.abs(x)>=half-.003 || Math.abs(y-half)>=half-.003});
  world.finalize();
  // Approximate the rounded end and effective mass of the swinging tool.
  // It is free to decelerate and rebound on contact with the plate nodes.
  const radius=.058,{mass,speed,restitution}=CROWBAR;
  world.addBall({radius,mass,pos:[0,half,thickness/2+radius],vel:[0,0,-speed],restitution});
  return world;
}

// Cache immutable rest geometry and vibration spectra per level. Only an
// unstruck world can be staged here. Each live dent owns its plastic history.
export function preparePanel(detail=DEFAULT_DETAIL) {
  if(!panels[detail]) {
    // Spend the extra resolution around the tool, keeping the perimeter
    // at the default spacing and the unsupported span unchanged.
    const focus=detail>DEFAULT_DETAIL ?
      {aim:[0,half],radius:.075,outer:DETAILS[DEFAULT_DETAIL].panel} : null;
    const mesh=buildPlate({width:2*half,height:2*half,thickness,h:DETAILS[detail].panel,seed:7,focus});
    panels[detail]={mesh,spectrumCache:{}};
  }
  const patch=panels[detail];
  patch.ready??=panel(patch);
  return patch;
}

// Carry the swept contact into the support patch. Hold the axis fixed
// during the short solve, allowing the entire tool to slide and rebound.
function toolContact(body,hit,basis,h) {
  const {tool,point}=hit;
  const toPlate=basis.clone().transpose();
  const axis=tool.b.clone().sub(tool.a),length=axis.length();
  axis.normalize();
  const along=T.MathUtils.clamp(point.clone().sub(tool.a).dot(axis),0,length);
  const {x,y,z}=axis.applyMatrix3(toPlate);
  // Only the neighbourhood of the hit is represented by the tangent
  // patch. Keep the shaft clear of artificial edge supports.
  const start=-Math.min(along,.075),end=Math.min(length-along,.075);
  body.capsule={x,y,z,start,end};
  // Include the nodal sampling width so the tip cannot pass between
  // coarse sheet nodes. Start just tangent to the undeformed steel.
  body.radius=Math.hypot(tool.radius,h);
  body.pos[2]=thickness/2+body.radius-Math.min(start*z,end*z);
  // Preserve closing speed and spend only the remaining kinetic energy
  // on sliding. Camera motion cannot turn a graze into a full-energy dent.
  const v=tool.velocity.clone().applyMatrix3(toPlate);
  const speed=T.MathUtils.clamp(tool.speed,0,CROWBAR.speed);
  v.z=0;
  v.clampLength(0,Math.sqrt(CROWBAR.speed**2-speed**2));
  body.vel.set([v.x,v.y,-speed]);
}

const finishes=new WeakMap();
const diagnostic=new T.MeshBasicMaterial({vertexColors:true,side:T.DoubleSide});
const ramp=[0x203b88,0x2cc5dc,0xffe878,0xff562b].map(c=>new T.Color(c));
const color=new T.Color();

// Keep the same program before and after a dent. A neutral colour field
// costs one attribute, but changing the shader at contact can stall a frame.
function preparePaint(object) {
  const g=object.geometry;
  if(!g.attributes.color) {
    const rgb=new Float32Array(3*g.attributes.position.count).fill(1);
    g.setAttribute('color',new T.BufferAttribute(rgb,3).setUsage(T.DynamicDrawUsage));
  }
  if(!object.material.vertexColors) {
    object.material.vertexColors=true;
    object.material.needsUpdate=true;
  }
}

export function finishFor(object) {
  let f=finishes.get(object);
  if(f) return f;
  const g=object.geometry,n=g.attributes.position.count;
  preparePaint(object);
  f={object,paint:object.material,mode:'material',stress:new Float32Array(n),plastic:new Float32Array(n)};
  finishes.set(object,f);
  return f;
}

// Retain both fields across hits. A switch back from a diagnostic view
// always derives the scuffed paint from strain, never from the colour ramp.
export function shade(f) {
  const {object,mode,stress,plastic}=f;
  const attr=object.geometry.attributes.color;
  object.material=mode==='material'?f.paint:diagnostic;
  for(let i=0;i<attr.count;i++) {
    if(mode==='material') {
      const reflectance=1-.72*Math.sqrt(Math.min(1,plastic[i]/steel.gamma2));
      attr.setXYZ(i,reflectance,reflectance,reflectance);
    } else {
      // The stress scale spans 0–20 MPa for the softened steel model.
      const local=mode==='stress'?stress[i]/2e7:plastic[i]/steel.gamma2;
      const value=Math.max(local,f.structural?.[i]??0);
      const u=3*Math.min(1,value),k=Math.min(2,Math.floor(u));
      color.lerpColors(ramp[k],ramp[k+1],u-k).toArray(attr.array,3*i);
    }
  }
  attr.needsUpdate=true;
}

// Locate the material coordinates of a graphics vertex on the undeformed
// front surface of the patch. buildPlate interleaves back/front node pairs.
function sample(mesh,x,y) {
  const {pts,tris}=mesh.tri2d;
  for(let i=0;i<tris.length;i+=3) {
    const a=2*tris[i],b=2*tris[i+1],c=2*tris[i+2];
    const ux=pts[b]-pts[a],uy=pts[b+1]-pts[a+1];
    const vx=pts[c]-pts[a],vy=pts[c+1]-pts[a+1];
    const px=x-pts[a],py=y-pts[a+1];
    const det=ux*vy-uy*vx;
    const v=(px*vy-py*vx)/det,w=(ux*py-uy*px)/det,u=1-v-w;
    if(u>=-1e-7 && v>=-1e-7 && w>=-1e-7) return {a:a+1,b:b+1,c:c+1,u,v,w};
  }
}

function bind(object,point,basis,mesh) {
  const {position}=object.geometry.attributes;
  const p=new T.Vector3(),vertices=[];
  const toPlate=basis.clone().transpose(),toObject=new T.Matrix3().setFromMatrix4(object.matrixWorld).invert().multiply(basis);
  for(let i=0;i<position.count;i++) {
    p.fromBufferAttribute(position,i).applyMatrix4(object.matrixWorld).sub(point).applyMatrix3(toPlate);
    if(Math.abs(p.x)>half || Math.abs(p.y)>half || Math.abs(p.z)>.16) continue;
    const s=sample(mesh,p.x,p.y+half);
    if(!s) continue;
    // Avoid pulling the opposite face of trim or a nearby folded return
    // into the same dent. Vertices on the local skin follow all three DOFs.
    const transfer=1-T.MathUtils.smoothstep(Math.abs(p.z),.045,.16);
    vertices.push({i,...s,transfer,last:new T.Vector3()});
  }
  if(vertices.length) return {vertices,toObject,finish:finishFor(object)};
}

export class MetalImpact {
  constructor(target,hit,normal,chassis,detail=DEFAULT_DETAIL) {
    this.detail=detail;
    const patch=preparePanel(detail),{mesh}=patch;
    this.world=patch.ready;
    patch.ready=null;
    const z=normal.clone().normalize();
    const x=(Math.abs(z.y)<.9?new T.Vector3(0,1,0):new T.Vector3(0,0,1)).cross(z).normalize();
    const y=new T.Vector3().crossVectors(z,x);
    const basis=new T.Matrix3().set(x.x,y.x,z.x,x.y,y.y,z.y,x.z,y.z,z.z);
    if(hit.tool) toolContact(this.world.balls[0],hit,basis,DETAILS[detail].panel);
    this.target=target;
    this.bindings=[];
    target.root.traverse(o=>{
      if(!o.isMesh) return;
      const binding=bind(o,hit.point,basis,mesh);
      if(binding) this.bindings.push(binding);
    });
    this.goal=0;
    this.stress=new Float64Array(mesh.nNodes);
    this.plastic=new Float64Array(mesh.nNodes);
    this.stats={tets:mesh.nTets,steps:0,splits:0,peakPlastic:0,peakStress:0};
    if(chassis) {
      this.support=chassis.connect(this.world,hit.point,basis);
      this.stats.chassisTets=chassis.world.nTets;
    }
  }

  setView(mode) {
    this.target.root.traverse(o=>{
      const f=finishes.get(o);
      if(f && f.mode!==mode) { f.mode=mode;shade(f); }
    });
  }

  // Sample the stress wave at a fixed cadence in solver steps, independent
  // of render frame rate. Retain the peak at the incident surface nodes.
  sampleFields() {
    const {world:w,plastic,stress,stats}=this;
    for(let t=0;t<w.nTets;t++) {
      const ep=w.plasticStrain(t),sigma=Math.sqrt(w.sNorm2[t]);
      stats.peakPlastic=Math.max(stats.peakPlastic,ep);
      stats.peakStress=Math.max(stats.peakStress,sigma);
      for(let j=4*t;j<4*t+4;j++) {
        const n=w.tet[j];
        plastic[n]=Math.max(plastic[n],ep);
        stress[n]=Math.max(stress[n],sigma);
      }
    }
  }

  apply() {
    const {world,stress,plastic,target}=this;
    const {x,X}=world,d=new T.Vector3(),p=new T.Vector3();
    for(const {vertices,toObject,finish} of this.bindings) {
      // Keep permanent local dents separate from frame displacement.
      // The chassis skin combines both contributions once per draw.
      const g=finish.object.geometry,position=finish.base??g.attributes.position;
      for(const {i,a,b,c,u,v,w,transfer,last} of vertices) {
        for(let k=0;k<3;k++) d.setComponent(k,transfer*(
          u*(x[3*a+k]-X[3*a+k])+v*(x[3*b+k]-X[3*b+k])+w*(x[3*c+k]-X[3*c+k])));
        d.applyMatrix3(toObject);
        // Incremental transfer also preserves a second, overlapping impact.
        p.fromBufferAttribute(position,i).sub(last).add(d);
        position.setXYZ(i,p.x,p.y,p.z);
        last.copy(d);
        finish.plastic[i]=Math.max(finish.plastic[i],transfer*(u*plastic[a]+v*plastic[b]+w*plastic[c]));
        finish.stress[i]=Math.max(finish.stress[i],transfer*(u*stress[a]+v*stress[b]+w*stress[c]));
      }
      if(finish.base) { finish.dirty=true;continue; }
      shade(finish);
      position.needsUpdate=true;
      g.computeVertexNormals();g.computeBoundingSphere();g.computeBoundingBox();
    }
    if(!this.support) target.bounds?.setFromObject(target.root).expandByScalar(.03);
  }

  // Present the first 18 ms of contact and rebound over 180 ms. Carry
  // unfinished simulation time across frames when the CPU budget runs out.
  step(budgetMs,dt=Infinity) {
    const w=this.world;
    if(w.time>=duration) return false;
    this.goal=Math.min(duration,this.goal+Math.max(0,dt)*(duration/playback));
    if(w.time>=this.goal || budgetMs<=0) return true;
    const end=clock()+budgetMs;
    do {
      w.step();
      if(w.stepCount%8===0 || w.time>=duration) {
        this.support?.sample(w.time>=duration);
        this.sampleFields();
      }
    } while(w.time<this.goal && clock()<end);
    this.stats.steps=w.stepCount;
    this.apply();
    return w.time<duration;
  }
}
