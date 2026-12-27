import * as T from '../vendor/three/three.module.js';
import { CYCLE, FOLLOW, RADII, REACH, Swing, WINDUP } from '../src/game/swing.js';
import { firstContact, swingPath } from '../src/game/contact.js';
import { CROWBAR, localContact, strikeNodes } from '../src/game/impulse.js';
import { check, summary } from './harness.js';

const cam=new T.PerspectiveCamera(),swing=new Swing();
function target(geometry,position) {
  const root=new T.Mesh(geometry);
  root.position.copy(position);
  root.updateMatrixWorld();
  return {root,meshes:[root],bounds:new T.Box3().setFromObject(root)};
}
const plane=d=>target(new T.PlaneGeometry(4,4),new T.Vector3(0,0,-d));
const wall=plane(REACH),far=plane(REACH+.01);
const path=swingPath(swing,0,CYCLE,cam,cam);
check(path[0].time===WINDUP && path.at(-1).time===FOLLOW &&
  !swingPath(swing,FOLLOW,CYCLE,cam,cam).length,'only the forward stroke can deliver a blow');
check(!firstContact(path,[far]),'follow-through cannot extend through a wall beyond arm’s reach');

const speeds=[],times=[];
for(const hz of [15,24,30,60,90,120,144,240]) {
  let strike;
  for(let i=0;!strike && i/hz<FOLLOW;i++) {
    strike=firstContact(swingPath(swing,i/hz,(i+1)/hz,cam,cam),[wall]);
  }
  speeds.push(strike.hit.tool.speed);
  times.push(strike.time);
}
check(Math.min(...speeds)>5 && Math.max(...speeds)-Math.min(...speeds)<.1 &&
  Math.max(...times)-Math.min(...times)<.0005,'full-extension contact holds at 15 through 240 Hz');

// A small object in the path of the shaft, well clear of the sight.
const {points}=swing.sample(.249,cam.position,cam.quaternion);
const item=target(new T.BoxGeometry(.022,.022,.022),points[0].clone().lerp(points[1],.45));
const ray=new T.Raycaster(cam.position,cam.getWorldDirection(new T.Vector3()));
const side=firstContact(path,[wall,item]);
check(!ray.intersectObject(item.root).length && side.target===item && side.hit.tool.segment===0 &&
  side.hit.tool.along>.1 && side.hit.tool.along<.9,'shaft catches a small object that the sight misses');
check(firstContact(path,[wall],[item.root]).target===null,'nearer scenery intercepts a blow');
item.root.geometry.setDrawRange(0,0);
check(firstContact(path,[item,wall]).target===wall,'removed faces leave a gap for the next swing');
item.root.geometry.setDrawRange(0,Infinity);
item.shell={attached:()=>false};
check(firstContact(path,[item,wall]).target===wall,'airborne shards do not shield attached material');

// The contact moves with the camera between frames. At the first display
// of the stopped pose the steel should still touch the world-space point.
const start={time:.24,position:new T.Vector3(),quaternion:new T.Quaternion()};
const end={position:new T.Vector3(.034,0,-.08),quaternion:new T.Quaternion().setFromAxisAngle(new T.Vector3(0,1,0),.08)};
const strike=firstContact(swingPath(swing,start.time,.31,start,end),[plane(1.48)]);
const {point,tool}=strike.hit;
swing.stop(strike,.31,start,end);
const shown=swing.sample(.31,end.position,end.quaternion).points;
const j=tool.segment,contact=shown[j].clone().lerp(shown[j+1],tool.along);
check(Math.abs(contact.distanceTo(point)-RADII[j])<.002 && tool.velocity.length()<=CROWBAR.speed+1e-8,
  'walking and turning preserve the contact pose without adding unbounded energy');
check(swing.pose(.346).p.z>swing.pose(.31).p.z && swing.pose(CYCLE).p.equals(swing.pose(Infinity).p),
  'a resisted blow recoils and returns to rest');

// A rotated, translated pane with two nodes along the shaft, one across.
const root=new T.Group();
root.rotation.y=Math.PI/2;
root.position.set(3,2,1);
const local=localContact(root,{tool:{a:new T.Vector3(3,2,1.2),b:new T.Vector3(3,2,.8),along:.5,speed:6}});
const world={x:[-.05,0,0,.05,0,0,0,.05,0],v:new Float64Array(9),mass:[.1,.1,.1],
  clamped:[0,0,0],nodeHead:[0,0,0],nNodes:3,nActiveNodes:3,activeNodes:new Uint32Array([0,1,2])};
const sim={world,fragments:{syncPositions(){},rigids:[],nodeRigid:[]}};
function apply(speed) {
  world.v.fill(0);
  return strikeNodes(sim,new T.Vector3(),new T.Vector3(0,0,-1),.03,undefined,{...local,speed});
}
const impulse=apply(6);
check(impulse>0 && world.v[2]<0 && world.v[2]===world.v[5] && !world.v[8],
  'the local shaft footprint loads both nodes along the stock');
check(Math.abs(apply(2)*3-impulse)<1e-8 && !apply(0),'less closing speed transfers less impulse');
summary('Crowbar sweep and impact');
