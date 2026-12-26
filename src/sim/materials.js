// Material model parameters.
//
// The constitutive model is the one used by O'Brien & Hodgins (SIGGRAPH 99)
// and O'Brien, Bargteil & Hodgins (SIGGRAPH 2002):
//
//   * Green strain, linear isotropic stress-strain law (Lame constants
//     lambda, mu) and a strain-rate proportional viscous stress (phi, psi).
//   * An optional extension for soft solids relaxes a fraction of the
//     shear stress over time using a single Maxwell branch.
//   * von Mises plasticity on the elastic strain deviation with an elastic
//     limit gamma1 and a plastic limit gamma2, after which the material is
//     elastic again and eventually tears.
//   * Fracture where the separation tensor's largest eigenvalue exceeds the
//     toughness tau.
//
// Like the papers, the stiffness used here is far below that of the real
// material (their glass uses lambda = mu = 1.04e8 Pa; real glass is ~3e10).
// What makes a material look like glass or like steel is not its absolute
// stiffness but the ratios: failure strain, elastic limit vs. plastic limit,
// and the impact energy relative to the energy the plate can absorb. Keeping
// the stiffness low keeps the explicit time step large enough to be
// interactive. The projectile is light for the same reason.
//
// gamma1 and gamma2 follow the papers' strain convention, eps = F^T F - I
// (no factor 1/2), so the Figure 3 values of the 2002 paper can be typed in
// directly. Toughness is in Pa: frakture normalises the separation tensor by
// the node's projected star area, which makes it a mesh-independent tensile
// stress (see fracture.js).

/** Lame constants from Young's modulus and Poisson's ratio. */
export function lame(young, poisson) {
  return {
    lambda: (young * poisson) / ((1 + poisson) * (1 - 2 * poisson)),
    mu: young / (2 * (1 + poisson)),
  };
}

/** Uniaxial yield stress implied by gamma1 (paper convention) and mu. */
export function yieldStress(mu, gamma1) {
  // |dev(E)| = gamma1/2 at yield; for uniaxial stress sigma = sqrt(3/2) * 2 mu |dev(E)|
  return Math.sqrt(1.5) * mu * gamma1;
}

const BASE = {
  poisson: 0.25,
  damping: 0.25,        // damping ratio of the stiffest mesh mode (sets phi, psi)
  toughnessVar: 0.25,   // +- relative scatter of nodal toughness (flaws)
  gamma1: 0,
  gamma2: 0,
  tipFactor: 1,         // toughness multiplier at a crack front (< 1: cracks run)
  friction: 0.45,
  restitution: 0.05,
  relaxation: 0,        // fraction of the shear modulus that relaxes under held strain
  relaxTime: .08,       // seconds, active when relaxation > 0
};

/**
 * Presets. `young` [Pa], `density` [kg/m^3], `toughness` [Pa].
 * `look` is consumed by the renderer only.
 */
