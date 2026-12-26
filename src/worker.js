import { Session } from './engine.js';
import { LaneSim } from './sim/lane.js';

const session = new Session();
self.onmessage = ({ data }) => {
  const result = session.run(data);
  const frame=result.frame;
  const updates=frame?.targets??[frame];
  self.postMessage(result, updates.filter(Boolean).flatMap(LaneSim.transferables));
};
