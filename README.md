# See What Happens, Larry!

A single-player, first-person repo game forked locally from [Frakture](FRAKTURE.md). The demo is one original job on a fictional Los Angeles block at sundown. Your starting tool is a crowbar.

**Open [dist/SeeWhatHappensLarry.html](dist/SeeWhatHappensLarry.html) in a WebGL 2 browser.** The portable edition runs offline. The game uses local code, procedural models and synthesized impact sounds.

![The first-person view of the coupe and driveway tables](docs/driveway.png)

## Collect the debt

Larry owes $1,200. Damage his property to make him pay three installments of $200. Every third of the yellow bar earns a payment. Work your way around the coupe. Windows, lights and tires break once. Body panels take up to three hits, with diminishing returns.

Get the other $600 by taking valuables from the driveway and selling them at the pawn shop. Center the sight on an item and get close to see its offer. You can sell several batches. Any surplus is yours.

Smashing a valuable puts pressure on Larry and destroys its full resale value. The job fails if the maximum possible pawn sales drop below $600. There is no time limit.

| Action | Keyboard and mouse | Touch |
| --- | --- | --- |
| Move | WASD, hold Shift to run | Left stick |
| Look | Mouse, drag or arrow keys | Drag the view |
| Swing | Click or Space | Swing |
| Take | E | Take |
| Open pawn shop | Q | Bag |
| Pause or restart | P or Esc | Pause |
| Toggle sound | M | Speaker |

## Develop locally

Run the following from the repository root, then open [the game](http://127.0.0.1:8091/).

```sh
python3 -m http.server 8091 --bind 127.0.0.1
```

- Rebuild the portable game with `python3 tools/standalone.py`. Python 3 and [vendored Three.js](vendor/three/LICENSE) are the only build requirements.
- Run the logic, movement and simulator checks with `node --test --test-concurrency=1 tests/*_test.js` on a recent Node.js release.
- Open [the browser integration checks](http://127.0.0.1:8091/tests/game.html) to test ray hits, damage, inventory and completion in a WebGL scene.
- The inherited [Frakture lab](http://127.0.0.1:8091/lab.html) and [its documentation](FRAKTURE.md) remain available. Use `python3 tools/standalone.py --lab` to rebuild its separate offline edition.

## Simulation

`src/game/job.js` tracks inventory, payouts and terminal states. `driveway.js` creates the level, tests line of sight and manages collision bounds. `main.js` connects input, the swing contact time, sound and the interface.

The vase uses Frakture’s real-time tetrahedral impulse solver with reduced bond strength for brittle porcelain. Other objects use game-specific approximations. Glass breaks into impact-dependent Delaunay triangles, the coupe yields locally around the point of contact, tires flatten, and other valuables shed chips. These effects use bounded debris pools and simplified ground contact. Small fragments can pass through objects and one another. See [the model notes](MODEL.md) for the lab solver’s assumptions.
