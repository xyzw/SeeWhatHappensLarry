import * as T from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { car } from './car.js';
import { loot } from './loot.js';
import { street } from './street.js';
import { Damage } from './damage.js';
import { warmFracture } from './shell.js';
import { prepareProp } from './props.js';
import { Crowbar } from './bar.js';
import { REACH } from './swing.js';
import { firstContact, swingPath } from './contact.js';

const PICKUP_REACH=2.32, Z=-4.42;
const spent=t=>!t.shell && t.hits>=(t.kind==='metal'?3:1);
const places={
  stereo:[-3.28,.86,.11], camera:[-2.39,.86,-.14], vase:[-1.66,.86,0], trophy:[-.89,.86,.09],
  guitar:[.07,0,-.19], amp:[1.16,.86,.11], tv:[2.48,.86,-.16]
};

function tables(scene,stands) {
  const leg=new T.MeshStandardMaterial({color:0x414556,metalness:.58});
  const oak=new T.MeshStandardMaterial({color:0xb06540,roughness:.64});
  const lip=new T.MeshStandardMaterial({color:0x82442f,roughness:.67});
  function plank(x,y,z,w,h,d,mat) {
    const m=new T.Mesh(new T.BoxGeometry(w,h,d),mat);
    m.position.set(x,y,z);
    m.castShadow=m.receiveShadow=true;
    scene.add(m);
    return m;
  }
  const tops=[];
  for(const [x,hx] of [[-2.1,1.65],[1.9,1.36]]) {
    stands.push({x,z:Z,hx,hz:.386});
    tops.push(plank(x,.824,Z,2*hx,.072,.772,oak));
    plank(x,.753,Z,2*hx-.15,.07,.651,lip);
    for(const sign of [-1,1]) {
      const end=x+sign*(hx-.24);
      for(const offset of [-.25,.25]) plank(end,.38,Z+offset,.056,.76,.056,leg);
      plank(end,.216,Z,.056,.04,.51,leg);
    }
  }
  return tops;
}

export class Driveway {
  constructor(canvas,job,detail) {
    const renderer=this.renderer=new T.WebGLRenderer({canvas,antialias:true,powerPreference:'high-performance'});
    renderer.shadowMap.enabled=true;
    renderer.shadowMap.type=T.PCFShadowMap;
    renderer.shadowMap.autoUpdate=false;
    renderer.shadowMap.needsUpdate=true;
    const pmrem=new T.PMREMGenerator(renderer),room=new RoomEnvironment();
    const env=pmrem.fromScene(room,.04).texture;
    room.dispose();pmrem.dispose();
    this.camera=new T.PerspectiveCamera(63,1,.038,120);
    const scene=this.scene=new T.Scene();
    const stands=street(scene,env);
    stands.push({x:0,z:0,hx:2.3,hz:.965});
    // Keep the opening windshield patch under the sight at 1.50 m.
    this.layout={stands,width:16,depth:11.8,centerZ:-.4,
      spawn:{x:1.2329,y:1.60,z:1.30387,pitch:-.3881,yaw:.68}};
    this.targets=car(scene);
    this.damage=new Damage(scene,this.targets,detail);
    this.bar=new Crowbar(env);
    this.blockers=tables(scene,stands);
    // The dashboard and seats still obstruct a swing through broken glass.
    const interior=scene.getObjectByName('Interior');
    this.blockers.push(...interior.children);
    this.guitar={x:places.guitar[0],z:Z,hx:.2,hz:.13};
    stands.push(this.guitar);
    for(const item of job.stock) {
      const root=item.id==='vase'?this.damage.china.root:loot(item.id);
      const [x,y,yaw]=places[item.id];
      root.position.set(x,y,Z); root.rotation.y=yaw;
      scene.add(root);
      this.targets.push({root,item,name:item.name,kind:item.kind});
    }
    scene.updateMatrixWorld(true);
    for(const t of this.targets) {
      t.hits=0;
      t.bounds=new T.Box3().setFromObject(t.root).expandByScalar(.03);
      t.meshes=[];
      t.root.traverseVisible(o=>{ if(o.isMesh) t.meshes.push(o); });
    }
    this.cast=new T.Raycaster();
    this.cast.far=8;
    this.focus=null;
    this.direction=new T.Vector3();
  }

  async prepare() {
    // Prepare the opening shot from the actual player pose, independently
    // of the title camera. Keep it detached and the pawn inventory intact.
    const {renderer,camera,scene,bar,targets,damage}=this;
    const s=this.layout.spawn;
    const origin=new T.Vector3(s.x,s.y,s.z);
    const direction=new T.Vector3(0,0,-1).applyEuler(new T.Euler(s.pitch,s.yaw,0,'YXZ'));
    const ray=new T.Raycaster(origin,direction,0,REACH);
    const target=targets.find(t=>t.kind==='glass' && ray.ray.intersectsBox(t.bounds));
    const hit=target && ray.intersectObjects(target.meshes,false)[0];
    if(hit) this.opening={target,point:hit.point.clone()};
    const pane=hit && damage.preparePane({target,hit});
    const shaders=[renderer.compileAsync(scene,camera),renderer.compileAsync(bar.scene,bar.cam)];
    if(pane) {
      shaders.push(renderer.compileAsync(pane.surface,camera,scene));
      const diagnostic=new T.Mesh(pane.plate.skin.geometry,pane.plate.diagnostic);
      shaders.push(renderer.compileAsync(diagnostic,camera,scene));
    }
    warmFracture();
    this.prepareProps(true);
    await Promise.all(shaders);
  }

