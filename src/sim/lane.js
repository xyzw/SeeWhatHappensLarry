// One "lane": a target, a projectile or drop experiment, and everything
// needed to hand its state to a renderer. A lane is a self-contained
// simulation in its own local frame (target centred about z = 0 and x = 0,
// floor at y = 0, balls arriving from +z), so several lanes can be stepped
// independently - in the page itself or one per Web Worker (see worker.js).
//
// Nothing in here touches the DOM.

import { TARGETS, frontDepth } from './targets.js';
import { World, TP } from './world.js';
import { Fracture } from './fracture.js';
import { Fragments } from './fragments.js';
import { placeForDrop, fallToContact } from './drop.js';
import { Realtime } from './realtime.js';

const clock = (typeof performance !== 'undefined' && performance.now) ? () => performance.now()
  : (typeof preciseTime === 'function' ? () => preciseTime() * 1000 : () => Date.now());

export const VIEW_MODES = ['material', 'stress', 'plastic', 'fragments', 'solver'];

export const DEFAULT_WALL = { width: 0.5, height: 0.6, thickness: 0.012, h: 0.015, layers: 1, seed: 7, clampHeight: 0.03 };
export const DEFAULT_BALL = { radius: 0.04, mass: 2.1, speed: 9, standoff: 0.75 };
const MAX_BALLS = 6;

/** Ball centre and velocity at launch, and time to reach the front surface. */
export function launchState(shot, thickness, gravity = 9.81) {
  const { aim, speed = DEFAULT_BALL.speed, radius = DEFAULT_BALL.radius, standoff = DEFAULT_BALL.standoff } = shot;
  const y = Math.max(radius + 0.002, aim[1]);
  // Keep the arc flat by limiting standoff for slower shots.
  let distance = standoff;
  if (gravity > 0) distance = Math.min(distance, 0.6 * speed * speed / gravity);
  distance = Math.max(distance, 0.004);
  // Launch and arrival share a height, so vy = g * flightTime / 2.
  let vy = 0, vh = speed;
  for (let i = 0; i < 6; i++) {
    vy = 0.5 * gravity * (distance / vh);
    vh = Math.sqrt(Math.max(speed * speed - vy * vy, 0.25 * speed * speed));
  }
  const z = aim[2] ?? thickness / 2;
  return { pos: [aim[0], y, z + radius + distance], vel: [0, vy, -vh], flightTime: distance / vh };
}

