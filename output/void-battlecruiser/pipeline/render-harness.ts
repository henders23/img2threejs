import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { createVoidBattlecruiserModel, frameTopDownOrtho, configureRenderer } from './model';

// Evaluation render harness: plain renderer, NO composer (Divine Eye rule).
// Query params: ?view=plan|orbit1|orbit2&w=1635&h=962

const params = new URLSearchParams(window.location.search);
const W = Number(params.get('w') ?? 1635);
const H = Number(params.get('h') ?? 962);
const view = params.get('view') ?? 'plan';

const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
renderer.setSize(W, H);
configureRenderer(renderer);
document.body.style.margin = '0';
document.body.appendChild(renderer.domElement);

const scene = new THREE.Scene();
scene.background = new THREE.Color('#f5f5f5');
// neutral-studio environment (spec lightingFromPhoto rim-env entry): with
// metalness > 0.5 the plating needs something to reflect or it renders black
const pmrem = new THREE.PMREMGenerator(renderer);
scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
scene.environmentIntensity = view === 'plan' ? 0.3 : 0.6;
pmrem.dispose();

// lighting per spec.lightingFromPhoto: overhead key + hemisphere fill + neutral env
const key = new THREE.DirectionalLight('#ffffff', 2.2);
key.position.set(1.5, 10, 0.5);
scene.add(key);
const fill = new THREE.HemisphereLight('#aebcc9', '#3a3d42', 0.75);
scene.add(fill);
const amb = new THREE.AmbientLight('#ffffff', 0.3);
scene.add(amb);
// side fill so flank plating stays readable on the turntable (form-readability
// criterion); weak enough not to disturb the reference-matched plan view
const side = new THREE.DirectionalLight('#cfd8e0', 0.55);
side.position.set(-4, 2.5, 6);
scene.add(side);
const side2 = new THREE.DirectionalLight('#b8c2cc', 0.35);
side2.position.set(3, 1.5, -6);
scene.add(side2);
// turntable views use a brighter neutral-studio rig; the plan view keeps the
// reference-matched flat overhead rig for evaluation renders
if (view !== 'plan') {
  fill.intensity = 1.3;
  amb.intensity = 0.55;
  side.intensity = 1.2;
  side2.intensity = 0.8;
}

const model = createVoidBattlecruiserModel({ textureSize: 2048 });
scene.add(model);

// interaction-pass evidence: ?explode=0.6 separates the part layout about the
// model centre; ?tick=2.5 advances the idle animation to a fixed phase
const runtime = model.userData.sculptRuntime as {
  tick: (t: number) => void;
  explode: (f: number) => void;
};
const explodeFactor = Number(params.get('explode') ?? 0);
if (explodeFactor > 0) runtime.explode(explodeFactor);
const tickTime = Number(params.get('tick') ?? 0);
if (tickTime > 0) runtime.tick(tickTime);

// map-stripped clay mode: structure-only evidence for the blockout gate —
// proves the silhouette comes from geometry, not painted maps.
if (params.get('strip') === '1') {
  const clay = new THREE.MeshStandardMaterial({ color: '#8a8d92', metalness: 0.1, roughness: 0.8 });
  model.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (!mesh.isMesh) return;
    if (mesh.name.includes('glow')) {
      mesh.visible = false;
      return;
    }
    mesh.material = clay;
  });
}

let camera: THREE.Camera;
if (view === 'plan') {
  camera = frameTopDownOrtho(W / H);
} else {
  const az = view === 'orbit1' ? 35 : -140;
  const el = view === 'orbit1' ? 28 : 18;
  const cam = new THREE.PerspectiveCamera(40, W / H, 0.1, 100);
  const r = 13;
  const azr = (az * Math.PI) / 180;
  const elr = (el * Math.PI) / 180;
  cam.position.set(Math.cos(elr) * Math.cos(azr) * r, Math.sin(elr) * r, Math.cos(elr) * Math.sin(azr) * r);
  cam.lookAt(0, 0, 0);
  camera = cam;
}

renderer.render(scene, camera);

// parts manifest for the assembly gate (check_part_coverage.py)
{
  const parts: { name: string; kind: string; module: string; triangles: number }[] = [];
  let unnamed = 0;
  model.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (!mesh.isMesh) return;
    const geo = mesh.geometry as THREE.BufferGeometry;
    const tris = (geo.index ? geo.index.count : geo.getAttribute('position').count) / 3;
    let moduleName = 'root';
    let p: THREE.Object3D | null = mesh.parent;
    while (p) {
      if (p.name.endsWith('__pivot')) {
        moduleName = p.name.replace('__pivot', '');
        break;
      }
      p = p.parent;
    }
    if (!mesh.name) {
      unnamed += 1;
      return;
    }
    parts.push({ name: mesh.name, kind: 'part', module: moduleName, triangles: Math.round(tris) });
  });
  (window as unknown as Record<string, unknown>).partsManifest = {
    model: 'void-battlecruiser',
    parts,
    unnamedMeshes: unnamed,
  };
}
(window as unknown as Record<string, unknown>).renderStats = {
  drawCalls: renderer.info.render.calls,
  triangles: renderer.info.render.triangles,
  geometries: renderer.info.memory.geometries,
  textures: renderer.info.memory.textures,
};
(window as unknown as { renderDone: boolean }).renderDone = true;
