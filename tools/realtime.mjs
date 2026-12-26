// CPU cost at 60 updates per simulated second. Include the initial swept
// trajectory / PCG load, mesh snapshots and diagnostics. Exclude setup,
// worker transport and WebGL. Use tests/performance.html for end-to-end.
import { LaneSim } from '../src/sim/lane.js';
import { getMaterial } from '../src/sim/materials.js';
import { TARGETS } from '../src/sim/targets.js';

function run(shape,key,drop) {
  const sim=new LaneSim({realtime:true, wall:{shape,h:.01},material:getMaterial(key),
    drop:drop?{height:1,tilt:18}:null});
  sim.frame();
  const t0=performance.now();
  if(drop) sim.drop();
  else sim.shoot({aim:TARGETS[shape].aim});
  let last=t0, peak=0, first100=0, frame;
  for(let i=1;i<=60;i++) {
    sim.advance(i/60,Infinity);
    frame=sim.frame();
    const now=performance.now();
    peak=Math.max(peak,now-last);
    if(i===6) first100=now-t0;
    last=now;
  }
  if(!frame.pos.every(Number.isFinite) || !frame.stats.impulse.hits) throw Error('Invalid impact');
  const {tets,impulse,splits}=frame.stats;
  return {shape,key,mode:drop?'drop':'shot',tets,patches:impulse.patches,splits,
    build:sim.buildMs,first100,oneSecond:last-t0,peak};
}
run('plate','glass',false);
const rows=[];
for(const shape of Object.keys(TARGETS)) {
  for(const [key,drop] of [['glass',false],['steel',false],['ceramic',true]]) {
    const samples=Array.from({length:5},()=>run(shape,key,drop));
    const row={...samples[0]};
    for(const k of ['build','first100','oneSecond','peak']) {
      row[k]=+samples.map(s=>s[k]).sort((a,b)=>a-b)[2].toFixed(2);
    }
    rows.push(row);
  }
}
console.log('Real-time solver, uniform 10 mm. Milliseconds, medians of five warmed runs.');
console.table(rows);
