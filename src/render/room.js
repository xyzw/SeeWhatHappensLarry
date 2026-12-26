import * as T from 'three';
import { Engine } from '../engine.js';
import { ROOM } from '../sim/layout.js';
import { roomAim } from '../sim/room.js';
import { getMaterial } from '../sim/materials.js';
import { materials } from '../ui/materials.js';
import { WalkControls } from '../ui/walk.js';
import { icon } from '../ui/icons.js';
import { gallery } from './gallery.js';
import { Plate } from './plate.js';
import { ballMaterial, Grip } from './throw.js';

const $=id=>document.getElementById(id);

export class RoomView {
  constructor(view,exit) {
    this.renderer=view.renderer;
    this.canvas=view.canvas;
    this.camera=new T.PerspectiveCamera(61,1,.018,30);
    this.scene=new T.Scene();
    gallery(this.scene,view.environment,ROOM);
    this.ballGeometry=new T.SphereGeometry(1,32,24);
    this.ballMaterial=ballMaterial();
    this.grip=new Grip(view.environment,this.ballMaterial);
    this.balls=new Map();
    this.exhibits=ROOM.stands.map(s=>{
      const mount=new T.Group();
      mount.position.set(s.x,s.y,s.z);
      mount.rotation.y=s.yaw;
      mount.visible=false;
      this.scene.add(mount);
      return {mount,plate:new Plate(mount,getMaterial(s.key))};
    });
    this.controls=new WalkControls(this.canvas,this.camera,ROOM,{
      throwBall:()=>this.throwBall(), reset:()=>this.reset(),
      lockChanged:locked=>{ $('lookHint').textContent=locked?'Look':'Drag to look'; },
    });
    this.abort=new AbortController();
    const on=(target,name,fn)=>target.addEventListener(name,fn,{signal:this.abort.signal});
    on($('roomExit'),'click',exit);
    on($('roomReset'),'click',()=>this.reset());
    on($('roomThrow'),'click',()=>this.throwBall());
    const buttons=[...$('roomSpeed').children];
    this.speed=14;
    const setSpeed=b=>{
      buttons.forEach(item=>item.setAttribute('aria-pressed',item===b));
      this.speed=Number(b.dataset.speed);
    };
    setSpeed(buttons[1]);
    for(const b of buttons) on(b,'click',()=>setSpeed(b));
    on(window,'keydown',e=>{
      if(e.ctrlKey || e.metaKey || e.altKey || $('guide').open) return;
      const b=buttons[Number(e.key)-1];
      if(b) setSpeed(b);
    });
    const stick=$('roomStick');
    let pointer=null;
    const steer=e=>{
      if(e.pointerId!==pointer) return;
      const r=stick.getBoundingClientRect();
      const x=e.clientX-r.left-r.width/2,z=e.clientY-r.top-r.height/2;
      const size=Math.max(33,Math.hypot(x,z));
      this.controls.moveX=x/size;
      this.controls.moveZ=-z/size;
      stick.firstElementChild.style.transform='translate('+33*x/size+'px,'+33*z/size+'px)';
    };
    on(stick,'pointerdown',e=>{
      if(pointer!==null) return;
      pointer=e.pointerId;
      stick.setPointerCapture(pointer);
      steer(e);
    });
    on(stick,'pointermove',steer);
    on(stick,'lostpointercapture',e=>{
      if(e.pointerId!==pointer) return;
      pointer=null;
      this.controls.moveX=this.controls.moveZ=0;
      stick.firstElementChild.style.transform='';
    });
    this.engine=new Engine(frame=>this.receive(frame),e=>this.error(e));
    this.resize();
    this.observer=new ResizeObserver(()=>this.resize());
    this.observer.observe(this.canvas);
    this.reset();
  }

  resize() {
    const {clientWidth:w,clientHeight:h}=this.canvas;
    if(!w || !h) return;
    this.renderer.setPixelRatio(Math.min(devicePixelRatio,1.6));
    this.renderer.setSize(w,h,false);
    this.renderer.setViewport(0,0,w,h);
    this.renderer.setScissorTest(false);
    this.camera.aspect=w/h;
    this.camera.updateProjectionMatrix();
    this.dirty=true;
  }

  error(e) {
    this.ready=this.busy=false;
    this.controls.release();
    $('status').textContent='Error';
    $('error').textContent=e.message;
    $('error').hidden=false;
    console.error(e);
  }

  reset() {
    this.ready=this.busy=false;
    this.controls.reset();
    this.lastThrow=-Infinity;
    this.start=this.frames=this.backlog=this.hits=0;
    $('error').hidden=true;
    $('status').textContent='Loading';
    $('fps').textContent='— FPS';
    $('roomFocus').hidden=true;
    $('roomThrow').disabled=true;
    this.engine.reset({room:true});
  }

