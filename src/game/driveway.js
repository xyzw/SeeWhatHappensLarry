import * as T from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { car } from './car.js';
import { loot } from './loot.js';
import { street } from './street.js';
import { Damage } from './damage.js';
import { Crowbar } from './bar.js';

const REACH=2.32, Z=-4.42;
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
  constructor(canvas,job) {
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
    this.layout={stands,width:16,depth:11.8,centerZ:-.4,
      spawn:{x:1.92,y:1.60,z:1.68,pitch:-.26,yaw:.82}};
    this.targets=car(scene);
    this.damage=new Damage(scene);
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
        spent:!t.shell && t.hits>=(t.kind==='metal'?3:1)};
    }
    return this.focus;
  }
  render(play,controls,elapsed,dt) {
    const {renderer,camera,bar,damage}=this;
    if(play) {
      const unsettled=damage.active.size;
      damage.step(dt);
      if(unsettled!==damage.active.size) renderer.shadowMap.needsUpdate=true;
    }
    renderer.render(this.scene,camera);
    if(play) bar.draw(renderer,camera.aspect,Math.hypot(controls.vx,controls.vz),elapsed,dt);
  }
}
