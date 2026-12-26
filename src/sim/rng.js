// Small deterministic PRNG (mulberry32). Every random choice in the simulator
// goes through one of these so that a (scene, seed) pair always reproduces
// the same mesh and the same fracture pattern.

export function mulberry32(seed) {
  let a = seed >>> 0;
  return function rand() {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Cheap integer hash -> [0,1). Used for per-node material variation so that
// values are stable when nodes are duplicated by fracture.
export function hash01(i, seed = 0) {
  let h = (i ^ (seed * 0x9e3779b1)) | 0;
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}