export class LaneSim {
  /**
   * @param {object} cfg
   * @param {object} cfg.material  material record (see materials.js)
   * @param {object} [cfg.mesh] optional premeshed FEM target in simulation coordinates
   * @param {function} [cfg.clamp] (x,y,z,nodeIndex) => true to anchor the node
   * @param {object} [cfg.wall]    overrides of DEFAULT_WALL
   * @param {{height:number,tilt:number}} [cfg.drop] release height in metres and tilt in degrees
   * @param {boolean} [cfg.realtime] use the reduced impulse solver
   * @param {object} [cfg.world]   World options (gravity, ...)
   * @param {object} [cfg.fragments] Fragments options
   * @param {object} [cfg.fracture]  Fracture options
   * @param {object} [cache] Optional single-mesh cache owned by a worker session
   */
  constructor(cfg, cache) {
    this.cfg = cfg;
    const shape = cfg.wall?.shape ?? 'plate';
    const target = TARGETS[shape];
    if (!target?.build) throw new RangeError('Unknown target geometry');
    const wall = this.wall = { ...DEFAULT_WALL, shape, width:target.width, height:target.height,
      clampHeight:shape === 'plate' ? .03 : .018, ...cfg.wall };
    const t0 = clock();
    const key = cache && !cfg.mesh ? JSON.stringify(wall) : null;
    const mesh = cfg.mesh ?? (cache?.mesh && cache.key === key ? cache.mesh : target.build(wall));
    if (cache && !cfg.mesh) { cache.mesh = mesh; cache.key = key; }
    const w = this.world = new World({ gravity: 9.81, groundRestitution:cfg.material.rebound, ...(cfg.world || {}) });
    const clampH = wall.clampHeight;
    w.addBody({ mesh, spectrumCache: cfg.mesh ? null : cache, material: cfg.material, name: cfg.material.label || 'wall',
      clamp: cfg.drop ? null : cfg.clamp ?? ((x, y) => y < clampH) });
    w.finalize({impulseOnly:cfg.realtime});
    this.release = cfg.drop ? placeForDrop(w,shape,cfg.drop) : null;
    if (!cfg.realtime) this.fracture = new Fracture(w, cfg.fracture || {});
    // Resting contact chatter scales with g*dt at the longer rigid step.
    // In FEM, avoid suppressing slow shape recovery with early settling.
    const settle=cfg.realtime ? {sleepSpeed:.09} : w.maxwell && !cfg.material.gamma2 ?
      {settleRate:12,calmTime:.024,settleDelay:.5*cfg.material.relaxTime} : {};
    const fr = this.fragments = new Fragments(w, {...settle,...cfg.fragments});
    // Always use one rigid body in free flight. Respect the user's debris
    // settings after handing the intact target over to the FEM solver.
    const rigidEnabled = fr.rigidEnabled;
    if (this.release || cfg.realtime) fr.rigidEnabled = true;
    fr.init();
    fr.rigidEnabled = rigidEnabled;
    if (cfg.realtime) this.fracture = this.realtime = new Realtime(w,wall,this.release);
    if (this.release) {
      this.release.startY = fr.rigids[0].com[1];
      this.release.released = false;
    }
    this.buildMs = clock() - t0;

    this.viewMode = 'material';
    this.shots = 0;
    this.steps = 0;
    this.simMs = 0;            // wall-clock spent stepping
    this._topoSent = -1;
    this._fragTopo = -1;
    this._fragLabel = null;
    this._classifyFaces(mesh.layers);
  }

  // ------------------------------------------------------------------
  // release or shoot
  // ------------------------------------------------------------------

  drop() {
    if (!this.release) throw new Error('Select a drop experiment first.');
    this.release.released = true;
  }

  /**
   * The optional third aim coordinate fixes the surface depth for paired
   * shots. Otherwise resolve it on the current target before firing.
   */
  shoot(shot = {}) {
    if (this.release) throw new Error('Switch to projectile mode to fire a ball.');
    const w = this.world, wall = this.wall;
    const { speed = DEFAULT_BALL.speed, mass = DEFAULT_BALL.mass, radius = DEFAULT_BALL.radius } = shot;
    const target = TARGETS[wall.shape];
    let aim = shot.aim ?? (wall.shape === 'plate' ? [0, .6 * wall.height] : target.aim);
    if (wall.shape !== 'plate' && aim[2] === undefined) {
      this.fragments.syncPositions();
      const y = Math.max(radius + .002, aim[1]);
      aim = [aim[0], y, frontDepth(w.x, this._topology(), aim[0], y) ?? 0];
    }
    const { pos, vel } = launchState({ standoff:target.standoff, ...shot, aim }, wall.thickness, w.gravity);
    let ball;
    if (w.balls.length >= MAX_BALLS) {
      // recycle the oldest ball
      ball = w.balls.reduce((a, b) => (a.born <= b.born ? a : b));
      ball.radius = radius; ball.mass = mass; ball.invMass = 1 / mass;
      ball.pos.set(pos); ball.vel.set(vel); ball.live = true; ball.hits = 0; ball.push = 0; ball.force = 0;
    } else {
      ball = w.addBall({ radius, mass, pos, vel, restitution:this.cfg.material.rebound??.1, friction: 0.25 });
    }
    ball.born = w.time + 1e-9 * ++this.shots;
    ball.nextImpact = 0;
    ball.shotSpeed = speed;
    // When rapid shots share a launch point, start the new ball just
    // behind the others. Never project an existing ball through the wall.
    for (let pass = 1; pass < w.balls.length; pass++) {
      let moved = false;
      for (const other of w.balls) {
        if (other === ball || !other.live) continue;
        const dx = other.pos[0] - pos[0], dy = other.pos[1] - pos[1];
        const dz = other.pos[2] - ball.pos[2];
        const z2 = (radius + other.radius) ** 2 - dx * dx - dy * dy;
        if (dz * dz >= z2) continue;
        ball.pos[2] = other.pos[2] + Math.sqrt(z2) + 1e-10;
        moved = true;
      }
      if (!moved) break;
    }
    this.realtime?.launch(ball);
    return ball;
  }

