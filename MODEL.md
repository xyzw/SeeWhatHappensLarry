# Frakture’s impact model

Frakture simulates how plates and hollow objects bend, yield and break when struck by a ball or dropped onto a rigid floor. Use it to compare failure patterns. The presets use reduced stiffness and illustrative strength values to keep the simulation interactive. They have no experimental calibration for predicting penetration speed, damage or safe loads.

## Choosing a solver

**Real-time** is the default for single targets and material comparisons. It estimates the response to an impulse, cuts the fine mesh, then moves the pieces as rigid bodies. Use **Adaptive FEM** or **Conservative FEM** for elastic waves, bending during contact, evolving plastic strain and crack propagation over time. The O’Brien Figure 3 experiment uses FEM and keeps separate solver and spacing selections.

### Real-time impact model

The design draws on [Parker and O’Brien’s real-time fracture work](https://graphics.berkeley.edu/papers/Parker-RTD-2009-08/Parker-RTD-2009-08.pdf#page=6) for separating geometric detail from the cost of deformation. [Sellán and colleagues](https://www.dgp.toronto.edu/projects/breaking-good/) show how precomputed fracture structure can support impact-dependent destruction. Frakture uses its own reduced spring model with the following approximations.

1. **Build the support graph.** [ImpulseGraph](src/sim/impulse.js) grows connected patches of triangular prisms from area-weighted seeds. Each patch collects its mass from actual tetrahedron volumes and density. A shared interface of area A and centroid spacing ℓ has shear stiffness μA/ℓ. Every mesh node still participates in contact and the exposed fracture surfaces follow the original prism boundaries. The patches limit the smallest piece and the set of possible crack paths.
2. **Find initial contact.** [Realtime](src/sim/realtime.js) checks swept spheres against the nodes of fixed targets. A depth interval rejects distant passes. A quadratic gives the first intersection along each short segment, following the [time of impact approach described by Catto](https://box2d.org/files/ErinCatto_ContinuousCollision_GDC2013.pdf#page=12). A lone first shot can prepare its contact load at launch. A second shot cancels that prediction. A drop can prepare its load before release because the object translates without spinning. Moving shards use discrete rigid contacts at steps of at most 1/360 s.
3. **Solve for impulse response.** Let q be the mass-weighted load footprint normalized to sum to one. Solve (M + h²K)u = q for velocity per unit impulse in the loading direction. M is the diagonal patch mass matrix and K is the weighted graph Laplacian. Eliminate clamped patches and use conjugate gradients with diagonal preconditioning, following the numerical approach in [Constrained Backward-Euler](https://graphics.cs.yale.edu/sites/default/files/dynamicdeformables.pdf#page=124). Stop when the preconditioned residual falls to 0.1% of its initial norm or after 96 iterations. The response interval h is a model parameter, 0.48 ms for a projectile and 1.14 ms for a drop. The longer interval spreads the load over more of the falling object. Neither value is the rendering interval.
4. **Break or yield.** The estimated normal impulse is J = (1 + e) v / (1/m + qᵀu), using closing speed v and zero inverse projectile mass for the floor. The shear strain estimate across a bond is hJ |uᵢ − uⱼ| / ℓ, with a lateral contribution from contact pressure. The elastic and plastic limits govern how much is retained as plastic strain before the remaining elastic stress is compared with the local strength. [A volume check](src/sim/dent.js) limits permanent dents to preserve at least 10% of each tetrahedron’s initial signed volume. One compressed element can limit the whole dent.
5. **Release pieces.** The solver labels connected patches across surviving bonds and duplicates shared nodes between separated pieces. Opposing transverse impulses distribute a share of the released spring energy. The combined transverse kinetic energy is limited to 45% of the energy stored in broken shear bonds. The rigid solver projects nodal velocities onto each free piece’s linear and angular motion. A projectile rebounds from an intact support. Later shots can fracture what remains attached. Impacts on detached pieces use rigid contact only.

Stress and plastic strain in this mode are patch estimates at impact. The model omits full tensor stresses, vibrations between hits and secondary breakup on landing. The sweep samples nodes, so a grazing hit between nodes can still be missed. Use FEM to study crack development. Both approaches omit collisions between fragments.

## First-person room

The [room layout](src/sim/layout.js) is 8 × 10 m with a 4 m ceiling. Eight specimens are clamped at their bases on separate stands. Each uses the Real-time solver with 15 mm mesh spacing and 12 mm wall thickness. A single worker runs [RoomSim](src/sim/room.js), keeping each mesh in its own local frame while all projectiles share world coordinates. Geometry updates only cross the worker boundary for changed exhibits. Walking, aiming and rendering stay on the main thread.

The crosshair picks visible triangles near the stands, including the edges of broken surfaces. Each 1.25 kg ball has a 47 mm radius. The throw originates slightly below and to the right of the eye. The solver selects a low ballistic arc through the picked point when it is in range. It then integrates the flight without further steering. Rapid throws can collide with earlier balls or hit fragments. The oldest ball is recycled after 16 throws.

Each step lasts at most 1/360 s. Swept contacts against the room boundaries, rectangular stands and the nodes of anchored specimens determine which obstacle is reached first. The ball and contact normal transform into the specimen's frame for the impact solve. The outgoing velocity transforms back into the room, so the same ball can continue to another object. Moving balls above 0.75 m/s can push free pieces aside through discrete rigid contact. Slower contacts with loose pieces are omitted to let piles settle.

Fragments collide with the floor, ceiling, perimeter walls and their own stand's top. The stand top acts as a one-sided surface, so a shard can slide off and land on the floor. Fragments can overlap each other, pass through other displays and cross the sides of stands. The player collides with stands and walls but does not push loose debris. [Room tests](tests/room_test.js) exercise off-axis throws, persistent damage, occlusion and settling.

## Target geometry

All targets use triangular prisms divided into three tetrahedra. The mesh spans the wall thickness, including the interior surfaces exposed by a crack. The seed controls how the prisms are divided. Projectile experiments hold nodes at the foot fixed. Drop experiments release every node.

| Target | Nominal height | Projectile clamp | Construction |
| --- | ---: | ---: | --- |
| Plate | 600 mm | Bottom 30 mm | A 500 mm wide seeded Delaunay mesh extruded along Z |
| Vase | 550 mm | Bottom 18 mm | Rounded belly, narrow neck and flared lip |
| Pot | 322 mm | Bottom 18 mm | Tapered body and broad collar |
| Bowl | 218 mm | Bottom 18 mm | Low, outward-curving wall |
| Sculpture | About 540 mm | Bottom 18 mm | Twisting loop with a hollow elliptical cross section |

The [vessels](src/sim/vessels.js) revolve cubic profiles about the vertical axis. An inward offset forms the inner surface and bottom. Adjacent rings can have different node counts to keep spacing roughly uniform. The [sculpture](src/sim/sculpture.js) sweeps an ellipse around a closed path. Both ends of each mesh seam share nodes. Its thickness setting measures the length of a through-wall edge, which can differ from the shortest distance between the two surfaces.

## Drop tests

The [drop setup](src/sim/drop.js) rotates the object about X for the plate and Z for the other targets. At 90° a plate lands flat and a vessel lands on its side. The vertical gap h is measured from the lowest mesh node in that pose to the floor. Rotation and translation leave the undeformed mesh and its material properties unchanged.

The object starts from rest with no spin. Gravity acts uniformly at g = 9.81 m/s². With air resistance omitted, every node descends by ½gt² without accumulating strain. The solver evaluates this motion directly up to first contact at t = √(2h/g). From 1 m the fall takes about 452 ms and reaches 4.43 m/s.

At contact the speed is √(2gh). Real-time applies the prepared impulse response. In FEM even short falls activate all tetrahedra with that downward velocity at every node. Contact with the rigid floor applies normal and friction impulses at the mesh nodes. The floor friction coefficient defaults to 0.5. Presets can specify a rebound coefficient for the target’s contacts with the floor and ball. Otherwise the defaults are 0.15 for the floor and 0.1 for the ball.

## The eight walls

The reference experiment comes from O’Brien, Bargteil and Hodgins, [*Graphical Modeling and Animation of Ductile Fracture*, Figure 3 (2002)](https://graphics.berkeley.edu/papers/Obrien-GMA-2002-08/Obrien-GMA-2002-08.pdf#page=3). Each wall is clamped at its base. The table gives the paper’s dimensionless pairs **(γ₁, γ₂)** in the original layout.

| Row | Left wall | Right wall |
| --- | --- | --- |
| 1 | (0, 0) | (0.001, 0.006) |
| 2 | (0.0044, 0.486) | (0.001, 0.018) |
| 3 | (0.0022, 0.486) | (0.001, 0.162) |
| 4 | (0.00044, 0.486) | (0.001, 0.486) |

The upper left wall is purely brittle. Compare rows 2–4 on the left to see how lowering **γ₁** makes permanent deformation begin earlier. Compare all four walls on the right to see how increasing **γ₂** allows more plastic deformation before further loading builds elastic stress. Reaching γ₂ alone does not break the plate.

[The presets](src/sim/materials.js) share Frakture’s own elastic constants, density, damping and strength settings for these eight cases. Keep the shot, thickness, mesh spacing and seed fixed to isolate the effect of plasticity. Exact crack paths and fragment counts depend on the mesh.

## What the FEM solvers compute

1. **Set up the impact.** [LaneSim](src/sim/lane.js) uses metres, seconds and kilograms with Y up. It releases the whole target as described above or fires a sphere from positive Z on a ballistic arc under gravity. The sphere’s initial kinetic energy is ½mv² joules. On a curved object, a click selects a point on the current mesh. The preview uses the first surface along the firing direction at those X and Y coordinates. The ball’s radius and surface slope can cause contact slightly before the marked point. Plate aiming retains the original front plane, even through holes.
2. **Deform and yield.** [World](src/sim/world.js) computes the deformation gradient F and Green strain E = (FᵀF − I)/2 in each tetrahedron. It subtracts the stored plastic strain to obtain elastic strain. When the magnitude of the shape-changing part of elastic strain exceeds γ₁/2, the excess goes into plastic strain, whose magnitude is capped at γ₂/2. The factors of two convert the paper’s strain convention to E. An isotropic elastic law and strain-rate damping give the internal forces. Symplectic Euler advances the nodes using lumped masses.
3. **Open cracks.** [Fracture](src/sim/fracture.js) separates the tensile and compressive contributions of elastic stress around a node, following O’Brien and Hodgins, [*Graphical Modeling and Animation of Brittle Fracture* (1999)](https://graphics.berkeley.edu/papers/Obrien-GMA-1999-08/Obrien-GMA-1999-08.pdf). The largest eigenvalue of the separation tensor divided by a local projected area gives a separation stress. If it exceeds the local strength, a graph cut looks for prism faces near the proposed fracture plane. Duplicating shared nodes lets those faces move apart. The parameter `toughness` is a strength in pascals, distinct from fracture toughness measured in Pa√m.
4. **Move the pieces.** [Fragments](src/sim/fragments.js) groups connected elements. Once deformation subsides, free pieces move as rigid bodies and clamped pieces stay fixed. Each rigid piece turns about its principal axes of inertia, one axis at a time (Touma and Wisdom, [*Lie–Poisson Integrators for Rigid Body Dynamics in the Solar System* (1994)](https://doi.org/10.1086/116931)). The rotation update preserves angular momentum in free flight. A sufficiently hard impact with the floor or a ball can reactivate the finite elements of a large piece. Each piece carries its elapsed time across the transition so it advances only once over that interval.

## Soft solids and stress relaxation

Rubber, silicone, gel, nylon, HDPE, TPU and modelling putty have a nonzero **Viscous share**. The first three have no plastic flow. The other four can retain a dent after the temporary deformation subsides. **Viscous share** is a fraction of the instantaneous shear stiffness. **Relaxation time** sets the time scale in milliseconds. Values are illustrative and independent of the numerical damping used to control mesh vibration. The model describes solids with a persistent elastic response and has no free liquid surface or fluid flow.

**FEM** uses a [standard linear solid](https://msecore.northwestern.edu/406/406text.pdf#page=80) for shear. For elastic strain A = E − Eₚ, let D be its trace-free part, α the viscous share and τ the relaxation time in seconds. Each tetrahedron stores a strain history H in material coordinates.

    τ dH/dt = D − H
    S = λ tr(A) I + 2μ (A − αH)

The bulk response remains elastic. For a sudden strain held constant, the shear modulus decays as μ[(1 − α) + α exp(−t/τ)]. After one τ, about 37% of the relaxing component remains. [World](src/sim/world.js) integrates H analytically for linearly changing D across a step. The instantaneous modulus sets the step limit. Internal forces, fracture tests and the stress view use the relaxed spring stress. The stored energy accounts for both springs. The [element tests](tests/viscoelastic_test.js) check held strain, unloading and dissipation. A rigid piece holds its shape until reactivated, when the history catches up assuming constant strain. Gravity, supports and settling can leave a bend even without plastic flow.

**Real-time** averages the shear modulus over the short response interval h. It approximates shape recovery with one exponentially decaying displacement field per piece. [Recovery](src/sim/recovery.js) smooths the patch response over neighboring nodes, separates the permanent and temporary dents, and adds overlapping hits. The temporary displacement decays with time constant τ until it is below 0.01 mm. Volume checks cover the full recovery path. Free pieces rotate with their displacements and keep their centre of mass. They use their initial post-impact inertia until recovery ends, when the solver updates the principal axes and inertia. The motion is an approximation without a separate energy balance for the recovering displacement. The stress view continues to show the impact estimate.

With the default 10 mm plate mesh, 12 mm thickness, seed 7 and a 2.1 kg ball at 9 m/s, the Real-time solver gave the following peak out-of-plane displacements in millimetres. Times are measured from contact. The [recovery tests](tests/recovery_test.js) check the decay and the retained deformation.

| Preset | At contact | After 100 ms | After 1.5 s |
| --- | ---: | ---: | ---: |
| Rubber | 15.6 | 0.1 | 0.0 |
| Silicone | 18.8 | 4.7 | 0.0 |
| Gel | 19.1 | 10.0 | 0.0 |
| Modelling putty | 19.0 | 17.0 | 14.3 |
| HDPE | 16.0 | 14.2 | 13.4 |
| TPU | 19.6 | 9.0 | 7.3 |

## Mesh and FEM time integration

**Focused meshes** are available for projectile impacts on plates. They use the selected target spacing inside a 72 mm radius around the first aim point. The spacing grows by 0.15 mm per millimetre beyond that disk, up to 25 mm. The triangulation stays fixed after launch. This gives detailed contact and smaller potential shards around the strike. Farther away, the larger elements change how waves travel and where cracks can run. Use a uniform mesh to study remote cracks or multiple impact sites.

**Step selection** starts with the highest small-strain vibration frequency of each three-tetrahedron prism. A crack cannot split a prism, so the fastest individual prism bounds the frequency of any assembly of those prisms in the linear model. The solver increases the lumped mass of selected stiff cells. The total added mass is limited to 2% of the original target mass on uniform meshes. On focused meshes that budget uses only the mass of the prisms whose centres lie inside the fine disk. Individual cells can receive a larger percentage. A reset reuses the last mesh and its rest frequencies when the geometry, elastic constants and density match.

At each force evaluation, the solver estimates how much the current elastic stretch, tension and accumulated plastic strain raise each cell’s frequency. It shortens the step if this exceeds the allowance in the nominal limit. Fracture tests run on a separate simulated-time schedule tied to the material and mesh. The solver screens for highly stressed elements and can reuse a recent separation test when surrounding stresses have changed little. This screening is approximate.

**Adaptive** uses a safety factor of 0.9 and smooths the rate of total Green strain used in the viscous stress. With h the preceding step, τ half the nominal FEM step and R the strain rate, the update is

    Rₙ = (Eₙ − Eₙ₋₁ + τ Rₙ₋₁) / (h + τ).

The first force evaluation for a new or reactivated element uses the velocity gradient. For a fixed step, an alternating signal passes through the filter with gain h/(h + 2τ). The step estimate uses a gain of one half for this limiting mode. This permits a longer step while retaining the response to slow loading. **Conservative** uses the direct velocity gradient throughout and a safety factor of 0.65. Both methods remain explicit and conditionally stable. The frequency estimate describes small motions, and strong impacts, yielding and rapidly changing contact can alter the response. Compare both modes on the same seed when studying sensitivity.

Rigid motion uses a separate clock. Adaptive mode allows up to 0.8 ms between updates in free flight, with a shorter interval near balls or substantial landings. Conservative mode uses 0.4 ms. Settling and contact forces use elapsed simulated time.

## Reading the results

- **Stress** shows the elastic stress tensor’s Frobenius norm divided by the preset strength, averaged at nodes. Compression also contributes. A value of one does not guarantee a crack, since the failure test uses the directional separation stress and locally varying strength.
- **Plastic strain** shows the fraction of the plastic limit reached, averaged at nodes. Purely brittle plates show zero throughout.
- **FEM step limit** is the nominal ceiling for the selected plate. **Last FEM step** reports the most recent deformable update. It can remain visible even after **Active elements** reaches zero. A frame can cover many steps. During fracture, simulated time can advance more slowly than wall time even when the display is responsive.

## Main approximations

Cracks follow existing prism boundaries. This avoids tiny elements from remeshing but limits crack direction and minimum shard size. Contact samples mesh nodes against the sphere and ground, so small projectiles on coarse meshes can miss contact. The solver treats balls as smooth spheres and resolves their mutual collisions with normal impulses. It omits friction between balls, spin transfer and fragment self-contact. Debris can overlap, and a rigid shard can slide out from under a ball.

Numerical damping helps fragments settle, and the rigid-body approximation discards residual vibrations. Rigid pieces spinning faster than 60 rad/s are slowed to that rate to reduce flicker. These choices affect both the timing and the energy of breakup. The [fragment tests](tests/fragments_test.js) bound energy gains in representative impacts and landings. The [integration tests](tests/adaptive_test.js) compare pre-fracture projectile motion against a smaller time step and exercise a fast impact on an 8 mm patch.
