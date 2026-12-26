# frakture

[Play Frakture](https://xyzw.github.io/frakture/) · [Enter the first-person room](https://xyzw.github.io/frakture/#room)

A browser-based fracture simulator for projectile impacts, drop tests and a first-person room. The default solver estimates how an impact loads connected patches of a fine tetrahedral mesh. Two full finite-element solvers are available for studying bending, plastic yielding and crack propagation.

**Open [dist/frakture.html](dist/frakture.html)** directly in a desktop browser with WebGL 2. The file includes the renderer, worker, solver and model notes. It works offline.

![A projectile passing through a glass plate in the real-time solver](docs/realtime.png)

## Walk around the room

Select **Room** beside **Projectile** and **Drop**, or choose **First-person room** from the experiment menu. The room opens facing a ceramic vase. Try throwing at the vase, then turning left to hit the glass plate. Walk around the stands to inspect the cracks from behind. Turn around to find a glass bowl, a putty plate and a second sculpture.

To send someone directly into the room, append `#room` to the simulator URL. The ordinary link opens the single-target experiment.

![A first-person view of the room with five objects in front of the player](docs/room.png)

| Action | Desktop controls |
| --- | --- |
| Walk or run | **W A S D**, hold **Shift** to run |
| Look around | Drag, use the arrow keys, or move the mouse after clicking the scene |
| Throw at the crosshair | Click or press **Space** |
| Change throw speed | **1**, **2**, **3** select 10, 14, 20 m/s |
| Release the mouse | **Esc** |
| Restore all eight objects and the starting view | **R** or **Reset room** |

On a touchscreen, use the left joystick to walk, drag the scene to look and tap **Throw**. The crosshair identifies the material and shape. Hits and dents persist until you reset or leave. **Exit room** returns to your previous experiment with playback paused.

Room uses the [real-time solver](MODEL.md#first-person-room) with a fixed set of objects and its own ball settings. The simulator retains the latest 16 balls. A throw follows a gravitational arc and can hit something else on the way.

## Choose a solver

In **Projectile** and **Drop**, **Solver** and **Mesh spacing** are directly below the mode switch. Start with **Real-time**, **Uniform · 10 mm** and **1×** playback. The header reports rendered FPS and measured simulation speed while running. For example, 0.80× means 0.80 seconds of simulation elapsed per second of wall time.

- **Real-time** solves an approximate impact along the contact direction on connected patches, then moves the pieces as rigid bodies. Breaks follow prism boundaries. The stress and plastic strain views show patch estimates. Open **Advanced** to inspect patch count, conjugate-gradient iterations and relative residual.
- **Adaptive FEM** or **Conservative FEM** evaluate stresses in individual tetrahedra over time. Use them to inspect crack paths, deformation and further breakup of large pieces on landing. Fine meshes can take much longer to simulate. Figure 3 uses FEM with independent solver and mesh settings.

The [model notes](MODEL.md) explain the tradeoffs, impact energy and contact assumptions.

## Drop an object

1. Select **Drop** next to **Projectile** at the top of the settings panel. On a phone, look below the viewport. Try **Vase** with **Ceramic**.
2. Set **Drop height** between 0.1 and 3 m. The guide measures the gap from the lowest point to the floor. **Tilt** ranges from upright at 0° to inverted at 180°. At 90° the plate lands flat and the other targets land on their sides.
3. Press **Space** or **Drop object**. The camera follows the fall until you orbit, pan or zoom. Press **C** to restore the automatic view.
4. Pause with **P** and step through contact with **.**. Press **Space** again to repeat the drop with a fresh object, or **R** to hold it at the release height.

[See a ceramic vase landing in Adaptive FEM](docs/ceramic-drop.png).

## Fire a projectile

1. Select **Projectile** and choose **Plate**, **Vase**, **Pot**, **Bowl** or **Sculpture** under **Target shape**. Pick a material, then click the target to aim. Try ceramic on the shoulder of the vase, or steel on the sculpture.
2. Press **Space** or **Fire projectile**. The default shot fires a 2.1 kg, 80 mm ball at 9 m/s. The ball always approaches from positive Z. Orbiting changes the view. Use **Front** to sight along the line of fire.
3. Pause with **P**. Drag to orbit and scroll to zoom. Press **.** to step through the fracture. The time readout is simulated time.
4. Open the **Shaded** menu to inspect stress, plastic strain, connected fragments or solver state. Turn on the triangular mesh with **M**.
5. Click a new aim point and fire again, or press **R** to rebuild the target with the same settings. The last six balls remain in the simulation.

## Compare materials

The experiment menu next to the logo switches between a single target, a two-material comparison and the [eight walls of O’Brien, Bargteil and Hodgins](https://graphics.berkeley.edu/papers/Obrien-GMA-2002-08/Obrien-GMA-2002-08.pdf#page=3). In comparison mode select **A** or **B** before choosing a preset. Both sides use the same geometry, mesh seed and drop or projectile settings. The Figure 3 experiment always fires at clamped plates and restores your previous setup when you leave.

The vase, pot and bowl have open mouths, inner walls and closed bottoms. The sculpture is a hollow loop. **Thickness** controls the distance across the shell. Projectile tests fix the base. Drop tests release the whole object. The [model notes](MODEL.md) describe the supports, floor contact and how curved surfaces are meshed.

### Try a soft material

Open **Compare materials** and select **Material → Soft**. Pick **Gel** for A and **Putty** for B. Keep the default plate and Real-time solver, set playback to **0.25×** and press **Space**. Both plates dent on impact. The gel recovers slowly while the putty keeps an impression. Switch from **Shaded** to **Plastic strain** to see where the putty yielded.

![Plastic strain after the same shot. Gel shows zero plastic strain and putty shows a patch of permanent strain near the impact.](docs/soft-materials.png)

| Material filter | Presets |
| --- | --- |
| Soft | Rubber, silicone, gel, putty, clay, wax |
| Metals | Steel, aluminium, copper, brass, tin, lead |
| Plastics | Acrylic, polycarbonate, ABS, nylon, HDPE, TPU |
| Brittle | Glass, ceramic, cast iron |

**All 21 materials** opens the complete library. Under **Advanced**, set **Viscous share** above zero to enable time-dependent relaxation. A longer **Relaxation time** slows recovery in Real-time and stress relaxation in FEM. **Elastic limit** controls when yielding starts and **Plastic limit** caps the permanent strain. A plastic limit of zero disables plastic flow. Each side has independent settings. Selecting a preset again restores its parameters.

The [soft solids model](MODEL.md#soft-solids-and-stress-relaxation) handles stress relaxation, rebound and permanent deformation. These solids keep their mesh connectivity until fracture and cannot pour like liquids.

## Finer impacts

All five shapes support uniform mesh spacing from 30 mm down to 10 mm. For shots at a plate, try **Mesh spacing → Focused · 10 mm** and press **M**. Click the plate to move the refined region. The smallest elements cover a 72 mm radius around the target and grow gradually to 25 mm away from it. **Focused · 8 mm** resolves smaller shards in FEM. In Real-time the graph patches also limit shard size. The first shot locks the mesh so later impacts preserve the existing damage. Reset to centre the patch on your latest aim. Switching from a focused plate to a curved object or a drop selects 25 mm uniform spacing.

**Adaptive FEM** filters the strain rate and adjusts the step to the deformation. **Conservative FEM** takes shorter steps with direct strain-rate damping. Both use the same material parameters. Compare the FEM step limit with the last step during an impact to see how much the solver slows down. Individual crack paths and split counts can change with the mesh and integration mode.

Changing target or integration settings rebuilds the experiment. Projectile settings apply to the next shot. The playback rate is a ceiling. Each lane runs in a separate worker where available, with a computation budget per display frame. The browser can remain responsive while simulated time advances slowly.

The presets support qualitative comparisons. They use scaled stiffness and illustrative strengths. Debris can overlap because the model omits fragment self-contact. See [MODEL.md](MODEL.md) for units, algorithms, assumptions and references.

## Develop

Serve the source tree from this directory using Python 3.

```sh
python3 -m http.server 8046 --bind 127.0.0.1
```

Open [localhost:8046](http://127.0.0.1:8046/). The source entry point uses ES modules and requires HTTP. Rebuild the portable file after source changes with `python3 tools/standalone.py`. There are no package downloads or build dependencies beyond Python. [Three.js](vendor/three/LICENSE) is vendored locally.

- `src/sim/` contains meshing, material presets, finite elements, fracture, fragment dynamics and the lane API.
- `src/engine.js` and `src/worker.js` deliver geometry and diagnostics to the renderer. Surface connectivity is transferred only when it changes.
- `src/render/` contains the WebGL scene, surface shaders, camera, aiming and diagnostic colors.
- `src/app.js` and `src/ui/` manage experiments, controls and playback.

### GitHub Pages

The repository root is a static site. In **Settings → Pages**, select **Deploy from a branch**, then **main** and **/ (root)**. The root `.nojekyll` file lets Pages serve the modules and assets directly. Keep the relative paths intact when hosting under a project name. The online version loads `index.html` and the modules in `src/`. Rebuild and commit `dist/frakture.html` when updating the offline edition.

## Verify

Run the numerical and worker tests with a recent Node.js release.

```sh
node --test --test-concurrency=1 tests/*_test.js
```

With the server running, open the [source browser checks](http://127.0.0.1:8046/tests/browser.html) and [portable build checks](http://127.0.0.1:8046/tests/browser.html?offline). Keep the tab visible while these exercise firing, dropping, pausing, stepping, diagnostics, resetting, paired impacts, custom materials, all three solvers and the first-person controls.

## Performance

### Real-time in the browser

Open the [playback benchmark](http://127.0.0.1:8046/tests/performance.html) or its [portable build version](http://127.0.0.1:8046/tests/performance.html?offline) with the server running. Keep the tab visible. The test counts animation frames with a fresh simulation timestamp over 1.2 simulated seconds per case. The rate is simulated time divided by elapsed wall time. The longest gap includes the wait from pressing the button to seeing the first update.

These are individual runs on an Apple M5 Pro in headless Chrome with Metal at 1440 × 900, a 60 Hz display clock, uniform 10 mm spacing, 12 mm walls and 1× playback. The two builds used the same scenes. The longest individual update gap across both runs was 34.1 ms. Hardware, screen resolution, view mode, simultaneous shots and background activity can change the results.

| Case | Fine tetrahedra per object | Source updates/s | Portable updates/s | Measured rate, portable |
| --- | ---: | ---: | ---: | ---: |
| Glass plate shot | 20,640 | 59.2 | 59.2 | 1.000× |
| Ceramic vase drop | 31,350 | 59.1 | 59.1 | 0.999× |
| Glass pot shot | 27,579 | 59.2 | 59.2 | 1.001× |
| Glass bowl drop | 21,369 | 59.1 | 59.2 | 1.000× |
| Glass sculpture shot | 25,920 | 59.2 | 59.2 | 1.000× |
| Glass and steel vases dropped together | 31,350 | 58.4 | 58.3 | 1.000× |

Run `node tools/realtime.mjs` to measure CPU cost separately. For the glass plate the median of five warmed runs took 3.6 ms through the first 100 ms and 10.9 ms through the first second. This includes the initial sweep, impulse preparation and 60 output snapshots per simulated second. Mesh setup, worker messaging and WebGL are excluded. The impact solve used 628 patches on the 20,640-tetrahedron plate. It produced 1,192 node splits, compared with 4,420 in Adaptive FEM. Treat these as two different physical approximations.

### Adaptive FEM

Run `node tools/benchmark.mjs` to measure mesh setup, reset and physics separately. The benchmark fires the default 9 m/s shot at the 12 mm plate with seed 7. It steps from launch through 100 ms of simulated time, including about 17 ms of contact and fracture. The table shows median solve times across three runs on an Apple M5 Pro with Node 24. Rendering, startup and worker messaging are excluded.

| Plate | Spacing | Tetrahedra | Mean FEM step | Solve time |
| --- | --- | ---: | ---: | ---: |
| Glass | Uniform 25 mm | 3,312 | 21.00 µs | 164 ms |
| Glass | Uniform 15 mm | 9,132 | 16.28 µs | 540 ms |
| Glass | Uniform 10 mm | 20,640 | 11.71 µs | 2,543 ms |
| Glass | Focused 10 mm | 5,286 | 11.96 µs | 482 ms |
| Glass | Focused 8 mm | 6,468 | 9.41 µs | 882 ms |
| Mild steel | Uniform 10 mm | 20,640 | 12.24 µs | 1,479 ms |
| Mild steel | Focused 10 mm | 5,286 | 12.48 µs | 428 ms |

The 10 mm focused glass case ran about 5.3 times as fast as the 10 mm uniform case on this machine. They share the target spacing at the strike and have different resolution elsewhere. Timings also depend on the material, seed and number of cracks. A repeat reset on the uniform 10 mm glass mesh took about 10 ms, compared with 96 ms to set it up from scratch.