  // ------------------------------------------------------------------
  // stepping
  // ------------------------------------------------------------------

  /** Step until the lane's clock reaches `target` or `budgetMs` is used up. */
  advance(target, budgetMs) {
    const w = this.world;
    const t0 = clock();
    let n = 0;
    if(this.realtime?.flight && w.time<target) {
      this.realtime.fly(target);
      n++;
    }
    if (this.release && w.time < this.release.flightTime && w.time < target) {
      if (!this.release.released) return 0;
      fallToContact(w, this.release, target, this.realtime);
      n++;
    }
    while (w.time < target) {
      if (this.realtime) this.realtime.step(Math.min(this.realtime.stepLimit,target-w.time));
      else w.step();
      n++;
      // A single fracture pass can cost most of a frame on a dense mesh.
      if ((w.nActiveTets > 6000 || (n & 3) === 0) && clock() - t0 >= budgetMs) break;
    }
    this.steps += n;
    this.simMs += clock() - t0;
    return n;
  }

  get time() { return this.world.time; }

  /** True while anything in the lane is still moving. */
  busy() {
    if (this.release && !this.release.released) return false;
    if (this.realtime?.recovery?.active) return true;
    const w = this.world, fr = this.fragments;
    if (w.nActiveTets > 0) return true;
    for (const b of fr.rigids) if (b !== null && !b.fixed && !b.asleep) return true;
    for (const b of w.balls) {
      if (b.live && (b.vel[0] * b.vel[0] + b.vel[1] * b.vel[1] + b.vel[2] * b.vel[2] > 1e-4 || (b.pos[1] > b.radius + 1e-3 && !b.held))) return true;
    }
    return false;
  }

  stats() {
    const w = this.world, c = this.fragments.counts();
    return {
      time: w.time, dt: w.dt, dtFem: w.dtFem, lastFemStep: w.lastFemStep,
      step: w.dtLast, steps: this.steps, simMs: this.simMs,
      tets: w.nTets, nodes: w.nNodes, activeTets: c.fem, pieces: c.pieces,
      rigid: c.rigid, asleep: c.asleep, anchored: c.anchored,
      splits: w.stats.splits, buildMs: this.buildMs,
      drop: this.release && {...this.release},
      impulse: this.realtime && {patches:this.realtime.graph.mass.length, iterations:this.realtime.graph.iterations,
        residual:this.realtime.graph.residual, hits:this.realtime.hits},
    };
  }

  // ------------------------------------------------------------------
  // render data
  // ------------------------------------------------------------------

  // A skin triangle lies on one layer of the extrusion. Only rims join
  // different layers. This classification survives node duplication.
  _classifyFaces(layers) {
    const w = this.world, tet = w.tet, stride = layers + 1;
    const cls = this.faceClass = new Uint8Array(4 * w.nTets);   // 0 internal, 1 skin, 2 rim, 3 inner skin
    for (let t = 0; t < w.nTets; t++) {
      for (let f = 0; f < 4; f++) {
        if (w.tetNbr[4 * t + f] >= 0) continue;
        const a = tet[4*t + ((f+1)&3)] % stride;
        const b = tet[4*t + ((f+2)&3)] % stride;
        const c = tet[4*t + ((f+3)&3)] % stride;
        const inner = this.wall.shape !== 'plate' && a === layers;
        cls[4 * t + f] = a === b && b === c ? (inner ? 3 : 1) : 2;
      }
    }
  }

