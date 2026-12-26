import { check, summary } from './harness.js';
import { Engine } from '../src/engine.js';
import { getMaterial } from '../src/sim/materials.js';

// The same sequence exercises the fallback in JS shells and the module
// worker when this test is loaded in a browser.
const config = { material: getMaterial('glass'), wall: { h: 0.03 } };
const frames = [];
const engine = new Engine((frame) => {
  frames.push(frame);
  if (engine.pending) return;
  if (frames.length === 4) {
    const [initial, shot, mode, tick] = frames;
    check(initial.mode === 'solver' && initial.balls.length === 0, 'reset supersedes pending work');
    check(initial.topo?.skin.length > 0 && !shot.topo && !mode.topo, 'only new topology is sent');
    check(shot.busy && shot.balls.length === 8, 'queued shot starts the lane');
    check(mode.mode === 'stress' && mode.scalar.length === mode.nNodes, 'mode change updates scalar data');
    check(tick.time > 0 && tick.stats.steps === 1, 'repeated ticks coalesce while busy');
    engine.advance(1e-5);
    return;
  }
  if (frames.length === 5) {
    check(frame.time === frames[3].time, 'slow playback retains substep overshoot');
    engine.reset({...config,drop:{height:.5,tilt:32}});
    engine.drop();
    engine.advance(.1);
    return;
  }
  const [held, released, falling] = frames.slice(5);
  check(!held.busy && !held.stats.drop.released && !held.balls.length, 'reset prepares an unclamped drop');
  check(released.busy && released.stats.drop.released && falling.time === .1 &&
    Math.abs(held.pos[1]-falling.pos[1]-.04905)<1e-6, 'queued release and advance preserve free fall');
  engine.reset(config);
  engine.dispose();
  check(!engine.pending, 'dispose cancels pending work');
  summary('engine_test');
}, (error) => { throw error; });

engine.reset(config);
engine.shoot();
engine.reset(config, 'solver');
engine.shoot({ speed: 12 });
engine.setMode('stress');
for (let i = 0; i < 20; i++) engine.advance(1e-5);
check(engine.pending, 'commands are asynchronous');
