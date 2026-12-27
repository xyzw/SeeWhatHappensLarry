import * as T from '../../vendor/three/three.module.js';
import { mulberry32 } from '../sim/rng.js';
import { Shell, inspectProp } from './shell.js';
import { MetalImpact, preparePanel } from './metal.js';
import { DEFAULT_DETAIL } from './detail.js';
import { Chassis } from './chassis.js';
import { ChassisSkin } from './chassisSkin.js';
import { PropImpact, previewProp } from './props.js';

const V=T.Vector3, noise=mulberry32(819);
const jitter=()=>noise()*2-1;
const tmp=new V(), axis=new V(), up=new V(0,1,0), matrix=new T.Matrix4();

// Tires lose pressure. This simple collapse is independent of the
// structural solves on the surrounding panels.
function deflate(root) {
  const center=new T.Box3().setFromObject(root).getCenter(new V());
  root.traverse(o=>{
    if(!o.isMesh) return;
    const g=o.geometry,p=g.getAttribute('position');
    const inv=o.matrixWorld.clone().invert();
    for(let i=0;i<p.count;i++) {
      tmp.fromBufferAttribute(p,i).applyMatrix4(o.matrixWorld);
      tmp.y=Math.max(.012,tmp.y-.12*Math.exp(-((tmp.y-center.y)**2)/.065));
      tmp.applyMatrix4(inv);
      p.setXYZ(i,tmp.x,tmp.y,tmp.z);
    }
    p.needsUpdate=true;
    g.computeVertexNormals();g.computeBoundingSphere();g.computeBoundingBox();
  });
}

function setView(impact,mode) {
  if(impact instanceof PropImpact) inspectProp(impact,mode);
  else impact.setView(mode);
}