  /** Triangle lists of the current surface, as node index triples wound outwards. */
  _topology() {
    const w = this.world, tet = w.tet, cls = this.faceClass;
    let nSkin = 0, nFlat = 0, nInner = 0;
    for (let i = 0; i < 4 * w.nTets; i++) {
      if (w.tetNbr[i] >= 0 || !w.tetAlive[i >> 2]) continue;
      if ((cls[i] & 1) && !w.faceCrack[i]) {
        nSkin++;
        if (cls[i] === 3) nInner++;
      } else nFlat++;
    }
    const skin = new Uint32Array(3 * nSkin), flat = new Uint32Array(3 * nFlat), flatKind = new Uint8Array(nFlat);
    // Composite the inside of a glass vessel before its outside. Otherwise
    // the wall can occlude an arbitrary subset of the interior triangles.
    let inner = 0, s = 3 * nInner, q = 0;
    for (let t = 0; t < w.nTets; t++) {
      if (!w.tetAlive[t]) continue;
      for (let f = 0; f < 4; f++) {
        const i = 4 * t + f;
        if (w.tetNbr[i] >= 0) continue;
        let a = tet[4 * t + ((f + 1) & 3)], b = tet[4 * t + ((f + 2) & 3)];
        const c = tet[4 * t + ((f + 3) & 3)];
        if (f & 1) { const tmp = a; a = b; b = tmp; }   // outward winding
        if (cls[i] === 3 && !w.faceCrack[i]) { skin[inner++] = a; skin[inner++] = b; skin[inner++] = c; }
        else if (cls[i] === 1 && !w.faceCrack[i]) { skin[s++] = a; skin[s++] = b; skin[s++] = c; }
        else { flatKind[q / 3] = w.faceCrack[i] ? 1 : 0; flat[q++] = a; flat[q++] = b; flat[q++] = c; }
      }
    }
    return { version: w.topologyVersion, skin, flat, flatKind };
  }

