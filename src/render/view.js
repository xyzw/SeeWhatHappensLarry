import * as T from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { Plate } from './plate.js';
import { studio, Projectiles } from './studio.js';
import { surfacePoint, frontDepth } from '../sim/targets.js';

const angles = {
  perspective: [.70,.26], front:[0,0], side:[Math.PI/2,0], back:[Math.PI,0], top:[0,Math.PI/2-.001],
};

// Keep the launch ball in frame and expose the interiors of low vessels.
const framing = {
  plate:     { pitch:.26, span:.932, y:.29, z:.31 },
  vase:      { pitch:.27, span:.84,  y:.26, z:.265 },
  pot:       { pitch:.4,  span:.72,  y:.18, z:.24 },
  bowl:      { pitch:.51, span:.69,  y:.15, z:.22 },
  sculpture: { pitch:.23, span:.82,  y:.25, z:.24 },
};

function release(lane) {
  const mats = new Set([...lane.plate.finishes,lane.plate.diagnostic]);
  lane.scene.traverse(object => {
    object.geometry?.dispose();
    object.shadow?.dispose();
    if (object.material) mats.add(object.material);
  });
  for (const mat of mats) {
    mat.map?.dispose();
    mat.dispose();
  }
}

export class View {
  constructor(canvas, axis, onAim, onOrbit) {
    this.canvas = canvas;
    this.axis = axis;
    this.renderer = new T.WebGLRenderer({canvas,antialias:true,powerPreference:'high-performance'});
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = T.PCFShadowMap;
    const room = new RoomEnvironment();
    const pmrem = new T.PMREMGenerator(this.renderer);
    this.environment = pmrem.fromScene(room,.035).texture;
    room.dispose();
    pmrem.dispose();
    this.camera = new T.PerspectiveCamera(23,1,.01,220);
    this.camera.position.set(1,.7,1);
    this.controls = new OrbitControls(this.camera,canvas);
    this.controls.minDistance = .25;
    this.controls.maxDistance = 25;
    this.controls.maxPolarAngle = Math.PI/2;
    this.controls.rotateSpeed = .65;
    this.controls.zoomSpeed = .85;
    this.controls.addEventListener('change',() => {
      this.dirty = true;
      if (!this.fitting) {
        this.followDrop=false;
        this.angle='perspective';
        onOrbit();
      }
    });
    this.lanes = [];
    this.grid = true;
    this.mesh = false;
    this.angle = 'perspective';
    this.ray = new T.Raycaster();
    this.plane = new T.Plane(new T.Vector3(0,0,1),0);
    let down;
    canvas.addEventListener('pointerdown',e => {
      down = !this.dropping && e.isPrimary && e.button === 0 ? [e.clientX,e.clientY] : null;
    });
    canvas.addEventListener('pointermove',e => {
      if (down && Math.hypot(e.clientX-down[0], e.clientY-down[1])>4) down=null;
      canvas.classList.toggle('aim',Boolean(this.pick(e)));
    });
    canvas.addEventListener('pointerup',e => {
      if (!down) return;
      down=null;
      const hit = this.pick(e);
      if (hit) onAim(hit.x,hit.y,hit.lane);
    });
    canvas.addEventListener('pointercancel',() => {down=null;});
    new ResizeObserver(() => this.resize()).observe(canvas);
  }

  reset(configs) {
    const resize = configs.length !== this.lanes.length;
    const shape = configs[0].wall.shape ?? 'plate';
    const reframe = this.shape !== shape || this.dropping !== !!configs[0].drop;
    this.dropping = this.followDrop = !!configs[0].drop;
    this.dropInfo = null;
    this.canvas.classList.remove('aim');
    const markers=document.getElementById('measurements');
    markers.replaceChildren();
    this.shape = shape;
    this.lanes.forEach(release);
    this.lanes = configs.map(({material,wall,drop}) => {
      const {scene,floor,updateDrop} = studio(this.environment,wall.thickness,material.look.kind === 'glass',wall,drop);
      const plate = new Plate(scene,material);
      floor.material.uniforms.grid.value = this.grid;
      plate.mesh.visible = this.mesh;
      let marker;
      if (drop) {
        marker=document.createElement('div');
        marker.className='clearance';
        marker.hidden=true;
        const value=document.createElement('span');
        value.textContent=drop.height.toFixed(1)+' m';
        marker.append(value);
        markers.append(marker);
      }
      return {scene,floor,plate,balls:drop?null:new Projectiles(scene,floor),updateDrop,marker};
    });
    this.plane.constant=-configs[0].wall.thickness/2;
    if (resize) this.resize();
    else if (reframe) this.fit(this.angle);
    this.dirty=true;
  }