  receive(frame) {
    this.busy=frame.busy;
    let hits=0, pieces=0;
    this.exhibits.forEach((exhibit,i)=>{
      const f=frame.targets[i];
      if(f) {
        if(f.topo) exhibit.topo=f.topo;
        exhibit.pos=f.pos;
        exhibit.stats=f.stats;
        exhibit.plate.update(f);
        exhibit.mount.visible=true;
      }
      const s=exhibit.stats;
      hits+=s.impulse.hits;
      pieces+=s.anchored+s.pieces+s.rigid;
    });
    if(this.hits<hits) {
      const cross=$('reticle');
      cross.classList.remove('impact');
      requestAnimationFrame(()=>cross.classList.add('impact'));
    }
    if(this.hits!==hits || !this.ready) {
      this.hits=hits;
      $('roomHits').textContent=this.exhibits.filter(e=>e.stats.impulse.hits).length+' / '+this.exhibits.length;
      $('roomPieces').textContent=pieces;
    }
    if(!this.ready || this.shots!==frame.shots) {
      this.shots=frame.shots;
      $('roomShots').textContent=this.shots;
    }
    const first=frame.balls[0]?.id;
    for(const [id,mesh] of this.balls) if(!first || id<first) {
      this.scene.remove(mesh);
      this.balls.delete(id);
    }
    for(const b of frame.balls) {
      let mesh=this.balls.get(b.id);
      if(!mesh) {
        mesh=new T.Mesh(this.ballGeometry,this.ballMaterial);
        mesh.scale.setScalar(b.radius);
        mesh.castShadow=true;
        this.balls.set(b.id,mesh);
        this.scene.add(mesh);
      } else {
        mesh.rotation.x+=(b.pos[2]-mesh.position.z)/b.radius;
        mesh.rotation.z-=(b.pos[0]-mesh.position.x)/b.radius;
      }
      mesh.position.fromArray(b.pos);
    }
    if(!this.ready) {
      this.ready=true;
      $('status').textContent='Live';
      $('status').style.setProperty('--lamp','#7cdda5');
      $('roomThrow').disabled=false;
    }
    this.dirty=this.shadowDirty=true;
  }

  aim() {
    const camera=this.camera;
    const p=camera.position.toArray(), dir=camera.getWorldDirection(new T.Vector3()).toArray();
    return roomAim(p,dir,this.exhibits);
  }

  focus() {
    const {index,distance}=this.aim();
    $('roomFocus').hidden=index<0;
    $('reticle').classList.toggle('onTarget',index>=0);
    if(index<0) return;
    if(this.index!==index) {
      this.index=index;
      const s=ROOM.stands[index];
      $('roomIcon').innerHTML=icon(s.shape);
      $('roomName').textContent=materials[s.key]+' '+s.shape;
    }
    const label=distance.toFixed(1)+' m';
    if($('roomDistance').textContent!==label) $('roomDistance').textContent=label;
  }

  throwBall() {
    const now=performance.now();
    if(!this.ready || $('guide').open || now-this.lastThrow<330) return;
    const aim=this.aim().point;
    const origin=new T.Vector3(.079*Math.min(1,this.camera.aspect),-.06,-.13)
      .applyQuaternion(this.camera.quaternion).add(this.camera.position).toArray();
    this.lastThrow=now;
    this.engine.shoot({origin,aim,speed:this.speed});
  }

  update(now,dt) {
    if($('guide').open || document.hidden) return;
    const moved=this.controls.update(dt);
    if(!this.ready) return;
    if(this.busy) {
      this.backlog=Math.min(.1,this.backlog+dt);
      if(!this.engine.pending) {
        this.engine.advance(this.backlog,this.engine.worker?14:6);
        this.backlog=0;
      }
    } else this.backlog=0;
    const elapsed=(now-this.lastThrow)/1000;
    if(!(moved || this.dirty || elapsed<.45)) {
      this.start=0;
      return;
    }
    if(!this.start) { this.start=now; this.frames=0; }
    if(now-this.start>600) {
      $('fps').textContent=Math.round(this.frames*1000/(now-this.start))+' FPS';
      this.frames=0; this.start=now;
    }
    this.frames++;
    this.focus();
    this.dirty=false;
    const r=this.renderer;
    r.shadowMap.autoUpdate=false;
    r.shadowMap.needsUpdate=this.shadowDirty;
    this.shadowDirty=false;
    r.render(this.scene,this.camera);
    if(!matchMedia('(pointer:coarse), (max-width:775px)').matches)
      this.grip.draw(r,this.camera.aspect,dt,Math.hypot(this.controls.vx,this.controls.vz),elapsed);
    r.shadowMap.autoUpdate=true;
  }

  dispose() {
    this.observer.disconnect();
    this.abort.abort();
    this.controls.dispose();
    this.engine.dispose();
    const mats=new Set([this.ballMaterial]), geometry=new Set([this.ballGeometry]);
    for(const {plate} of this.exhibits) mats.add(plate.diagnostic);
    for(const scene of [this.scene,this.grip.scene]) scene.traverse(o=>{
      if(o.geometry) geometry.add(o.geometry);
      if(o.material) mats.add(o.material);
      if(o.isInstancedMesh) o.dispose();
      o.shadow?.dispose();
    });
    for(const g of geometry) g.dispose();
    for(const m of mats) { m.map?.dispose(); m.dispose(); }
    this.renderer.shadowMap.autoUpdate=this.renderer.autoClear=true;
  }
}
