import { WalkControls } from '../src/ui/walk.js';
import { ROOM } from '../src/sim/layout.js';
import { PerspectiveCamera } from '../vendor/three/three.module.js';
import { check, summary } from './harness.js';

// The same test runs in JS shells without DOM or a mouse.
class Target {
  constructor() { this.events = new Map(); }
  addEventListener(name, fn) {
    if (!this.events.has(name)) this.events.set(name, new Set());
    this.events.get(name).add(fn);
  }
  removeEventListener(name, fn) { this.events.get(name).delete(fn); }
  emit(type, detail = {}) {
    const e = { type, target:this, preventDefault() {}, stopImmediatePropagation() { this.stopped = true; }, ...detail };
    for (const fn of this.events.get(type) ?? []) fn(e);
    return e;
  }
}

const canvas = new Target(), doc = new Target(), win = new Target(), guide = new Target();
canvas.ownerDocument = doc;
canvas.style = { touchAction:'auto' };
canvas.clientHeight = 500;
canvas.setPointerCapture = () => {};
canvas.hasPointerCapture = () => false;
doc.defaultView = win;
doc.getElementById = () => guide;
doc.exitPointerLock = () => { doc.pointerLockElement = null; doc.emit('pointerlockchange'); };
const camera = new PerspectiveCamera(), p = camera.position;
let shots = 0, resets = 0, locks = [];
const controls = new WalkControls(canvas, camera, ROOM, {
  throwBall: () => shots++,
  reset: () => { resets++; controls.reset(); },
  lockChanged: locked => locks.push(locked),
});
const down = code => win.emit('keydown', {code});
const tick = (n, dt = 1/60) => { for (let i = 0; i < n; i++) controls.update(dt); };
const spawn = p.clone();
check(p.z === ROOM.spawn.z && camera.rotation.order === 'YXZ' &&
  camera.rotation.x === ROOM.spawn.pitch && controls.update(0) && !controls.update(0),
  'first update publishes the spawn pose, then idle frames remain still');
down('KeyW');
tick(24);
const straight = p.distanceTo(spawn);
controls.reset();
down('KeyW'); down('KeyD');
tick(12, 1/30);
check(straight > .5 && Math.abs(p.distanceTo(spawn) - straight) < 1e-10,
  'diagonal walking and straight walking have the same speed across frame rates');
controls.reset();
down('ShiftLeft'); down('KeyW');
tick(24);
check(p.distanceTo(spawn) > 1.6 * straight, 'Shift runs while unlocked');
tick(12, .25);
const stand = ROOM.stands[0];
check(p.z > stand.z + stand.half && p.z < stand.z + stand.half + .35,
  'a sprint stops before the front of the central stand');
down('KeyD');
tick(32, .25);
check(p.x > ROOM.width / 2 - .5 && p.x < ROOM.width / 2 &&
  p.z < -ROOM.depth / 2 + .5 && p.z > -ROOM.depth / 2 && p.y === spawn.y,
  'diagonal running slides past the stand and stops inside both walls');

down('KeyR');
check(resets === 1 && p.equals(spawn), 'R requests a reset');
controls.moveX = .5;
tick(18);
check(p.x > 0 && p.z === spawn.z, 'analog X moves right');
win.emit('blur');
check(!controls.update(1/60) && controls.moveX === 0, 'blur clears joystick and velocity');
down('ArrowRight'); down('ArrowUp');
tick(45);
win.emit('keyup', {code:'ArrowRight'});
win.emit('keyup', {code:'ArrowUp'});
controls.moveZ = 1;
const right = p.x;
tick(18);
check(camera.rotation.y < -1.5 && camera.rotation.x > .8 && p.x > right + .4 && p.y === spawn.y,
  'the camera turns with cursor keys and forward input follows yaw without climbing');
guide.open = true;
controls.update(1/60);
down('Space'); down('KeyR');
guide.open = false;
check(!shots && resets === 1 && !controls.update(1/60), 'the guide suspends all input and movement');