  resize() {
    if (this.suspended) return;
    const {clientWidth:w,clientHeight:h} = this.canvas;
    if (!w || !h || !this.lanes.length) return;
    this.renderer.setPixelRatio(Math.min(devicePixelRatio,2));
    this.renderer.setSize(w,h,false);
    this.camera.aspect = w / this.lanes.length / h;
    this.camera.updateProjectionMatrix();
    this.fit(this.angle);
  }

  fit(angle) {
    this.angle=angle;
    if (this.dropping) {
      this.followDrop=true;
      if (this.dropInfo) this.fitDrop();
      return;
    }
    this.fitting=true;
    const [yaw,pitch]=angles[angle], profile=framing[this.shape];
    const pair = this.lanes.length===2;
    const flat = this.shape==='plate';
    const spanY = angle==='top' ? 1.34 : profile.span*(pair?1.2:1);
    const spanX = angle==='front'||angle==='back' ? .79
      : angle==='side' ? 1.23 : flat ? 1.065 : 1.13;
    const distance = Math.max(spanY,spanX/this.camera.aspect) / (2*Math.tan(this.camera.fov*Math.PI/360));
    this.controls.target.set(0,angle==='top'?0:profile.y,
      angle==='perspective' ? profile.z : angle==='side'||angle==='top' ? (flat ? .355 : .26) : 0);
    this.camera.position.setFromSphericalCoords(distance,Math.PI/2-(angle==='perspective'?profile.pitch:pitch),yaw).add(this.controls.target);
    this.controls.update();
    this.camera.updateMatrixWorld();
    this.fitting=false;
    this.dirty=true;
  }

  fitDrop() {
    const {span,width,depth,height,flightTime}=this.dropInfo;
    const remaining=height*(1-Math.min(1,this.dropTime/flightTime)**2);
    const [yaw,pitch]=angles[this.angle];
    const top=this.angle==='top';
    // Ease the camera to a stop over the last part of the fall. Only the
    // camera eases, the object keeps its full speed until it hits the floor.
    const ease=Math.min(1,remaining/Math.min(height,.32));
    const vertical=span+remaining*ease*(2-ease);
    const wide=Math.max(1.02,1.5*Math.hypot(width,depth));
    const scale=2*Math.tan(this.camera.fov*Math.PI/360);
    const extent=(vertical+.12)*(this.lanes.length===2 ? 1.52 : 1.35);
    const distance=Math.max(top?wide:Math.max(.9,extent),wide/this.camera.aspect)/scale+(top?vertical:0);
    const elevation=this.angle==='perspective' ? .29 : Math.max(.09,pitch);
    this.fitting=true;
    this.controls.target.set(0,top ? 0 : Math.max(.2,vertical*.5),0);
    this.camera.position.setFromSphericalCoords(distance,Math.PI/2-elevation,yaw).add(this.controls.target);
    this.controls.update();
    this.camera.updateMatrixWorld();
    this.fitting=false;
    this.dirty=true;
  }

  drawHeight(width,height) {
    const info=this.dropInfo;
    if (!this.followDrop || info.released || this.angle==='top' || width<220) {
      for (const {marker} of this.lanes) if (!marker.hidden) marker.hidden=true;
      return;
    }
    const upper=new T.Vector3(0,info.height,0).project(this.camera);
    const lower=new T.Vector3(0,0,0).project(this.camera);
    const gap=(upper.y-lower.y)*height/2;
    const offset=Math.min(width/2-71,(.5*Math.hypot(info.width,info.depth)+.08)*gap/info.height);
    this.lanes.forEach(({marker},i)=>{
      marker.hidden=gap<20;
      if (marker.hidden) return;
      marker.style.top=(1-upper.y)*height/2+'px';
      marker.style.left=width*(i+.5)+offset+'px';
      marker.style.height=gap+'px';
    });
  }

