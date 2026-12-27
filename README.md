# See What Happens, Larry?

**[Play in your browser](https://xyzw.github.io/SeeWhatHappensLarry/)** · [Download the offline game](https://github.com/xyzw/SeeWhatHappensLarry/raw/refs/heads/main/dist/SeeWhatHappensLarry.html)

A single-player, first-person repo game built on [Frakture](FRAKTURE.md). The demo is one original job on a fictional Los Angeles block at sundown. Your starting tool is a crowbar.

The game requires a WebGL 2 browser. To play offline, open the downloaded HTML file. It includes the code, procedural models and synthesized impact sounds.

![The first-person view of the coupe and driveway tables](docs/driveway.png)

## Collect the debt

Larry owes $1,200. Damage his property to make him pay three installments of $200. Every third of the yellow bar earns a payment. Work your way around the coupe. Each window, light or tire earns pressure once. You can keep breaking the glass left around an opening. Body panels take up to three hits, with diminishing returns.

Get the other $600 by taking valuables from the driveway and selling them at the pawn shop. Center the sight on an item and get close to see its offer. You can sell several batches. Any surplus is yours.

Smashing a valuable puts pressure on Larry and destroys its full resale value. The job fails if the maximum possible pawn sales drop below $600. There is no time limit.

| Action | Keyboard and mouse | Touch |
| --- | --- | --- |
| Move | WASD, hold Shift to run | Left stick |
| Look | Mouse, drag or arrow keys | Drag the view |
| Swing | Click or Space | Swing |
| Take | E | Take |
| Open pawn shop | Q | Bag |
| Cycle fracture view | F | FEM view |
| Pause or restart | P or Esc | Pause |
| Toggle sound | M | Speaker |

Get within 1.6 m to swing. The sight guides your reach. The first surface the shaft or hook touches stops the blow, and a white × marks where damage landed. If the fender keeps catching the bar when aiming for a tire, step back a little. A very light graze costs no pawn value.

## Adjust mesh detail

Use **Mesh detail** on the title screen or press **P** to adjust it during a job. The five settings run from **Low** to **Max**. **High** is the default. Your browser remembers the setting when local storage is available.

While you drag, the preview shows the triangulation of the windshield and the tetrahedron counts for the opening shot. Release the slider to rebuild intact objects. In **F** view, aim at an intact pane or valuable to inspect its mesh. The fine patch follows your aim when you stop moving the sight on the windshield.

| Mesh detail | Opening windshield | Chassis |
| --- | ---: | ---: |
| Low | 798 | 1,248 |
| Medium | 990 | 1,482 |
| High | 1,329 | 1,716 |
| Ultra | 1,983 | 2,580 |
| Max | 3,030 | 3,600 |

Finer meshes take more time to simulate. A fractured object keeps its cracks. After the first metal hit the chassis keeps its deformation and mesh, while new dents use the selected detail. Choose **Restart job** to rebuild everything.

## Watch an impact

Start a job and leave the sight on the windshield. Press **F** to inspect its tetrahedral mesh, then swing. Stress spreads through the glass before the cracks open. Press **F** again to distinguish the separated pieces and once more to return to normal speed. The finite element solver runs in all three views.

The diagnostic views slow the impact and debris to one fifth of their usual playback rate. The stress display runs from blue to red. After the handoff to rigid motion, it retains the final sampled field. Metal shows peak stress in the stress view and accumulated plastic strain in the fragment view. The HUD counts tetrahedra, node splits and connected pieces separately.

![Stress and cracks on the windshield during an impact](docs/impact.png)

Aim at the metal above a front wheel and press **F** for the stress view. Swing once and watch the load spread from the fender into the hood and door. The light lines trace the connected chassis mesh. Press **F** again to see where the steel yielded. A second strike loads the same deformed structure.

![Peak stress across the coupe after one strike above the right front wheel](docs/chassis.png)

## Develop locally

Run the following from the repository root, then open [the game](http://127.0.0.1:8091/).

```sh
python3 -m http.server 8091 --bind 127.0.0.1
```

- Rebuild the portable game with `python3 tools/standalone.py`. Python 3 and [vendored Three.js](vendor/three/LICENSE) are the only build requirements.
- Run the logic, movement and simulator checks with `node --test --test-concurrency=1 tests/*_test.js` on a recent Node.js release.
- Open [the browser integration checks](http://127.0.0.1:8091/tests/game.html) to test swept strikes, damage, inventory and completion in a WebGL scene.
- The inherited [Frakture lab](http://127.0.0.1:8091/lab.html) and [its documentation](FRAKTURE.md) remain available. Use `python3 tools/standalone.py --lab` to rebuild its separate offline edition.

## Simulation

`src/game/job.js` tracks inventory, payouts and terminal states. `driveway.js` creates the level, tests line of sight and manages collision bounds. `main.js` connects input, impacts, sound and the interface.

`swing.js` drives both the visible crowbar and six rounded cylinders along the exposed shaft and hook. The claw tips share one capsule. During the forward stroke, `contact.js` traces the moving wrist and camera in intervals up to 10 ms. Swept bounds discard distant objects and triangles. Within each interval `sweep.js` advances the capsule endpoints linearly to find first contact with a face, edge or vertex. Car parts, valuables, tabletops and the interior can intercept the strike. The grip, backswing and recovery are visual only.

The effective tool mass is 1.4 kg. Impact speed is capped at 7.5 m/s, limiting incoming energy to about 39 joules. The closing speed along the contact normal sets the strength of the recoil and the impulse on a brittle surface. The impulse also depends on the mass and motion of the nodes under the contacting segment. Below 1.15 m/s the blow glances off without damage. The local steel solve lets a short capsule slide and rebound at a fixed shaft angle over 18 ms. Frakture's adaptive finite element solver computes deformation and stress. The separation tensor determines where brittle meshes split.

The game spreads each solve over display frames. Hit setup and solver steps share a 5.5 ms budget per frame. A single step or setup can exceed that budget, and drawing takes additional time. After fracture, a separate clock tracks elapsed playback time for the rigid pieces to avoid speeding them up on high refresh rate displays.

During loading, the game compiles the damage shaders, warms up the solver and prepares the windshield mesh for the opening strike. It maps the smaller props to their simulation meshes during idle time. You can hit them while preparation is still underway.

- All six windows and four light covers use curved tetrahedral shells anchored along their rims. The effective thickness is 14 mm. The vase has a separate ceramic shell anchored at its base. Striking the remaining material reactivates that component.
- The front windshield uses Frakture's focused adaptive FEM mesh. Within 14 cm of the first hit, the sampler uses about half the usual spacing. Spacing increases with distance, and a strike near the frame also refines that section of the rim. Only the fine patch contributes to the mass scaling budget. Later swings keep the existing mesh and cracks.
- The six other possessions use coarser tetrahedral volumes with effective bulk properties. Their textured surfaces follow the deforming cells, including across newly opened cracks. Individual components and wood grain are simplified.
- All 13 metal zones follow one connected chassis. The floor, side rails, hood, deck, bumpers, pillars and roof share nodes. Four fixed suspension mounts support the parked car. The hollow sections use effective material properties.
- Each metal hit also runs a steel patch for the dent, with 1,086 tetrahedra on High. The change in momentum of the tool and sheet supplies the load on the chassis. This coupling goes one way. Frame motion does not feed back into the fine contact solve. Metal can bend and yield, but cannot tear. Glass and wheels remain separate.
- During a metal strike the HUD counts both meshes. Panel strain and frame strain show peak plastic deformation. The frame stress readout records the highest stress reached across all strikes. The heat map shows the stronger of the two signals after scaling each to its own material.
- Tire deflation and sparks are visual effects. Separated pieces switch to rigid dynamics early to limit cost. They can intersect the car, other objects and one another. The game uses illustrative material properties, with reduced failure thresholds on glass and porcelain. See [the model notes](MODEL.md) for the underlying algorithms.
