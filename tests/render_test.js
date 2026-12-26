// Exercise CPU geometry and upload decisions without a DOM or WebGL context.
import { Scene, Color } from '../vendor/three/three.module.js';
import { Plate, stateColors } from '../src/render/plate.js';
import { getMaterial } from '../src/sim/materials.js';
import { LaneSim } from '../src/sim/lane.js';
import { check, summary } from './harness.js';

const glass = getMaterial('glass');
const plate = new Plate(new Scene(),glass);
const g = plate.skin.geometry;
const frame = {
  nNodes:4, mode:'material', scalar:null,
  pos:new Float32Array([0,0,0, 1,0,0, 0,1,0, 1,1,0]),
  topo:{skin:new Uint32Array([0,1,2, 2,1,3]), flat:new Uint32Array(0)},
};
plate.update(frame);
const {position,normal} = g.attributes;
check(g.index.array instanceof Uint16Array && !g.attributes.color,
  'Small shaded surfaces use compact indices and defer the diagnostic buffer');
check(plate.edge.geometry.drawRange.count === 8, 'A shared diagonal is invisible');
const normalVersion = normal.version;
frame.topo = null;
frame.mode = 'solver';
frame.scalar = new Float32Array([0,1,2,3]);
plate.update(frame);
const colors = g.attributes.color;
check(frame.scalar.every((s,i) => new Color(stateColors[s]).toArray().every(
  (channel,k) => Math.fround(channel) === colors.array[3*i+k])),
  'Each solver state uses the expected linear RGB color');
const colorVersion = colors.version;
frame.scalar = frame.scalar.slice();
plate.update(frame);
check(colors.version === colorVersion, 'Identical scalar data leaves the GPU buffer clean');
frame.mode = 'plastic';
plate.update(frame);
check(colors.version > colorVersion, 'Switching palettes updates identical scalar data');
frame.scalar = null;
frame.mode = 'material';
plate.update(frame);
check(normal.version === normalVersion, 'Static mode changes can reuse normals');

// Split the two triangles at one end of their common edge.
frame.pos = new Float32Array([...frame.pos, 1,0,.25]);
frame.nNodes++;
frame.topo = {skin:new Uint32Array([0,1,2, 2,4,3]), flat:new Uint32Array([1,4,2])};
frame.mode = 'fragments';
frame.scalar = new Float32Array([0,0,0,.5,.5]);
plate.update(frame);
check(plate.edge.geometry.drawRange.count === 12 && g.attributes.position === position,
  'Both crack lips appear without reallocating the vertex buffers');
frame.topo = null;
frame.scalar = null;
frame.mode = 'material';
plate.update(frame);
check(normal.version > normalVersion && normal.array[5] === 1 && normal.array[13] > 0,
  'Returning to material mode after a split refreshes independent normals');

// The WebGL fixed primitive-restart index cannot address vertex 65535.
const n = 65536;
plate.update({nNodes:n, pos:new Float32Array(3*n), mode:'material', scalar:null,
  topo:{skin:new Uint32Array([0,1,n-1]), flat:new Uint32Array([2,3,n-1])}});
check([g,plate.rim.geometry,plate.edge.geometry].every(geometry =>
  geometry.index.array instanceof Uint32Array && geometry.index.array.includes(n-1)),
  'Large surfaces preserve all vertex IDs in skin, rim and perimeter indices');

const vase = new Plate(new Scene(),glass);
const sim = new LaneSim({material:glass, wall:{shape:'vase',h:.025}, drop:{height:1,tilt:18}});
const start = sim.frame();
vase.update(start);
const attrs = vase.skin.geometry.attributes;
const pv = attrs.position.version, nv = attrs.normal.version;
const objects = [vase.skin,vase.rim,vase.edge,vase.mesh];
sim.drop();
const flight = start.stats.drop.flightTime;
sim.advance(.5*flight, Infinity);
const mid = sim.frame();
vase.update(mid);
check(objects.every(o => Math.abs(o.position.y+.25)<1e-6) &&
  attrs.position.version === pv && attrs.normal.version === nv,
  'Free fall translates all four passes without vertex or normal uploads');
sim.advance(flight, Infinity);
const contact = sim.frame();
vase.update(contact);
check(objects.every(o => o.position.y === 0) &&
  contact.pos.every((v,i) => attrs.position.array[i] === v) && attrs.normal.version > nv,
  'Floor contact restores world coordinates before deformation');
summary('render_test');