export const MATERIALS = {
  glass: {
    ...BASE,
    label: 'Glass',
    blurb: 'Shatters into sharp pieces without a permanent dent.',
    young: 2.6e8, poisson: 0.25, density: 2588,   // lambda = mu = 1.04e8 as in O\'Brien & Hodgins 1999
    toughness: 3.2e5,
    damping: 0.2,
    look: { kind: 'glass', color: 0xcfe9e6, crack: 0xe9f6f3 },
  },
  ceramic: {
    ...BASE,
    label: 'Ceramic',
    blurb: 'Breaks into fewer, larger shards than glass.',
    young: 3.2e8, poisson: 0.22, density: 2400,
    toughness: 7.5e5,
    toughnessVar: 0.3,
    damping: 0.3,
    look: { kind: 'ceramic', color: 0xf1ede4, crack: 0xc9a98a },
  },
  acrylic: {
    ...BASE,
    label: 'Acrylic (PMMA)',
    blurb: 'A stiff plastic that gives a little before cracking.',
    young: 1.6e8, poisson: 0.35, density: 1180,
    toughness: 1.3e6,
    gamma1: 0.012, gamma2: 0.02,
    toughnessVar: 0.2,
    damping: 0.35,
    look: { kind: 'acrylic', color: 0xff7a59, crack: 0xffd9cf },
  },
  castIron: {
    ...BASE,
    label: 'Cast iron',
    blurb: 'A brittle metal that breaks into chunky fragments.',
    young: 4.5e8, poisson: 0.26, density: 7200,
    toughness: 1.5e6,
    gamma1: 0.004, gamma2: 0.008,
    damping: 0.3,
    look: { kind: 'metal', color: 0x4a4d52, crack: 0x8f949b, roughness: 0.62 },
  },
  aluminum: {
    ...BASE,
    label: 'Aluminium',
    blurb: 'Dents first, then tears along a few long cracks.',
    young: 2.4e8, poisson: 0.33, density: 2700,
    toughness: 1.15e6,
    gamma1: 0.004, gamma2: 0.16,
    toughnessVar: 0.15,
    damping: 0.3,
    look: { kind: 'metal', color: 0xc9ced6, crack: 0xeef1f5, roughness: 0.38 },
  },
  steel: {
    ...BASE,
    label: 'Mild steel',
    blurb: 'Takes a deep dent and can peel back around a hole.',
    young: 4.2e8, poisson: 0.3, density: 7850,
    toughness: 2.4e6,
    gamma1: 0.003, gamma2: 0.42,
    toughnessVar: 0.12,
    damping: 0.3,
    look: { kind: 'metal', color: 0x8d949c, crack: 0xd5dae0, roughness: 0.42 },
  },
  lead: {
    ...BASE,
    label: 'Lead',
    blurb: 'A soft metal that keeps a deep impression of the ball.',
    young: 1.0e8, poisson: 0.4, density: 11340,
    toughness: 5.0e5,
    gamma1: 0.0012, gamma2: 0.48,
    toughnessVar: 0.1,
    damping: 0.35,
    look: { kind: 'metal', color: 0x6f7480, crack: 0xb9bdc7, roughness: 0.7 },
  },
  polycarbonate: {
    ...BASE,
    label: 'Polycarbonate',
    blurb: 'A tough plastic that stretches a long way before tearing.',
    young: 1.2e8, poisson: 0.37, density: 1200,
    toughness: 2.6e6,
    gamma1: 0.03, gamma2: 0.4,
    toughnessVar: 0.12,
    damping: 0.4,
    look: { kind: 'acrylic', color: 0x58b7ff, crack: 0xe4f3ff },
  },
  clay: {
    ...BASE,
    label: 'Clay',
    blurb: 'Yields under a light blow and holds its new shape.',
    young: 6.0e7, poisson: 0.3, density: 1900,
    toughness: 2.2e5,
    gamma1: 0.002, gamma2: 0.3,
    toughnessVar: 0.2,
    damping: 0.45,
    look: { kind: 'matte', color: 0xb8674a, crack: 0xd08a6a },
  },
  copper: {
    ...BASE, label:'Annealed copper',
    blurb:'Yields early and keeps a rounded, permanent dent.',
    young:2.1e8, poisson:.34, density:8960, toughness:1.55e6,
    gamma1:.0016, gamma2:.46, toughnessVar:.1, damping:.31, rebound:.07,
    look:{kind:'metal',color:0xd88355,crack:0xffbc91,roughness:.31},
  },
  brass: {
    ...BASE, label:'Brass',
    blurb:'Holds its shape longer than copper and tears at smaller strains.',
    young:2.9e8, poisson:.33, density:8500, toughness:1.85e6,
    gamma1:.006, gamma2:.115, toughnessVar:.14, damping:.26, rebound:.17,
    look:{kind:'metal',color:0xe1b14c,crack:0xffdf87,roughness:.28},
  },
  tin: {
    ...BASE, label:'Tin',
    blurb:'Soft metal that creases readily and retains the impression.',
    young:8.5e7, poisson:.36, density:7310, toughness:8.8e5,
    gamma1:.001, gamma2:.38, toughnessVar:.14, damping:.42, rebound:.035,
    look:{kind:'metal',color:0xcedbd7,crack:0xecfff7,roughness:.58},
  },
  abs: {
    ...BASE, label:'ABS plastic',
    blurb:'Stiff plastic that yields around the strike and can tear under repeated hits.',
    young:1.45e8, poisson:.35, density:1050, toughness:1.7e6,
    gamma1:.018, gamma2:.095, damping:.32, rebound:.21,
    look:{kind:'acrylic',color:0x9a76eb,crack:0xe3d8ff,roughness:.34},
  },
  nylon: {
    ...BASE, label:'Nylon',
    blurb:'Tough, flexible plastic with some recovery and a permanent set.',
    young:9.5e7, poisson:.36, density:1140, toughness:2.3e6,
    gamma1:.027, gamma2:.27, damping:.36, rebound:.29, relaxation:.22, relaxTime:.035,
    look:{kind:'acrylic',color:0xf3e6bb,crack:0xfff9e6,roughness:.46},
  },
  hdpe: {
    ...BASE, label:'High-density polyethylene',
    blurb:'Soft plastic that draws into a persistent dent before tearing.',
    young:6.4e7, poisson:.39, density:950, toughness:1.72e6,
    gamma1:.012, gamma2:.48, damping:.41, rebound:.08, relaxation:.28, relaxTime:.09,
    look:{kind:'acrylic',color:0x5edba3,crack:0xc8ffe8,roughness:.42},
  },
  tpu: {
    ...BASE, label:'Thermoplastic polyurethane',
    blurb:'Flexible plastic that springs back but can take a set after a hard hit.',
    young:4.8e7, poisson:.4, density:1200, toughness:3.4e6,
    gamma1:.075, gamma2:.38, damping:.44, rebound:.45, relaxation:.47, relaxTime:.055,
    look:{kind:'rubber',color:0x596de6,crack:0xadbfff,roughness:.4},
  },
  rubber: {
    ...BASE, label:'Rubber',
    blurb:'Strong rebound with quick recovery and no permanent flow.',
    young:3.6e7, poisson:.415, density:1120, toughness:4.8e6,
    damping:.3, rebound:.7, relaxation:.25, relaxTime:.019,
    look:{kind:'rubber',color:0x3c404b,crack:0x8a909d,roughness:.66},
  },
  silicone: {
    ...BASE, label:'Silicone rubber',
    blurb:'A soft elastomer that absorbs more energy and recovers more slowly than rubber.',
    young:2.6e7, poisson:.42, density:1090, toughness:3.8e6,
    damping:.5, rebound:.32, relaxation:.55, relaxTime:.072,
    look:{kind:'rubber',color:0xf46f88,crack:0xffb1bf,roughness:.41},
  },
  gel: {
    ...BASE, label:'Viscoelastic gel',
    blurb:'A soft solid that absorbs the blow and slowly returns to shape.',
    young:1.6e7, poisson:.41, density:1020, toughness:3.5e6,
    damping:.62, rebound:.06, relaxation:.79, relaxTime:.155,
    look:{kind:'gel',color:0x21c5c0,crack:0x96fff3,roughness:.14},
  },
  wax: {
    ...BASE, label:'Wax',
    blurb:'Takes a permanent impression and chips once the plastic limit is reached.',
    young:7.2e7, poisson:.32, density:920, toughness:5.4e5,
    gamma1:.004, gamma2:.06, damping:.44, rebound:.045,
    look:{kind:'gel',color:0xffb635,crack:0xffe69a,roughness:.52},
  },
  putty: {
    ...BASE, label:'Modelling putty',
    blurb:'Flows into a lasting dent with a slow, partial recovery.',
    young:2.1e7, poisson:.385, density:1540, toughness:1.1e6,
    gamma1:.002, gamma2:.5, damping:.64, rebound:.02, relaxation:.68, relaxTime:.18,
    look:{kind:'putty',color:0xd287b6,crack:0xf6c9e0,roughness:.71},
  },
};

