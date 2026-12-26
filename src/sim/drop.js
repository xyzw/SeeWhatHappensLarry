// Release an intact target from rest. The pose changes only the current
// coordinates. Rest shapes and cached element frequencies remain reusable.
export const DEFAULT_DROP = {height:1, tilt:18};

export function placeForDrop(w, shape, options) {
  const {height, tilt} = {...DEFAULT_DROP, ...options};
  if (!(height > 0 && Number.isFinite(height) && Number.isFinite(tilt) && w.gravity > 0)) {
    throw new RangeError('A drop needs a positive height and gravity, and a finite tilt.');
  }
  const angle = tilt * Math.PI / 180, c = Math.cos(angle), s = Math.sin(angle);
  const x = w.x;
  let bottom = Infinity, top = -Infinity, left = Infinity, right = -Infinity;
  let back = Infinity, front = -Infinity;
  for (let j = 0; j < 3*w.nNodes; j += 3) {
    const a = x[j], b = x[j+1], d = x[j+2];
    if (shape === 'plate') {
      // About X so that 90 degrees gives a face-first landing.
      x[j+1] = c*b - s*d;
      x[j+2] = s*b + c*d;
    } else {
      x[j] = c*a - s*b;
      x[j+1] = s*a + c*b;
    }
    bottom = Math.min(bottom,x[j+1]); top = Math.max(top,x[j+1]);
    left = Math.min(left,x[j]); right = Math.max(right,x[j]);
    back = Math.min(back,x[j+2]); front = Math.max(front,x[j+2]);
  }
  for (let j = 0; j < 3*w.nNodes; j += 3) {
    x[j] -= (left + right) / 2;
    x[j+1] += w.groundY + height - bottom;
    x[j+2] -= (back + front) / 2;
  }
  return {
    height, tilt, span:top-bottom, width:right-left, depth:front-back,
    flightTime:Math.sqrt(2*height/w.gravity), speed:Math.sqrt(2*w.gravity*height),
  };
}

// Uniform gravity translates the entire, non-spinning body without strain.
// Stop exactly at first contact, even for a short fall below the usual
// debris wake threshold. From that instant each node sees the floor.
export function fallToContact(w, drop, target, impact=null) {
  const time = Math.min(target, drop.flightTime);
  const body = w.fragments.rigids[0];
  body.com[1] = drop.startY - .5*w.gravity*time*time;
  body.vel[1] = -w.gravity*time;
  body.synced = false;
  w.dtLast = time - w.time;
  w.time = time;
  w.stepCount++;
  if (time === drop.flightTime) {
    if (impact) impact.land(body);
    else w.fragments.thaw(body);
  }
}
