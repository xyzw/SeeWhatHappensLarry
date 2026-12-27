import * as T from '../../vendor/three/three.module.js';
import { getMaterial } from '../sim/materials.js';
import { LaneSim } from '../sim/lane.js';
import { Plate } from '../render/plate.js';
import { glassMesh } from './glazing.js';
import { DEFAULT_DETAIL, DETAILS } from './detail.js';
import { strikeNodes, localContact, finishFEM, advanceDebris, debris } from './impulse.js';

// The high-frequency event takes a few milliseconds of simulation time.
// Display it over several frames, then carry separated pieces at real speed.
const burst=.0045;
const fragments={...debris,maintainInterval:16};

function display(sim,plate) {
  plate.update(sim.frame());
  plate.mesh.visible=sim.viewMode==='stress';
  // Raycasting uses Three's cached bounds, which change after every split.
  for(const mesh of [plate.skin,plate.rim]) {
    mesh.geometry.boundingSphere=null;
    mesh.geometry.boundingBox=null;
  }
}

// Exercise the same force, fracture and rigid handoff code during loading
// on a small independent specimen. No game objects or random state change.
export function warmFracture() {
  const sim=new LaneSim({wall:{width:.38,height:.24,h:.036,thickness:.014},
    material:getMaterial('glass'),fragments});
  strikeNodes(sim,new T.Vector3(0,.14,.007),new T.Vector3(0,0,-1),.09);
  sim.advance(.002,Infinity);
  finishFEM(sim);
  sim.advance(.012,Infinity);
  sim.frame();
}

export class Shell {
  constructor(target,point,detail=DEFAULT_DETAIL) {
    this.root=target?.root ?? new T.Group();
    this.target=target;
    const kind=this.kind=target?.kind ?? 'ceramic';
    const vase=kind==='ceramic', lamp=kind==='lamp';
    const material=this.material=getMaterial(vase?'ceramic':'glass');
    // The stiff little light covers retain the full glass strength.
    if(!lamp) material.toughness*=vase ? .62 : .6;
    const surface=this.surface=new T.Group();
    if(!vase) {
      // The new surface follows the same curved boundaries as the car.
      // Keep the rim in place so the player can hit it again.
      this.original=target.meshes ?? this.root.children.slice();
    } else this.root.add(surface);
    const plate=this.plate=new Plate(surface,material);
    plate.mesh.material.opacity=.52;
    plate.mesh.material.depthWrite=false;
    if(!vase) {
      plate.skin.castShadow=plate.rim.castShadow=false;
      const tint=lamp?(target.name.includes('tail')?0xfa4035:0xffb54c):0x4c7189;
      plate.finishes[0].dispose();
      plate.finishes[0]=new T.MeshStandardMaterial({color:tint,metalness:.42,roughness:.145,
        transparent:true,opacity:lamp ? .85 : .65,side:T.FrontSide,envMapIntensity:1.5});
      this.contactFaces=[plate.skin,plate.rim];
    }
    this.stats={tets:0,steps:0,splits:0,pieces:1};
    this.solving=false;
    this.remesh(detail,point);
    surface.updateWorldMatrix(true,true);
  }
  // Keep the same scene objects and raycast targets when changing detail.
  // A pending impulse already owns the mesh, even before its first step.
  remesh(detail,point=this.focus) {
    if(this.solving || this.stats.steps) return;
    const vase=this.kind==='ceramic';
    const config=vase ? {wall:{shape:'vase',h:.032*DETAILS[detail].spacing,thickness:.014,seed:133},world:{groundY:-.86}}
      : glassMesh(this.target,point,detail);
    const sim=new LaneSim({...config,material:this.material,fragments});
    sim.viewMode=this.sim?.viewMode ?? 'material';
    if(vase) sim.fragments.pedestalHalf=.386;
    else this.focus=point.clone();
    this.detail=detail;
    this.sim=sim;
    this.radius=vase ? .078 : Math.min(.095,1.1*config.spacing);
    this.stats.tets=sim.world.nTets;
    display(sim,this.plate);
  }
  setView(mode) {
    if(this.original) {
      if(!this.surface.parent) this.root.add(this.surface);
      const show=this.solving || this.stats.steps>0 || mode!=='material';
      for(const child of this.original) child.visible=!show;
      this.surface.visible=show;
      // Keep the first hit point and face normal independent of the view.
      this.target.meshes=(this.solving || this.stats.steps) ? this.contactFaces : this.original;
    }
    this.sim.viewMode=mode;
    display(this.sim,this.plate);
  }
  // Ignore airborne debris. Attached edges remain hittable, except the
  // last narrow strips made entirely of nodes bonded to the frame.
  attached(hit) {
    const {sim}=this;
    if(this.solving || !this.stats.steps) return true;
    const n=hit.face.a,fr=sim.fragments;
    const body=fr.rigids[fr.nodeRigid[n]];
    return body?.fixed && body.nodes.some(i=>!sim.world.clamped[i]);
  }
  strike(hit,normal) {
    const {root,plate}=this;
    const p=root.worldToLocal(hit.point.clone());
    const inward=normal.clone().negate().transformDirection(root.matrixWorld.clone().invert());
    const first=this.stats.steps===0;
    // The sight may have moved since the player entered the stress view.
    // Recenter only at contact, never while aiming or after any damage.
    if(first && !this.solving && root.userData.focusRadius &&
        this.focus.distanceToSquared(hit.point)>.0004) {
      this.remesh(this.detail,hit.point);
    }
    const {sim}=this;
    const body=first ? undefined : sim.fragments.rigids[sim.fragments.nodeRigid[hit.face.a]];
    strikeNodes(sim,p,inward,this.radius,body,localContact(root,hit));
    this.solving=true;
    if(this.original) this.setView(sim.viewMode);
    this.stop=sim.time+burst;
    this.until=this.stop+5;
    plate.skin.castShadow=plate.rim.castShadow=false;
  }
  step(budget,dt) {
    if(dt<=0 || budget<=0) return true;
    const {sim,plate,stats}=this;
    if(this.solving) {
      const target=Math.min(this.stop,sim.time+dt*.032);
      const steps=sim.advance(target,budget);
      stats.steps+=steps;
      stats.splits=sim.world.stats.splits;
      if(sim.time>=this.stop || !sim.world.nActiveTets) {
        finishFEM(sim);
        this.debrisTime=sim.time;
        this.solving=false;
      }
    } else advanceDebris(this,dt,budget);
    stats.pieces=sim.fragments.nRigid+sim.fragments.nStatic+sim.fragments.nPieces;
    display(sim,plate);
    return this.solving || (sim.time<this.until && sim.busy());
  }
}

// The six detailed valuables follow their own volumetric cage. When
// inspecting a strike, show the very same tetrahedra that drive the skin.
export function inspectProp(impact,mode) {
  const {sim,target,skins}=impact;
  sim.viewMode=mode;
  if(!impact.overlay && mode!=='material') {
    const group=impact.overlay=new T.Group();
    // Picking always uses the original detailed skin, including on a
    // recursive raycast against the entire model.
    group.raycast=()=>false;
    impact.plate=new Plate(group,sim.cfg.material);
    impact.plate.skin.castShadow=impact.plate.rim.castShadow=false;
  }
  if(!impact.overlay) return;
  const diagnostic=mode!=='material';
  for(const skin of skins) skin.visible=!diagnostic;
  impact.overlay.visible=diagnostic;
  if(diagnostic) {
    if(!impact.overlay.parent) target.root.add(impact.overlay);
    display(sim,impact.plate);
  } else impact.overlay.removeFromParent();
}