// The eight walls of Figure 3 in O'Brien, Bargteil & Hodgins 2002. The paper
// gives gamma1 and gamma2 for each wall but not the elastic constants or the
// toughness, so those are shared guesses in the spirit of the 1999 table.
const OBRIEN_BASE = {
  ...BASE,
  young: 2.6e8, poisson: 0.25, density: 2588,
  toughness: 4.0e5,
  toughnessVar: 0.2,
  damping: 0.25,
  look: { kind: 'matte', color: 0x6a4fd0, crack: 0x9d88ee },
};
export const OBRIEN_FIG3 = [
  { gamma1: 0.0, gamma2: 0.0 },
  { gamma1: 0.001, gamma2: 0.006 },
  { gamma1: 0.0044, gamma2: 0.486 },
  { gamma1: 0.001, gamma2: 0.018 },
  { gamma1: 0.0022, gamma2: 0.486 },
  { gamma1: 0.001, gamma2: 0.162 },
  { gamma1: 0.00044, gamma2: 0.486 },
  { gamma1: 0.001, gamma2: 0.486 },
].map((g, i) => ({
  ...OBRIEN_BASE,
  ...g,
  label: `γ₁=${g.gamma1}  γ₂=${g.gamma2}`,
  blurb: i === 0 ? 'Purely brittle wall (top-left of Figure 3).' : 'Wall from Figure 3 of the 2002 paper.',
}));

export function getMaterial(key) {
  const m = MATERIALS[key];
  if (!m) throw new Error(`unknown material "${key}"`);
  return { ...m, key };
}
