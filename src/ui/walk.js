// First-person input for the gallery. Positions are metres, +Y is up and
// the camera looks down -Z at zero yaw. Walking stays on the XZ plane.
const RADIUS = .22;
const MAX_PITCH = Math.PI / 2 - .025;
const KEYS = new Set(['KeyW','KeyA','KeyS','KeyD','ShiftLeft','ShiftRight',
  'ArrowLeft','ArrowRight','ArrowUp','ArrowDown','Space','KeyR','Escape']);
const STUDIO_KEYS = new Set(['KeyP','Period','KeyM','KeyG','KeyC']);
const clamp = (x, limit) => Math.max(-limit, Math.min(limit, x));

export class WalkControls {
  constructor(canvas, camera, layout, actions = {}) {
    this.canvas = canvas;
    this.camera = camera;
    this.layout = layout;
    this.actions = actions;
    this.keys = new Set();
    this.listeners = [];
    this.locked = false;
    this.disposed = false;
    const doc = this.doc = canvas.ownerDocument;
    const win = doc.defaultView;
    this.guide = doc.getElementById('guide');
    this.touchAction = canvas.style.touchAction;
    canvas.style.touchAction = 'none';
    this.reset();

    // Capture before the studio's orbit, aim and keyboard handlers. Remove
    // exactly these listeners when the shared canvas goes back to the studio.
    const on = (target, name, fn) => {
      target.addEventListener(name, fn, true);
      this.listeners.push(() => target.removeEventListener(name, fn, true));
    };
    on(win, 'keydown', e => this._key(e, true));
    on(win, 'keyup', e => this._key(e, false));
    on(win, 'blur', e => { if (e.target === win) this.release(); });
    on(doc, 'visibilitychange', () => { if (doc.hidden) this.release(); });
    if (this.guide) on(this.guide, 'toggle', () => { if (this.guide.open) this.release(); });
    on(doc, 'pointerlockchange', () => {
      if (doc.pointerLockElement === canvas && (this._paused() || !this.wantLock)) this.release();
      else this._setLocked(doc.pointerLockElement === canvas);
    });
    on(doc, 'mousemove', e => {
      if (this.locked && !this._paused()) this._look(-e.movementX * .0022, -e.movementY * .0022);
    });
    for (const name of ['pointerdown','pointermove','pointerup','pointercancel','lostpointercapture']) {
      on(canvas, name, e => this._pointer(e));
    }
    on(canvas, 'click', e => {
      e.stopImmediatePropagation();
      if (e.button !== 0 || this._paused()) return;
      if (this.dragged) { this.dragged = false; return; }
      // Lock is optional. A rejected request must never swallow the shot.
      if (!this.locked && (e.pointerType || this.pointerType) !== 'touch') this.lock();
      (actions.strike ?? actions.throwBall)?.();
    });
    for (const name of ['wheel','contextmenu','dblclick']) {
      on(canvas, name, e => { e.stopImmediatePropagation(); e.preventDefault(); });
    }
  }

  _paused() { return this.disposed || this.doc.hidden || this.guide?.open || this.actions.paused?.(); }

  _key(e, down) {
    const code = e.code;
    if (!down) this.keys.delete(code);
    if (this._paused() || e.altKey || e.ctrlKey || e.metaKey) return;
    if (!KEYS.has(code) && !STUDIO_KEYS.has(code)) return;
    e.stopImmediatePropagation();
    // Keep native editing, range adjustments and keyboard button activation.
    if (!this.locked && code !== 'Escape' &&
        (e.target.matches?.('input,select,textarea,summary,[contenteditable]') ||
         (code === 'Space' && e.target.matches?.('button:focus-visible')))) return;
    e.preventDefault();
    if (!down || e.repeat) return;
    if (code === 'Escape') this.release();
    else if (code === 'Space') (this.actions.strike ?? this.actions.throwBall)?.();
    else if (code === 'KeyR') this.actions.reset?.();
    else if (KEYS.has(code)) this.keys.add(code);
  }

  _pointer(e) {
    e.stopImmediatePropagation();
    if (this._paused()) return;
    if (e.type === 'pointerdown') {
      if (e.button !== 0 || this.drag) return;
      this.dragged = false;
      this.pointerType = e.pointerType;
      if (this.locked) return;
      // The on-screen joystick may already own the primary touch.
      this.drag = { id:e.pointerId, x:e.clientX, y:e.clientY };
      if (e.isTrusted) this.canvas.setPointerCapture(e.pointerId);
      return;
    }
    const drag = this.drag;
    if (!drag || drag.id !== e.pointerId) return;
    if (e.type === 'pointercancel' || e.type === 'lostpointercapture') {
      this.drag = null;
      this.dragged = true;
      return;
    }
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    if (this.dragged || dx * dx + dy * dy > 16) {
      this.dragged = true;
      const scale = this.pointerType === 'touch' ? 2.6 / Math.max(320, this.canvas.clientHeight) : .003;
      this._look(-dx * scale, -dy * scale);
      drag.x = e.clientX;
      drag.y = e.clientY;
    }
    if (e.type === 'pointerup') this.drag = null;
  }

  _look(yaw, pitch) {
    const r = this.camera.rotation;
    r.set(clamp(r.x + pitch, MAX_PITCH), r.y + yaw, 0, 'YXZ');
    this.dirty = true;
  }

