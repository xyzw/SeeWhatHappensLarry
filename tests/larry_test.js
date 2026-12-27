import { Job, INVENTORY, QUOTA, LETTERS, cash } from '../src/game/job.js';
import { check, summary } from './harness.js';

const stock = job => Object.fromEntries(job.stock.map(item => [item.id, item]));
const target = (value, kind = 'glass') => ({kind, value, hits:0});
const wreck = (job, item) => job.strike({item, hits:0});

function checkFinished(job, result) {
  const displayed = job.stock.find(item => item.state === 'display');
  const panel = target(200, 'metal');
  const before = JSON.stringify(job);
  check(job.state === result && displayed && job.items.length &&
    !job.take(displayed) && job.pawn() === 0 && wreck(job, displayed) === 0 &&
    job.strike(panel) === 0 && panel.hits === 0 && JSON.stringify(job) === before,
    'a ' + result + ' job freezes pickups, sales, damage and payout');
}

{
  const job = new Job(), other = new Job();
  const {stereo, camera, vase} = stock(job), foreign = stock(other).camera;
  check(QUOTA === 600 && job.possible === 1205 && cash(job.possible) === '$1,205' && cash(0) === '$0',
    'the initial stock covers the pawn quota and cash uses whole US dollars');
  check(job.state === 'active' && job.stock.length === 7 && Object.keys(stock(job)).length === 7 &&
    job.stock.every(item => item.state === 'display') && !job.items.length && !job.sold.length &&
    [job.pressure, job.payment, job.smashed, job.swings, job.seconds, job.sales, job.offer].every(v => v === 0),
    'a new job starts with seven distinct valuables and empty counters');
  check(!job.take(foreign) && !job.take({...camera}) && !wreck(job, foreign) && other.take(foreign),
    'a lookalike or an item from another run cannot be taken or wrecked');
  check(job.take(camera) && !job.take(camera) && job.take(stereo) && job.offer === 420 &&
    job.items.length === 2 && !job.sales && !wreck(job, camera),
    'pickup reserves a single offer and protects the item from damage');
  check(job.pawn([camera, camera, foreign, vase]) === 240 && job.sales === 240 &&
    job.sold.length === 1 && job.sold[0] === camera && job.offer === 180 && other.offer === 240,
    'partial sales ignore duplicates, foreign items and stock still on display');
  check(!job.take(camera) && !wreck(job, camera) && job.pawn() === 180 && job.pawn() === 0 &&
    job.sales === 420 && job.offer === 0 && job.possible === 1205,
    'selling the rest settles each item once and preserves the attainable total');
  check(wreck(job, vase) === 22 && !wreck(job, vase) && !job.take(vase) && !job.pawn([vase]) &&
    vase.state === 'lost' && job.pressure === 22 && job.smashed === 1 && job.possible === 1125,
    'wrecking a valuable earns pressure once and permanently removes its resale value');
  check(INVENTORY.every(item => !('state' in item)) && other.possible === 1205 && !other.pressure,
    'taking, selling and breaking valuables leave the catalog and other jobs intact');
}

{
  const job = new Job(), glass = target(10), panel = target(500, 'metal');
  check(job.strike(glass) === 9 && job.strike(glass) === 0 && glass.hits === 1,
    'a low-value breakable pays the minimum and cannot be farmed');
  check([1,2,3,4].map(() => job.strike(panel)).join() === '21,14,8,0' && panel.hits === 3 &&
    job.smashed === 2 && job.pressure === 52,
    'metal takes three diminishing hits at the capped value and counts as one smashed target');
}

{
  const job = new Job();
  for (const [value, pressure, payment] of [
    [170,17,0], [160,33,0], [120,45,200], [210,66,200], [120,78,400], [210,99,400],
  ]) {
    job.strike(target(value));
    check(job.pressure === pressure && job.payment === payment,
      'Larry has paid ' + cash(payment) + ' at ' + pressure + '% pressure');
  }
  check(job.strike(target(200)) === 1 && job.pressure === 100 && job.payment === QUOTA &&
    job.state === 'active', 'pressure caps at 100 and full payment alone cannot win');
  const exact = new Job();
  for (const value of [170,170]) exact.strike(target(value));
  check(exact.pressure === 34 && exact.payment === 200, 'the first installment arrives at 34%');
  for (const value of [120,210]) exact.strike(target(value));
  check(exact.pressure === 67 && exact.payment === 400 && LETTERS.length === 4,
    'the second installment arrives at 67% and the pager has a message for each payment level');
}

{
  const job = new Job(), {stereo, trophy, guitar, camera, tv, amp, vase} = stock(job);
  for (const item of [camera,tv,amp,vase]) wreck(job, item);
  check(job.possible === QUOTA && job.state === 'active' && job.pressure === 88,
    'a job stays winnable with exactly the quota left on display');
  job.strike(target(120));
  for (const item of [stereo,trophy,guitar]) job.take(item);
  check(job.payment === QUOTA && job.offer === QUOTA && job.state === 'active' &&
    job.pawn() === QUOTA && job.state === 'won',
    'with Larry paid up the player must still pawn the bag to win');
}

{
  const job = new Job(), {camera, guitar, vase, stereo} = stock(job);
  for (const item of [camera,guitar,vase]) job.take(item);
  check(job.pawn() === 645 && job.sales === 645 && job.state === 'active',
    'the pawn shop pays the full offer above quota and Larry still owes his share');
  job.take(stereo);
  for (let i = 0; i < 5; i++) job.strike(target(200));
  checkFinished(job, 'won');
}

{
  const job = new Job(), {stereo, camera, tv, amp, guitar} = stock(job);
  job.take(stereo);
  job.pawn();
  job.take(camera);
  for (const item of [tv,amp,guitar]) wreck(job, item);
  check(job.sales === 180 && job.offer === 240 && job.possible === 595 && job.state === 'lost',
    'falling five dollars short ends the job even with sold and bagged items');
  checkFinished(job, 'lost');
}

summary('larry_test');
