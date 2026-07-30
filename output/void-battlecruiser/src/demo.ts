import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { createVoidBattlecruiserModel, configureRenderer } from './createVoidBattlecruiserModel';

// Interactive viewer: orbit to inspect, E toggles the exploded view,
// click a part to log its name. The idle animation (engine plume pulse +
// hover drift) runs from the model's own userData.tick.

const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
configureRenderer(renderer);
document.body.style.margin = '0';
document.body.style.overflow = 'hidden';
document.body.appendChild(renderer.domElement);

const scene = new THREE.Scene();
scene.background = new THREE.Color('#0b0d12');
const pmrem = new THREE.PMREMGenerator(renderer);
scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
scene.environmentIntensity = 0.6;
pmrem.dispose();

scene.add(new THREE.HemisphereLight('#aebcc9', '#3a3d42', 1.1));
const key = new THREE.DirectionalLight('#ffffff', 2.0);
key.position.set(4, 10, 3);
scene.add(key);
const rim = new THREE.DirectionalLight('#7fa8d9', 0.9);
rim.position.set(-6, 2, -5);
scene.add(rim);

const model = createVoidBattlecruiserModel({ textureSize: 2048 });
scene.add(model);
const runtime = model.userData.sculptRuntime as {
  tick: (t: number) => void;
  explode: (f: number) => void;
  parts: string[];
};

const camera = new THREE.PerspectiveCamera(40, window.innerWidth / window.innerHeight, 0.1, 200);
camera.position.set(8, 7, 9);
const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.target.set(0, 0, 0);

// exploded-view toggle with eased transition
let explodeTarget = 0;
let explodeCurrent = 0;
window.addEventListener('keydown', (e) => {
  if (e.key.toLowerCase() === 'e') explodeTarget = explodeTarget > 0 ? 0 : 0.6;
});

// part picking
const raycaster = new THREE.Raycaster();
const pointer = new THREE.Vector2();
const label = document.createElement('div');
label.style.cssText =
  'position:fixed;left:12px;bottom:12px;color:#cfd8e0;font:13px monospace;' +
  'background:rgba(10,12,16,0.7);padding:6px 10px;border-radius:6px;pointer-events:none';
label.textContent = 'orbit: drag · explode: E · click a part to identify it';
document.body.appendChild(label);
window.addEventListener('pointerdown', (e) => {
  pointer.set((e.clientX / window.innerWidth) * 2 - 1, -(e.clientY / window.innerHeight) * 2 + 1);
  raycaster.setFromCamera(pointer, camera);
  const hit = raycaster.intersectObject(model, true)[0];
  if (hit) {
    let obj: THREE.Object3D | null = hit.object;
    while (obj && !obj.name.endsWith('__pivot')) obj = obj.parent;
    const part = obj ? obj.name.replace('__pivot', '') : hit.object.name;
    label.textContent = `part: ${part}  (mesh: ${hit.object.name})`;
  }
});

window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
});

const clock = new THREE.Clock();
renderer.setAnimationLoop(() => {
  const t = clock.getElapsedTime();
  runtime.tick(t);
  if (Math.abs(explodeTarget - explodeCurrent) > 0.001) {
    explodeCurrent += (explodeTarget - explodeCurrent) * 0.08;
    runtime.explode(explodeCurrent);
  }
  controls.update();
  renderer.render(scene, camera);
});
