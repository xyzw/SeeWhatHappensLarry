import { LaneSim } from './sim/lane.js';
import { RoomSim } from './sim/room.js';

// Shared by the worker and the main-thread fallback. Only simulation data
// crosses the worker boundary, never the lane or its mutable solver arrays.
export class Session {
  run(command) {
    try {
      switch (command.type) {
        case 'reset':
          this.lane = command.config.room ? new RoomSim() : new LaneSim(command.config, this.cache ??= {});
          this.lane.viewMode = command.mode;
          this.target = 0;
          break;
        case 'shoot':
          this.lane.shoot(command.shot);
          break;
        case 'drop':
          this.lane.drop();
          break;
        case 'mode':
          this.lane.viewMode = command.mode;
          break;
        case 'advance':
          // Carry substep overshoot forward for slow playback. Discard any
          // backlog after exhausting the budget during an expensive impact.
          this.target = Math.min(this.target, this.lane.time) + command.delta;
          this.lane.advance(this.target, command.budget);
          break;
      }
      return { frame: this.lane.frame() };
    } catch (error) {
      return { error: error.message };
    }
  }
}

// One command in flight. Deliver every frame in order, including the ones
// with new topology, until a reset supersedes the entire previous lane.
export class Engine {
  constructor(onFrame, onError = console.error) {
    this.onFrame = onFrame;
    this.onError = onError;
    this.queue = [];
    this.local = new Session();
    try {
      this.worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
    } catch {
      return; // Worker unavailable or blocked by the page's security policy.
    }
    this.worker.onmessage = ({ data }) => this._receive(data);
    this.worker.onerror = (event) => {
      event.preventDefault();
      if (!this.worker) return;
      this.worker.terminate();
      this.worker = null;
      // A module load failure can be asynchronous. Replay the initial reset
      // locally, preserving any shots queued while the worker was loading.
      if (this.current?.type === 'reset') this._runLocal();
      else if (this.current) this._receive({ error: event.message || 'Simulation worker stopped' });
    };
  }

  get pending() { return !!this.current || this.queue.length > 0; }

  reset(config, mode = 'material') {
    this.queue.length = 0;
    if (this.current) this.current.stale = true;
    this._send({ type: 'reset', config, mode });
  }

  shoot(shot) { this._send({ type: 'shoot', shot }); }
  drop() { this._send({ type: 'drop' }); }
  setMode(mode) { this._send({ type: 'mode', mode }); }

  advance(deltaSeconds, budgetMs = 12) {
    // Coalesce repeated animation ticks while the previous one is running.
    if (this.queue.at(-1)?.type === 'advance') this.queue.pop();
    this._send({ type: 'advance', delta: deltaSeconds, budget: budgetMs });
  }

  _send(command) {
    if (this.disposed) return;
    this.queue.push(command);
    this._dispatch();
  }

  _dispatch() {
    if (this.current || !this.queue.length) return;
    this.current = this.queue.shift();
    if (!this.worker) return this._runLocal();
    try {
      this.worker.postMessage(this.current);
    } catch (error) {
      // A non-cloneable config should report an error, never wedge pending.
      queueMicrotask(() => this._receive({ error: error.message }));
    }
  }

  _runLocal() {
    setTimeout(() => {
      if (!this.disposed) this._receive(this.current.stale ? {} : this.local.run(this.current));
    }, 0);
  }

  _receive({ frame, error }) {
    if (this.disposed) return;
    const { stale } = this.current;
    this.current = null;
    if (!stale && error !== undefined) {
      this.queue.length = 0;
      this.onError(new Error(error));
      return;
    }
    this._dispatch();
    if (!stale) this.onFrame(frame);
  }

  dispose() {
    this.disposed = true;
    this.worker?.terminate();
    this.worker = this.current = this.local = null;
    this.queue.length = 0;
  }
}
