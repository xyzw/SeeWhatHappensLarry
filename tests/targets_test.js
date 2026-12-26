import { check, approx, summary } from './harness.js';
import { TARGETS, frontDepth, surfacePoint } from '../src/sim/targets.js';
import { LaneSim, launchState } from '../src/sim/lane.js';
import { getMaterial } from '../src/sim/materials.js';
import { meshStats } from '../src/sim/platemesh.js';

// Positive individual tet volumes alone cannot exclude a folded extrusion.
// Every interior face must pair with exactly one opposite winding.
function conforming(mesh, closedLoop) {
  const {tets,nNodes} = mesh;
  const faces = new Map(), used = new Uint8Array(nNodes);
  let boundary = 0;
  for (let i = 0; i < tets.length; i++) {
    used[tets[i]] = 1;
    const t = i & ~3;
    let a = tets[t + ((i+1)&3)], b = tets[t + ((i+2)&3)], c = tets[t + ((i+3)&3)];
    let sign = i & 1 ? -1 : 1;
    if (a > b) { [a,b] = [b,a]; sign = -sign; }
    if (b > c) { [b,c] = [c,b]; sign = -sign; }
    if (a > b) { [a,b] = [b,a]; sign = -sign; }
    const key = (a*nNodes + b)*nNodes + c;
    const other = faces.get(key);
    if (other === undefined) { faces.set(key,sign); boundary++; }
    else if (other !== -sign) return false;
    else { faces.set(key,0); boundary--; }
  }
  // The vessels have one genus-zero boundary, the loop two toroidal skins.
  return used.every(Boolean) && boundary === 2*nNodes - (closedLoop ? 0 : 4);
}

const cache = {};
for (const shape of ['vase','pot','bowl','sculpture']) {
  const target = TARGETS[shape];
  for (const [h,thickness,seed] of [[.03,.024,17],[.01,.006,23]]) {
    const mesh = target.build({shape,h,thickness,seed});
    const stats = meshStats(mesh);
    const label = shape + ' at ' + (h*1000) + ' mm';
    check(stats.minVolume > 0 && stats.minAltitude > 1e-4, label + ' has positive, nondegenerate elements');
    check(conforming(mesh,shape==='sculpture'), label + ' has consistent neighbours and no open seams');
    let error = 0, bottom = Infinity, height = 0;
    const X = mesh.X;
    for (let i = 0; i < X.length; i += 6) {
      const width = Math.hypot(X[i]-X[i+3], X[i+1]-X[i+4], X[i+2]-X[i+5]);
      error = Math.max(error,Math.abs(width-thickness));
      bottom = Math.min(bottom,X[i+1],X[i+4]);
      height = Math.max(height,X[i+1],X[i+4]);
    }
    check(error < 2e-5 && bottom === 0 && Math.abs(height-target.height) < .01,
      label + ' respects thickness, floor and nominal height');
  }

  const wall = {shape,h:.025,seed:7};
  const sim = new LaneSim({material:getMaterial('glass'),wall},cache);
  const first = sim.frame(), w = sim.world;
  check(first.stats.anchored === 1 && first.stats.activeTets === 0 && !first.busy,
    shape + ' starts as one anchored object');
  const [x,y] = target.aim;
  const depth = frontDepth(first.pos,first.topo,x,y);
  check(Number.isFinite(depth) && frontDepth(first.pos,first.topo,.4,y) === undefined,
    shape + ' has a valid default strike and empty space outside');
  if (shape === 'sculpture') {
    check(frontDepth(first.pos,first.topo,0,.28) === undefined && !first.topo.flat.length,
      'the loop has a real opening and no exposed seams');
  } else {
    const bottom = surfacePoint(first.pos, first.topo, {x:0,y:1,z:0}, {x:0,y:-1,z:0});
    approx(bottom.y,sim.wall.thickness,1e-6,shape + ' is open at the mouth with an enclosed bottom');
    check(first.topo.flat.length > 0 && first.topo.flatKind.every(k=>!k),
      shape + ' has a rim distinct from cracks');
  }
  const ball = sim.shoot();
  const preview = launchState({aim:[x,y,depth],standoff:target.standoff},sim.wall.thickness);
  approx(ball.pos[2],preview.pos[2],1e-6,shape + ' launch accounts for surface depth');
  sim.advance(preview.flightTime-.006,Infinity);
  check(ball.hits === 0 && !w.stats.splits,shape + ' stays intact before contact');
  sim.advance(preview.flightTime+.014,Infinity);
  const hit = sim.frame();
  check(ball.hits > 0 && hit.stats.splits > 10 && hit.topo.flatKind.some(k=>k===1),
    shape + ' fractures at impact and exposes new faces');
  check(hit.pos.every(Number.isFinite) && hit.balls.every(Number.isFinite) &&
    hit.topo.skin.every(n=>n<hit.nNodes) && hit.topo.flat.every(n=>n<hit.nNodes),
    shape + ' positions and surface indices remain valid');
  const steel = new LaneSim({material:getMaterial('steel'),wall},cache);
  const reset = steel.frame();
  check(reset.pos.every((v,i)=>v===first.pos[i]) && reset.stats.splits===0 && reset.nNodes===first.nNodes,
    shape + ' retains its mesh across material changes without inheriting damage');
  steel.shoot();
  steel.advance(preview.flightTime+.014,Infinity);
  steel.viewMode = 'plastic';
  const dent = steel.frame();
  check(dent.scalar.some(v=>v>0) && dent.stats.splits < hit.stats.splits && dent.pos.every(Number.isFinite),
    shape + ' yields in steel with fewer splits than in glass');
}
summary('targets_test');