  /** A stable pseudo-random label in [0,1) per connected piece, per node. */
  _fragmentLabels() {
    const w = this.world;
    if (this._fragTopo === w.topologyVersion && this._fragLabel) return this._fragLabel;
    const N = w.nNodes, tet = w.tet;
    const parent = new Int32Array(N);
    for (let i = 0; i < N; i++) parent[i] = i;
    const find = (i) => { while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i]; } return i; };
    for (let t = 0; t < w.nTets; t++) {
      if (!w.tetAlive[t]) continue;
      let a = find(tet[4 * t]);
      for (let k = 1; k < 4; k++) {
        const b = find(tet[4 * t + k]);
        // Keep joining to the current root. Reusing a previous root here
        // can detach corners that were just joined to the same tetrahedron.
        if (b < a) { parent[a] = b; a = b; }
        else if (b > a) parent[b] = a;
      }
    }
    // the root is the smallest node of the piece; name the piece after where that node came from
    const size = new Int32Array(N);
    for (let t = 0; t < w.nTets; t++) if (w.tetAlive[t]) size[find(tet[4 * t])]++;
    const label = new Float32Array(N);
    for (let i = 0; i < N; i++) {
      const r = find(i);
      if (2 * size[r] > w.nTets) { label[i] = -1; continue; }   // the bulk of the wall
      let h = Math.imul(r + 1, 0x9e3779b1);
      h ^= h >>> 15; h = Math.imul(h, 0x85ebca6b); h ^= h >>> 13;
      label[i] = (h >>> 8) / 16777216;
    }
    this._fragTopo = w.topologyVersion;
    this._fragLabel = label;
    return label;
  }

  /** Per-node scalar for the diagnostic views (null in 'material' mode). */
  _scalar(mode) {
    const w = this.world, N = w.nNodes;
    if (mode === 'fragments') return Float32Array.from(this._fragmentLabels());
    const out = new Float32Array(N);
    if (mode === 'solver') {
      // 0 = deformable (FEM), 1 = rigid and moving, 2 = rigid asleep, 3 = anchored and frozen
      const fr = this.fragments;
      for (let n = 0; n < N; n++) {
        const id = fr.nodeRigid[n];
        if (id < 0) continue;
        const b = fr.rigids[id];
        out[n] = b === null ? 0 : (b.fixed ? 3 : (b.asleep ? 2 : 1));
      }
      return out;
    }
    // tet quantity averaged onto the nodes
    const cnt = new Uint16Array(N);
    const tet = w.tet;
    for (let t = 0; t < w.nTets; t++) {
      if (!w.tetAlive[t]) continue;
      let val;
      if (mode === 'plastic') {
        const lim = 2 * w.tp[TP * t + 5];
        val = lim > 0 ? w.plasticStrain(t) / lim : 0;
      } else {
        // stress: Frobenius norm of the elastic stress relative to the body's toughness
        val = Math.sqrt(w.sNorm2[t]) / w.bodies[w.tetBody[t]].material.toughness;
      }
      for (let k = 0; k < 4; k++) { const n = tet[4 * t + k]; out[n] += val; cnt[n]++; }
    }
    for (let n = 0; n < N; n++) if (cnt[n] > 0) out[n] /= cnt[n];
    return out;
  }

  /**
   * Everything a renderer needs for the current state. The typed arrays are
   * fresh copies (so they can be transferred to another thread).
   */
  frame() {
    const w = this.world;
    this.fragments.syncPositions();
    const N = w.nNodes;
    const pos = new Float32Array(3 * N);
    const x = w.x;
    for (let i = 0; i < 3 * N; i++) pos[i] = x[i];

    let topo = null;
    if (this._topoSent !== w.topologyVersion) { topo = this._topology(); this._topoSent = w.topologyVersion; }

    const nb = w.balls.length;
    const balls = new Float32Array(8 * nb);
    for (let i = 0; i < nb; i++) {
      const b = w.balls[i];
      balls[8 * i] = b.pos[0]; balls[8 * i + 1] = b.pos[1]; balls[8 * i + 2] = b.pos[2]; balls[8 * i + 3] = b.radius;
      balls[8 * i + 4] = b.vel[0]; balls[8 * i + 5] = b.vel[1]; balls[8 * i + 6] = b.vel[2]; balls[8 * i + 7] = b.live ? 1 : 0;
    }

    // fracture events since the last frame: x, y, z, overload ratio
    const ev = this.fracture.events;
    const events = new Float32Array(4 * (ev.length / 5));
    for (let i = 0, k = 0; i < ev.length; i += 5) { events[k++] = ev[i]; events[k++] = ev[i + 1]; events[k++] = ev[i + 2]; events[k++] = ev[i + 3]; }
    ev.length = 0;

    const scalar = this.viewMode === 'material' ? null : this._scalar(this.viewMode);
    return { time: w.time, nNodes: N, pos, scalar, mode: this.viewMode, topo, balls, events, stats: this.stats(), busy: this.busy() };
  }

  /** Force the next frame to carry the surface triangle lists again. */
  resendTopology() { this._topoSent = -1; }

  static transferables(frame) {
    const list = [frame.pos.buffer, frame.balls.buffer, frame.events.buffer];
    if (frame.scalar) list.push(frame.scalar.buffer);
    if (frame.topo) list.push(frame.topo.skin.buffer, frame.topo.flat.buffer, frame.topo.flatKind.buffer);
    return list;
  }
}