export class Damage {
  constructor(scene,carParts,detail=DEFAULT_DETAIL) {
    this.detail=detail;
    this.panelTets=preparePanel(detail).mesh.nTets;
    this.china=new Shell(null,null,detail);
    this.chassis=new Chassis(detail);
    this.bodywork=new ChassisSkin(scene,carParts,this.chassis);
    this.active=new Set();
    this.impacts=new Map();
    this.mode='material';
    this.flares=new T.InstancedMesh(new T.BoxGeometry(),new T.MeshBasicMaterial({color:0xffdd73}),45);
    this.flares.count=0; this.flares.frustumCulled=false;
    scene.add(this.flares);
    this.sparks=[];
  }
  setDetail(detail,targets) {
    this.clearPreview();
    this.detail=detail;
    this.changed=true;
    this.panelTets=preparePanel(detail).mesh.nTets;
    // Once a metal strike is queued, its reactions and plastic history
    // belong to this frame. Subsequent local dent patches can still change.
    if(!this.frameLoaded && detail!==this.chassis.detail) {
      this.chassis=new Chassis(detail);
      this.bodywork.rebind(this.chassis);
    }
    for(const t of targets) {
      if(t.kind==='ceramic' && t.item?.state==='display') {
        this.china.remesh(detail);
        t.bounds.setFromObject(t.root).expandByScalar(.03);
      } else if(t.kind==='glass' || t.kind==='lamp') {
        (t.shell ?? t.preparedPane)?.remesh(detail);
      }
    }
  }
  get frameLoaded() {
    return this.chassis.world.stepCount>0 || this.chassis.supports.size>0;
  }
  // A staged pane stays detached. Only reuse its graded mesh when the
  // blow lands at the prepared point. Hits elsewhere retain local refinement.
  preparePane({target,hit}) {
    if(target.shell || !['glass','lamp'].includes(target.kind)) return;
    if(!target.preparedPane) target.preparedPane=new Shell(target,hit.point,this.detail);
    return target.preparedPane;
  }
  pane(target,hit) {
    if(target.shell) return target.shell;
    const prepared=target.preparedPane;
    target.preparedPane=null;
    return prepared && prepared.focus.distanceToSquared(hit.point)<.0004 ?
      prepared : new Shell(target,hit.point,this.detail);
  }
  setView(mode) {
    this.clearPreview();
    this.mode=mode;
    this.china.setView(mode);
    this.bodywork.setView(mode);
    for(const impact of this.impacts.values()) if(impact!==this.china && !(impact instanceof MetalImpact)) setView(impact,mode);
  }
  clearPreview() {
    if(this.propPreview) inspectProp(this.propPreview,'material');
    this.propPreview=null;
    this.aiming=null;
  }
  // Prepare the actual curved mesh under the sight when inspecting intact
  // glass. The first impact reuses these nodes and starts from zero stress.
  inspect(focus) {
    if(this.mode==='material' || !focus?.near) {
      this.clearPreview();
      return;
    }
    const {target,hit}=focus;
    if((this.propPreview && this.propPreview.target!==target) ||
        (this.aiming && this.aiming.shell!==target.shell)) this.clearPreview();
    if(target.item && target.kind!=='ceramic' && target.item.state==='display') {
      if(!this.propPreview) {
        this.propPreview=previewProp(target);
        if(this.propPreview) inspectProp(this.propPreview,this.mode);
      }
      return;
    }
    if(target.kind!=='glass' && target.kind!=='lamp') return;
    if(!target.shell) {
      target.shell=this.pane(target,hit);
      this.impacts.set(target,target.shell);
      target.shell.setView(this.mode);
    }
    // Recenter the adaptive mesh when the player settles on a new spot.
    // Avoid rebuilding at camera frame rate during a pan.
    const shell=target.shell;
    if(target.root.userData.focusRadius && !shell.solving && !shell.stats.steps &&
        shell.focus.distanceToSquared(hit.point)>.0004) {
      if(!this.aiming || this.aiming.point.distanceToSquared(hit.point)>.0001)
        this.aiming={shell,point:hit.point,delay:.12};
    } else this.aiming=null;
  }
  hit(target,hit,dir) {
    this.clearPreview();
    const start=performance.now();
    const {root,kind,item}=target;
    const normal=hit.tool?.normal.clone() ??
      hit.face.normal.clone().applyNormalMatrix(new T.Matrix3().getNormalMatrix(hit.object.matrixWorld));
    if(normal.dot(dir)>0) normal.negate();
    let impact;
    if(kind==='tire') {
      deflate(root);
      target.bounds.setFromObject(root).expandByScalar(.03);
      this.last=null;
      return;
    }
    if(kind==='glass' || kind==='lamp' || kind==='ceramic') {
      impact=kind==='ceramic'?this.china:this.pane(target,hit);
      target.shell=impact;
      impact.strike(hit,normal);
    } else if(item) {
      impact=new PropImpact(target,hit,normal,this.detail);
    } else {
      impact=new MetalImpact(target,hit,normal,this.chassis,this.detail);
      this.active.add(this.chassis);
      for(let i=0;i<5;i++) {
        const speed=new V(jitter(),jitter(),jitter()).addScaledVector(normal,1.12).multiplyScalar(1.35);
        this.sparks.push({p:hit.point.clone(),speed,age:0,life:noise()*.06+.055});
      }
    }
    impact.target=target;
    this.last=impact;
    this.impacts.set(target,impact);
    this.active.delete(impact);
    this.active.add(impact);
    if(impact instanceof Shell) {
      if(impact.sim.viewMode!==this.mode) impact.setView(this.mode);
    } else if(!(impact instanceof MetalImpact)) setView(impact,this.mode);
    this.setupMs=(this.setupMs??0)+performance.now()-start;
    return impact;
  }
  step(dt) {
    if(this.aiming && dt>0 && (this.aiming.delay-=dt)<=0) {
      const {shell,point}=this.aiming;
      this.aiming=null;
      const start=performance.now();
      shell.remesh(this.detail,point);
      this.setupMs=(this.setupMs??0)+performance.now()-start;
    }
    // One shared allowance for all ongoing impacts, including debris.
    // Newest first so a window responds even while other shards settle.
    // Include any uncached hit setup in this frame's allowance.
    const deadline=performance.now()+5.5-(this.setupMs??0);
    this.setupMs=0;
    const queue=Array.from(this.active).reverse();
    const elapsed=this.mode==='material'?dt:dt*.2;
    this.changed=false;
    let updateCar=false;
    for(let i=0;i<queue.length;i++) {
      const impact=queue[i];
      const left=deadline-performance.now();
      if(left<=0) break;
      const budget=Math.max(.25,left/(queue.length-i));
      const wasSolving=impact.solving;
      const busy=impact.step(budget,elapsed);
      if(impact instanceof PropImpact && this.mode!=='material') inspectProp(impact,this.mode);
      if(impact instanceof MetalImpact || impact===this.chassis) updateCar=true;
      if(wasSolving) this.changed=true;
      if(!busy && impact===this.chassis) this.shadowDirty=true;
      if(!busy) this.active.delete(impact);
    }
    if(updateCar && dt>0) {
      this.bodywork.update(false,!this.active.has(this.chassis));
      this.changed=true;
    }
    let n=0;
    for(const s of this.sparks) {
      s.age+=dt;if(s.age>=s.life || n>=45) continue;
      s.speed.y-=9.81*dt;s.p.addScaledVector(s.speed,dt);
      matrix.lookAt(s.p,tmp.copy(s.p).add(s.speed),up);
      matrix.scale(axis.set(.003,.003,.035*(1-s.age/s.life))).setPosition(s.p);
      this.flares.setMatrixAt(n,matrix);
      this.sparks[n++]=s;
    }
    this.flares.count=this.sparks.length=n;
    if(n) this.flares.instanceMatrix.needsUpdate=true;
  }
}
