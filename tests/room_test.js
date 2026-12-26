import { check, approx, summary } from './harness.js';
import { ROOM } from '../src/sim/layout.js';
import { launchVelocity, roomContact, roomAim, RoomSim, MAX_THROWS, BALL_RADIUS } from '../src/sim/room.js';
import { TARGETS } from '../src/sim/targets.js';

for(const speed of [10,14,20]) {
  const p=[1,1.5,2], goal=[-.4,1.2,-3];
  const v=launchVelocity(p,goal,speed), t=(goal[2]-p[2])/v[2];
  approx(Math.hypot(...v),speed,1e-12,'throw starts at the selected speed');
  approx(p[1]+v[1]*t-4.905*t*t,goal[1],1e-12,'the arc passes through the aim point');
}
const r=BALL_RADIUS;
const stand=ROOM.stands[0];
const side=roomContact([0,.5,2],[0,0,-3],r);
approx(side.t,(2-stand.z-stand.half-r)/3,1e-12,'a fast ball stops at the near face of a stand');
const top=roomContact([0,2,stand.z],[0,-2,0],r);
approx(top.t,(2-stand.y-r)/2,1e-12,'the top of a stand occludes the floor');
const wall=roomContact([0,2,0],[10,0,0],r);
approx(wall.t,(ROOM.width/2-r)/10,1e-12,'side wall contact includes ball radius');

const sim=new RoomSim(), targets=sim.frame().targets;
check(targets.length===8 && targets.every(t=>t.pos.length && t.topo.skin.length && !t.busy),
  'eight complete and initially stationary exhibits');
check(sim.frame().targets.every(f=>!f),'unchanged geometry stays in the worker');
const update=seconds=>{
  sim.advance(sim.time+seconds);
  const frame=sim.frame();
  frame.targets.forEach((f,i)=>{
    if(!f) return;
    targets[i]={...f,topo:f.topo??targets[i].topo};
  });
  return frame;
};
const {x,y,z,pitch}=ROOM.spawn;
const start=[x,y,z], center=roomAim(start,[0,Math.sin(pitch),-Math.cos(pitch)],targets);
check(center.index===0 && center.distance>1.9 && center.distance<2.25,
  'the initial crosshair hits the front of a ceramic vase');
const ball=sim.shoot({origin:start,aim:center.point});
const flight=update(.075);
check(flight.busy && !ball.hits && flight.targets.every(t=>!t),'the ball is visible in flight before any damage');
const hit=update(.13);
check(hit.targets[0].stats.splits>0 && hit.targets[0].topo && hit.targets.slice(1).every(t=>!t),
  'only the struck exhibit sends a cut mesh');
const first=targets[0].stats.splits;
function throwAt(i,angle=0) {
  const s=ROOM.stands[i], [u,v]=TARGETS[s.shape].aim;
  const p=[s.x+1.34*Math.sin(s.yaw+angle),1.55,s.z+1.34*Math.cos(s.yaw+angle)];
  const d=[s.x+u*Math.cos(s.yaw)-p[0],s.y+v-p[1],s.z-u*Math.sin(s.yaw)-p[2]];
  const pick=roomAim(p,d.map(k=>k/Math.hypot(...d)),targets);
  check(pick.index===i,'aiming identifies '+s.key+' '+s.shape+' from the player position');
  const b=sim.shoot({origin:p,aim:pick.point});
  update(.24);
  check(b.hits>0 && targets[i].stats.impulse.hits>0,'the ball reaches '+s.key+' '+s.shape);
}
for(let i=1;i<targets.length;i++) throwAt(i,i===1?Math.PI:0);
check(targets[0].stats.splits>=first && targets[1].stats.splits>0,
  'an impact from behind the glass leaves the earlier damage intact');
check(targets[5].stats.splits===0 && targets[6].stats.splits===0,
  'the same throw leaves the gel and putty exhibits connected');
for(let i=0;i<MAX_THROWS;i++) {
  sim.shoot({origin:[0,1.55,-.9],aim:[i%2?4:-4,2,-1.12],speed:20});
  update(.1);
}
check(sim.balls.length===MAX_THROWS && sim.balls[0].id===9,'the oldest balls are recycled');
const end=update(5);
check(!end.busy,'projectiles and fragments settle');
check(end.balls.every(({pos:[x,y,z]})=>Math.abs(x)+r<=ROOM.width/2+1e-7 &&
  Math.abs(z)+r<=ROOM.depth/2+1e-7 && y>=r-1e-7 && y<=ROOM.height-r+1e-7 &&
  !ROOM.stands.some(s=>Math.abs(x-s.x)<s.half+r-1e-7 && Math.abs(z-s.z)<s.half+r-1e-7 && y<s.y+r-1e-7)),
  'all retained balls stay inside the walls and outside stands');
check(targets.every(t=>t.pos.every(Number.isFinite)),'all meshes remain finite after repeated throws');
summary('room_test');