  setDetail(detail) {
    if(this.damage.detail===detail) return;
    this.damage.setDetail(detail,this.targets);
    this.prepareProps(false);
    this.renderer.shadowMap.needsUpdate=true;
  }

  prepareProps(loading) {
    // Initialize the small volumes while the GPU compiles. Break up the
    // more expensive clipping into idle slices. A hit can take over at any
    // point without waiting for this background work to finish.
    const queue=this.propQueue=[];
    for(const t of this.targets) {
      if(t.item?.state!=='display' || t.kind==='ceramic') continue;
      const work=prepareProp(t,this.damage.detail);
      work.next();
      if(loading) work.next();
      queue.push({t,work});
    }
    const schedule=window.requestIdleCallback?.bind(window) ?? (fn=>setTimeout(fn,16));
    const advance=deadline=>{
      if(queue!==this.propQueue) return;
      const allowance=Math.min(3,deadline?.timeRemaining() ?? 2);
      const stop=performance.now()+allowance;
      while(queue.length && performance.now()<stop) {
        const {t,work}=queue[0];
        if(t.item.state!=='display' || work.next().done) queue.shift();
      }
      if(queue.length) schedule(advance);
    };
    schedule(advance);
  }

  resize(title) {
    const w=innerWidth,h=innerHeight,aspect=w/h,c=this.camera;
    this.renderer.setPixelRatio(Math.min(devicePixelRatio,1.75,Math.sqrt(2650000/(w*h))));
    this.renderer.setSize(w,h,false);
    c.aspect=aspect;
    c.clearViewOffset();
    if(title) {
      const portrait=aspect<=1;
      const d=portrait?4.8/aspect:5.42*1.6/Math.min(1.85,aspect);
      c.fov=portrait?55:51;
      c.position.set(.74*d,1.34,.673*d);
      c.lookAt(0,.79,0);
      c.setViewOffset(w,h,portrait ? .1*aspect*w : -.143*w,portrait?-.041*h:-.072*h,w,h);
    } else c.fov=63;
    c.updateProjectionMatrix();
  }

  refreshObstacles() {
    if(this.guitar && this.targets.find(t=>t.item?.id==='guitar').item.state!=='display') {
      const {stands}=this.layout;
      stands.splice(stands.indexOf(this.guitar),1);
      this.guitar=null;
    }
  }
  aim() {
    const {camera,cast,direction}=this;
    camera.getWorldDirection(direction);
    cast.set(camera.position,direction);
    const blocked=cast.intersectObjects(this.blockers,false)[0];
    let nearest=blocked?.distance??Infinity;
    this.focus=null;
    for(const t of this.targets) {
      if(!t.root.visible || (t.item && t.item.state!=='display' && !t.shell) || !cast.ray.intersectsBox(t.bounds)) continue;
      const intersections=cast.intersectObjects(t.meshes,false);
      const hit=t.shell ? intersections.find(h=>t.shell.attached(h)) : intersections[0];
      if(!hit || hit.distance>=nearest) continue;
      nearest=hit.distance;
      this.focus={target:t,hit,near:hit.distance<=REACH,
        canTake:t.item?.state==='display' && hit.distance<=PICKUP_REACH,spent:spent(t)};
    }
    return this.focus;
  }
  beginSwing() {
    const {camera,bar}=this;
    const distance=this.aim()?.hit.distance ?? REACH;
    bar.swing.begin(distance,Math.asin(-this.direction.y));
    this.previous={time:0,position:camera.position.clone(),quaternion:camera.quaternion.clone()};
  }
  sweepSwing(elapsed) {
    const {previous,camera,bar}=this;
    if(!previous || bar.swing.stopped) return null;
    const path=swingPath(bar.swing,previous.time,elapsed,previous,camera);
    const strike=firstContact(path,this.targets,this.blockers);
    if(strike) {
      bar.swing.stop(strike,elapsed,previous,camera);
      if(strike.target) strike.spent=spent(strike.target);
    }
    previous.position.copy(camera.position);
    previous.quaternion.copy(camera.quaternion);
    previous.time=elapsed;
    return strike;
  }
  render(play,controls,elapsed,dt) {
    const {renderer,camera,bar,damage}=this;
    if(play) {
      damage.step(dt);
      if(damage.shadowDirty) {
        renderer.shadowMap.needsUpdate=true;
        damage.shadowDirty=false;
      }
    }
    renderer.render(this.scene,camera);
    if(play) bar.draw(renderer,camera.aspect,Math.hypot(controls.vx,controls.vz),elapsed,dt);
  }
}