const pointer = {pointerId:3, pointerType:'touch', button:0, clientX:120, clientY:120};
const yaw = camera.rotation.y;
canvas.emit('pointerdown', pointer);
canvas.emit('pointermove', {...pointer, clientX:220});
canvas.emit('pointerup', {...pointer, clientX:220});
canvas.emit('click', pointer);
check(!shots && camera.rotation.y < yaw && controls.update(0), 'a touch drag turns the camera without firing');
canvas.requestPointerLock = () => { throw new Error('Pointer lock denied'); };
check(canvas.emit('click', {button:0,pointerType:'mouse'}).stopped && shots === 1,
  'an unlocked click fires once even if pointer lock fails');
canvas.requestPointerLock = () => { doc.pointerLockElement = canvas; doc.emit('pointerlockchange'); };
canvas.emit('click', {button:0,pointerType:'mouse'});
canvas.emit('click', {button:0,pointerType:'mouse'});
const pitch = camera.rotation.x;
doc.emit('mousemove', {movementX:25,movementY:25});
check(shots === 3 && controls.locked && camera.rotation.x < pitch, 'locking, throwing and relative mouse look work together');
down('Space');
win.emit('keydown', {code:'Space',repeat:true});
down('Escape');
check(shots === 4 && locks.join() === 'true,false' && down('KeyP').stopped,
  'Space fires once, Escape unlocks, and studio shortcuts are intercepted');
canvas.emit('pointerdown', pointer);
canvas.emit('pointerup', pointer);
canvas.emit('click', pointer);
check(shots === 5 && !controls.locked, 'a stationary touch throws without requesting mouse lock');
controls.lock();
down('KeyW');
doc.hidden = true;
doc.emit('visibilitychange');
doc.hidden = false;
controls.update(0);
check(!controls.locked && !controls.update(.1), 'hiding the document releases the mouse and clears held keys');
controls.dispose();
canvas.emit('click', {button:0});
check(!down('Space').stopped && shots === 5 && canvas.style.touchAction === 'auto' &&
  [win,doc,canvas,guide].every(t => [...t.events.values()].every(list => !list.size)),
  'dispose restores canvas behavior and removes all listeners');
// The driveway uses rectangular obstacles and is longer behind the car.
const lot={width:16,depth:11.8,centerZ:-.4,stands:[{x:0,z:0,hx:2.3,hz:.965}],
  spawn:{x:1.95,y:1.55,z:2.33,pitch:-.3,yaw:0}};
let strikes=0, paused=true;
const repo=new WalkControls(canvas,camera,lot,{strike:()=>strikes++,paused:()=>paused});
down('Space');
down('KeyW');
repo.update(.25);
check(!strikes && p.z===lot.spawn.z,'the job menu blocks strikes and movement');
paused=false;
down('Space');
down('KeyW');
for(let i=0;i<8;i++) repo.update(.2);
check(strikes===1 && Math.abs(p.z-1.185)<1e-6,'a swing fires once and the long side of the car blocks walking');
down('KeyD');
for(let i=0;i<28;i++) repo.update(.2);
check(Math.abs(p.z+6.08)<1e-6 && Math.abs(p.x-7.78)<1e-6,'sliding past the fender reaches both off-center edges');
// The driveway is offset from the origin. Translating to its centre and
// back used to round a free step into an apparent collision and kill vz.
function walkFrom(x,z,yaw,code,hz) {
  repo.reset();
  p.set(x,lot.spawn.y,z);
  camera.rotation.y=yaw;
  down(code);
  for(let i=0;i<hz/2;i++) repo.update(1/hz);
  return [p.x-x,p.z-z];
}
const distance=2.3*(.5-.07*(1-Math.exp(-.5/.07)));
for(const hz of [30,60,120,240]) {
  for(const z of [1.68,0,-.4,-1.7]) {
    const runs=['KeyW','KeyS','KeyD','KeyA'].map(code=>walkFrom(4,z,0,code,hz));
    check(runs.every(([dx,dz],i)=>Math.abs(Math.hypot(dx,dz)-distance)<1e-10 &&
      (i<2?Math.abs(dx)<1e-12:Math.abs(dz)<1e-12) && [-dz,dz,dx,-dx][i]>0),
      'equal free travel in all four directions at z='+z+' and '+hz+' Hz');
  }
  const [dx,dz]=walkFrom(2.52,.55,Math.PI/4,'KeyW',hz);
  check(Math.abs(dx)<1e-12 && Math.abs(dz+distance/Math.SQRT2)<1e-10,
    'the bumper cancels only the blocked component at '+hz+' Hz');
}
repo.dispose();
summary('walk_test');