  pick(event) {
    if (this.dropping || !this.lanes.length) return null;
    const box=this.canvas.getBoundingClientRect();
    const x=(event.clientX-box.left)*this.lanes.length/box.width;
    const index=Math.floor(x), lane=this.lanes[index], u=x-index;
    if (!lane) return null;
    const v=(event.clientY-box.top)/box.height;
    this.ray.setFromCamera(new T.Vector2(2*u-1,1-2*v),this.camera);
    if (this.shape!=='plate') {
      if (!lane.topo) return null;
      const {origin,direction}=this.ray.ray;
      const hit=surfacePoint(lane.pos,lane.topo,origin,direction);
      return hit && hit.y>=.018 ? {...hit,lane:index} : null;
    }
    const p=this.ray.ray.intersectPlane(this.plane,new T.Vector3());
    return p && Math.abs(p.x)<=.25 && p.y>=.03 && p.y<=.6 ? {x:p.x,y:p.y,lane:index} : null;
  }

  depthAt(index,x,y) {
    const lane=this.lanes[index];
    if (lane?.topo) return frontDepth(lane.pos,lane.topo,x,y);
  }

  toggle(name, on) {
    this[name]=on;
    for(const {plate,floor} of this.lanes){
      if (name==='mesh') plate.mesh.visible=on;
      else floor.material.uniforms.grid.value=on;
    }
    this.dirty=true;
  }

  aim(shot, thickness, initial) {
    for(const lane of this.lanes) lane.balls.aim(shot,thickness,initial);
    this.dirty=true;
  }

  hideAim() {
    for(const lane of this.lanes) lane.balls.preview(false);
    this.dirty=true;
  }

  update(index,frame) {
    const lane=this.lanes[index], {plate,balls}=lane;
    lane.pos=frame.pos;
    if (frame.topo) lane.topo=frame.topo;
    plate.update(frame);
    balls?.update(frame.balls);
    lane.updateDrop?.(frame);
    if (index===0 && frame.stats.drop) {
      const follow=this.followDrop && (!this.dropInfo || this.dropTime<this.dropInfo.flightTime);
      this.dropInfo=frame.stats.drop;
      this.dropTime=frame.time;
      if (follow) this.fitDrop();
    }
    this.dirty=true;
  }

  draw() {
    // Wait for the first worker frames. Compiling a material before its
    // geometry has normals makes Three.js select a flat-shaded shader.
    if (!this.dirty || !this.lanes.length || this.lanes.some(lane=>!lane.topo)) return;
    this.dirty=false;
    const r=this.renderer;
    const width=this.canvas.clientWidth/this.lanes.length, height=this.canvas.clientHeight;
    r.setScissorTest(true);
    this.lanes.forEach((lane,i) => {
      r.setViewport(i*width,0,width,height);
      r.setScissor(i*width,0,width,height);
      r.render(lane.scene,this.camera);
    });
    r.setScissorTest(false);
    if (this.dropInfo) this.drawHeight(width,height);
    this.drawAxis();
  }

  drawAxis() {
    const ctx=this.axis.getContext('2d');
    ctx.clearRect(0,0,160,160);
    const rot=this.camera.quaternion.clone().invert();
    ctx.lineWidth=3;
    ctx.font='600 20px -apple-system, Arial, sans-serif';
    ctx.textAlign='center';
    ctx.textBaseline='middle';
    const axes=['X','Y','Z'].map((label,i) => ({
      p:new T.Vector3().setComponent(i,1).applyQuaternion(rot),
      label,color:['#fc735e','#84d883','#68acff'][i],
    })).sort((a,b) => a.p.z-b.p.z);
    for(const {p,label,color} of axes) {
      if (Math.abs(p.z)>.995) continue;
      ctx.beginPath();
      ctx.moveTo(80,84);
      ctx.lineTo(80+p.x*43,84-p.y*43);
      ctx.strokeStyle=ctx.fillStyle=color;
      ctx.stroke();
      ctx.fillText(label,80+p.x*62,84-p.y*62);
    }
    ctx.beginPath();ctx.arc(80,84,5,0,Math.PI*2);
    ctx.fillStyle='#dedfe3';ctx.fill();
  }
}
