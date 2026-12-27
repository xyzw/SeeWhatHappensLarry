import * as T from '../vendor/three/three.module.js';
import { check, summary } from './harness.js';
import { loot } from '../src/game/loot.js';
import { PropImpact } from '../src/game/props.js';

for(const id of ['tv','stereo','camera','amp','guitar','trophy']) {
  const root=loot(id);
  root.position.set(-1.4,id==='guitar'?0:.86,-4.42);
  root.rotation.y=-.16;
  root.updateMatrixWorld(true);
  const aim=new T.Box3().setFromObject(root).getCenter(new T.Vector3());
  if(id==='guitar') aim.y=.27;
  const eye=new T.Vector3(-1.4,1.55,-3);
  const ray=new T.Raycaster(eye,aim.clone().sub(eye).normalize());
  const hit=ray.intersectObject(root,true)[0];
  const normal=hit.face.normal.clone().transformDirection(hit.object.matrixWorld);
  if(normal.dot(ray.ray.direction)>0) normal.negate();
  const effect=new PropImpact({root,item:{id}},hit,normal);
  const {sim,stats}=effect;
  check(effect.step(0,.02) && effect.step(Infinity,0) && !sim.steps &&
    !sim.realtime && sim.world.nActiveTets>0,id+' starts in FEM and respects pause and time budgets');
  effect.step(Infinity,1/60);
  check(sim.time>0 && sim.time<.001 && stats.steps>0 &&
    effect.cells.every(c=>c.corners.length===6 && c.corners.every((n,i,a)=>n>=0 && Math.floor(n/12)===Math.floor(a[0]/12))),
    id+' maps every render cell to six corners in the same deforming prism');
  const first=effect.skins[0].geometry.attributes.position.array.slice();
  for(let frame=0;frame<16;frame++) effect.step(Infinity,1/60);
  check(stats.splits>0 && !sim.world.nActiveTets && stats.pieces>1 && sim.world.lastFemStep>0,
    id+' splits under stress and transfers to moving rigid fragments');
  check(effect.skins.every(({geometry:g})=>g.attributes.position.count>0 &&
    g.attributes.position.array.every(Number.isFinite) && g.attributes.normal.array.every(Number.isFinite))
    && first.some((x,i)=>Math.abs(x-effect.skins[0].geometry.attributes.position.array[i])>.005),
    id+' original finishes deform and separate with finite vertices');
}
// Identical material, mesh and tool energy. Only the strike moves.
function pattern(x) {
  const root=loot('tv');
  const point=new T.Vector3(x,.27,.25);
  const effect=new PropImpact({root,item:{id:'tv'}},{point},new T.Vector3(0,0,1));
  effect.sim.advance(.006,Infinity);
  return effect.sim.world.faceCrack;
}
const left=pattern(-.24),right=pattern(.24);
check(left.some((c,i)=>c!==right[i]),'left and right impacts open different faces on the same television');
summary('props_test');