  lock() {
    if (this._paused() || this.locked || !this.canvas.requestPointerLock) return;
    this.wantLock = true;
    try {
      // Some browsers return void, others a promise. Escape or leaving the
      // gallery may also race an outstanding request.
      this.canvas.requestPointerLock()?.then(() => {
        if (!this.wantLock && this.doc.pointerLockElement === this.canvas) this.doc.exitPointerLock();
      }).catch(() => {});
    } catch { /* Drag and the arrow keys remain available without lock. */ }
  }

  _setLocked(locked) {
    if (locked === this.locked) return;
    this.locked = locked;
    if (!locked) this._clear();
    this.actions.lockChanged?.(locked);
  }

  _clear() {
    this.keys.clear();
    this.moveX = this.moveZ = this.vx = this.vz = 0;
    if (this.drag) {
      const id = this.drag.id;
      this.drag = null;
      this.dragged = true;
      if (this.canvas.hasPointerCapture(id)) this.canvas.releasePointerCapture(id);
    }
  }

  reset() {
    this._clear();
    const s = this.layout.spawn;
    this.camera.position.set(s.x, s.y, s.z);
    this.camera.rotation.set(s.pitch, s.yaw, 0, 'YXZ');
    this.dirty = true;
  }

  release() {
    this.wantLock = false;
    this._clear();
    if (this.doc.pointerLockElement === this.canvas) this.doc.exitPointerLock();
    this._setLocked(false);
  }

  dispose() {
    this.disposed = true;
    this.release();
    for (const remove of this.listeners) remove();
    this.listeners.length = 0;
    this.canvas.style.touchAction = this.touchAction;
  }

  /** Joystick axes moveX (right) and moveZ (forward) range from -1 to 1. */
  update(seconds) {
    if (this.disposed) return false;
    if (this._paused()) { this.release(); return false; }
    const dt = Math.min(.25, Math.max(0, seconds));
    const keys = this.keys;
    const yaw = keys.has('ArrowLeft') - keys.has('ArrowRight');
    const pitch = keys.has('ArrowUp') - keys.has('ArrowDown');
    if (yaw || pitch) this._look(2.1 * dt * yaw, 1.65 * dt * pitch);
    const x = this.moveX + keys.has('KeyD') - keys.has('KeyA');
    const z = this.moveZ + keys.has('KeyW') - keys.has('KeyS');
    const speed = (keys.has('ShiftLeft') || keys.has('ShiftRight') ? 4.2 : 2.3) / Math.max(1, Math.hypot(x,z));
    const angle = this.camera.rotation.y;
    const c = Math.cos(angle), s = Math.sin(angle);
    const tx = speed * (c*x - s*z), tz = speed * (-s*x - c*z);
    // Integrate exponential acceleration exactly over the frame.
    const tau = .07, ease = -Math.expm1(-dt / tau);
    const dx = tx * dt + (this.vx - tx) * tau * ease;
    const dz = tz * dt + (this.vz - tz) * tau * ease;
    this.vx += (tx - this.vx) * ease;
    this.vz += (tz - this.vz) * ease;
    if (Math.abs(this.vx) < 1e-4) this.vx = 0;
    if (Math.abs(this.vz) < 1e-4) this.vz = 0;
    const p = this.camera.position, px = p.x, pz = p.z;
    // Small steps keep diagonal motion close to the corners. Sweeping each
    // axis separately lets a blocked player slide along the other axis.
    const steps = Math.ceil(Math.max(Math.abs(dx), Math.abs(dz)) / .1);
    for (let i = 0; i < steps; i++) this._walk(dx / steps, dz / steps);
    const changed = this.dirty || p.x !== px || p.z !== pz;
    this.dirty = false;
    return changed;
  }

  _walk(dx, dz) {
    const { width, depth, stands, centerZ = 0 } = this.layout, p = this.camera.position;
    // Clamp in world coordinates. Subtracting an offset and adding it
    // back can round a free step and make the contact test below fire.
    const desiredX = p.x + dx, desiredZ = p.z + dz;
    const zLimit = depth / 2 - RADIUS;
    let x = clamp(desiredX, width / 2 - RADIUS);
    let z = Math.max(centerZ - zLimit, Math.min(centerZ + zLimit, desiredZ));
    for (const stand of stands) {
      const hx = (stand.hx ?? stand.half) + RADIUS;
      const hz = (stand.hz ?? stand.half) + RADIUS;
      if (p.z <= stand.z - hz || p.z >= stand.z + hz) continue;
      if (p.x <= stand.x - hx) x = Math.min(x, stand.x - hx);
      if (p.x >= stand.x + hx) x = Math.max(x, stand.x + hx);
    }
    for (const stand of stands) {
      const hx = (stand.hx ?? stand.half) + RADIUS;
      const hz = (stand.hz ?? stand.half) + RADIUS;
      if (x <= stand.x - hx || x >= stand.x + hx) continue;
      if (p.z <= stand.z - hz) z = Math.min(z, stand.z - hz);
      if (p.z >= stand.z + hz) z = Math.max(z, stand.z + hz);
    }
    if (x !== desiredX) this.vx = 0;
    if (z !== desiredZ) this.vz = 0;
    p.x = x;
    p.z = z;
  }
}
