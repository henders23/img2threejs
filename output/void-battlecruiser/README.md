# Void Battlecruiser — procedural Three.js reconstruction

A code-only, animation-ready `THREE.Group` factory rebuilt from a single top-down
reference image with the img2threejs staged sculpt pipeline. No mesh files, no
downloaded assets — every shape is a primitive/extrusion and every texture is a
seeded `CanvasTexture` generated at runtime.

| Reference | Final render (plan) |
| --- | --- |
| ![reference](docs/img/reference.png) | ![render](docs/img/render-plan.png) |

![exploded](docs/img/render-exploded.png)

## Quick preview

Open **`void-battlecruiser-demo.html`** in any browser — it is fully
self-contained (Three.js inlined). Drag to orbit, press **E** to toggle the
exploded view, click any part to identify it.

## Using the model in a Three.js project

```bash
npm install three
```

```ts
import { createVoidBattlecruiserModel } from './src/createVoidBattlecruiserModel';

const ship = createVoidBattlecruiserModel({ textureSize: 2048 });
scene.add(ship);

// runtime contract
const rt = ship.userData.sculptRuntime;
rt.tick(clock.getElapsedTime()); // engine plume pulse + hover drift (call per frame)
rt.explode(0.6);                 // open the assembly (0 = closed)
rt.nodes['turret-fore-port'].rotation.y = 0.4; // turrets yaw on their pivots
rt.sockets['stern-block:socket-nozzle-center'];  // attachment points
```

Notes:
- Metalness is ~0.5, so give the scene an environment map
  (e.g. `RoomEnvironment` via `PMREMGenerator`) or the plating reads black.
- Use `ACESFilmicToneMapping` + `SRGBColorSpace` (see `configureRenderer`).
- Hull length is 10 units; +X is the bow, +Y up.

## Facts and figures

- 22 spec components → 71 named parts, 0 unnamed meshes (assembly gate: 0 errors)
- 83 draw calls, ~12.8k triangles, 7 generated textures — instancing carries all
  repetition (greeble field of 150 boxes = 1 draw call)
- Final gates: silhouette IoU 0.897 vs reference, aspect delta 0.016,
  tonal parity 0.922 under ACES, multi-angle degenerate-view check passed
- All 8 build passes (blockout → optimization) reviewed `continue`; the full
  review history lives in `pipeline/ship-sculpt-spec.json`

## Honest limits

The reference is a single top-down view: the side profile, underside and hull
height are inferred (stated in the spec's `assumptions`). The reference's
finest painted micro-linework is below what raised geometry can carry at this
scale — deck busy-ness is matched at plan-view distance, not pixel-for-pixel.

## Pipeline artifacts

`pipeline/` keeps the sculpt spec (with all Tier-1 diagnostics and review
history), the pre-spec assessment, the parts manifest, and the evaluation
render harness used for the screenshot-vs-reference loop.
