import * as THREE from 'three';

/**
 * Void Battlecruiser — procedural Three.js reconstruction from a single
 * top-down reference image (img2threejs staged sculpt pipeline).
 *
 * Coordinate frame: +X bow, -X stern, +Y up, +Z starboard.
 * Hull length = 10 relative units. All geometry and textures are generated
 * in code with deterministic seeds; no external assets.
 */

export type ProceduralModelOptions = {
  wireframe?: boolean;
  castShadow?: boolean;
  receiveShadow?: boolean;
  textureSize?: number;
  textureAnisotropy?: number;
  qualityPriority?: 'reference-fidelity' | 'balanced';
};

export type SculptRuntime = {
  nodes: Record<string, THREE.Object3D>;
  meshes: Record<string, THREE.Mesh | THREE.InstancedMesh>;
  sockets: Record<string, THREE.Object3D>;
  colliders: Record<string, unknown>;
  destructionGroups: Record<string, string[]>;
  parts: string[];
  tick: (timeSeconds: number) => void;
  explode: (factor: number) => void;
};

// ---------------------------------------------------------------------------
// deterministic seeded RNG (mulberry32)
// ---------------------------------------------------------------------------
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------------------------------------------------------------------------
// plan-profile extrusion: points are [x, z] in plan view, extruded along +Y
// from yBase to yBase + height. Shape y maps to -Z so a CCW plan polygon
// keeps outward normals after the -PI/2 X rotation.
// ---------------------------------------------------------------------------
function planExtrude(points: [number, number][], height: number, yBase: number): THREE.ExtrudeGeometry {
  const shape = new THREE.Shape();
  shape.moveTo(points[0][0], -points[0][1]);
  for (let i = 1; i < points.length; i += 1) shape.lineTo(points[i][0], -points[i][1]);
  shape.closePath();
  // rotateX(-90°) maps shape-depth (z in [0, height]) onto +Y, so the solid
  // already spans y in [0, height]; only the base offset is applied here.
  const geo = new THREE.ExtrudeGeometry(shape, { depth: height, bevelEnabled: false, steps: 1 });
  geo.rotateX(-Math.PI / 2);
  geo.translate(0, yBase, 0);
  return geo;
}

// mirror a plan polygon across the longitudinal axis (z -> -z), reversing
// winding so the outline stays CCW.
function mirrorPlan(points: [number, number][]): [number, number][] {
  return points.map(([x, z]) => [x, -z] as [number, number]).reverse();
}

// planar top-projection UVs from world XZ over the ship bounding rect, so the
// generated deck texture lands 1:1 on the plan view like the reference.
const PLAN_BOUNDS = { minX: -5.4, maxX: 5.4, minZ: -2.4, maxZ: 2.4 };
function planarTopUVs(geo: THREE.BufferGeometry, offsetX = 0, offsetZ = 0): void {
  const pos = geo.getAttribute('position');
  const uv = new Float32Array(pos.count * 2);
  for (let i = 0; i < pos.count; i += 1) {
    const x = pos.getX(i) + offsetX;
    const z = pos.getZ(i) + offsetZ;
    uv[i * 2] = (x - PLAN_BOUNDS.minX) / (PLAN_BOUNDS.maxX - PLAN_BOUNDS.minX);
    uv[i * 2 + 1] = 1 - (z - PLAN_BOUNDS.minZ) / (PLAN_BOUNDS.maxZ - PLAN_BOUNDS.minZ);
  }
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
}

// ---------------------------------------------------------------------------
// generated deck texture set (albedo + roughness + emissive), deterministic.
// Carries: panel-seam grid, plate value variation, orange window strips,
// porthole dots, vent grilles, edge wear. All meso/micro locality the spec
// routes through mat-hull-dark.localOverrides.
// ---------------------------------------------------------------------------
type DeckTextures = { map: THREE.CanvasTexture; roughnessMap: THREE.CanvasTexture; emissiveMap: THREE.CanvasTexture };

function makeCanvas(w: number, h: number): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;
  return { canvas, ctx };
}

function generateDeckTextures(size: number, seed: number, base: string, light: string, dark: string): DeckTextures {
  const w = size;
  const h = Math.round(size * ((PLAN_BOUNDS.maxZ - PLAN_BOUNDS.minZ) / (PLAN_BOUNDS.maxX - PLAN_BOUNDS.minX)));
  const albedo = makeCanvas(w, h);
  const rough = makeCanvas(w, h);
  const emissive = makeCanvas(w, h);
  const rng = mulberry32(seed);

  albedo.ctx.fillStyle = base;
  albedo.ctx.fillRect(0, 0, w, h);
  rough.ctx.fillStyle = '#a8a8a8'; // roughness ~0.66 (reference PBR extraction)
  rough.ctx.fillRect(0, 0, w, h);
  emissive.ctx.fillStyle = '#000000';
  emissive.ctx.fillRect(0, 0, w, h);

  // macro plate value variation: large trapezoid patches a few % lighter/darker
  for (let i = 0; i < 90; i += 1) {
    const x = rng() * w;
    const y = rng() * h;
    const pw = (0.03 + rng() * 0.1) * w;
    const ph = (0.04 + rng() * 0.1) * h;
    albedo.ctx.fillStyle = rng() > 0.5 ? light : dark;
    albedo.ctx.globalAlpha = 0.16 + rng() * 0.2;
    albedo.ctx.fillRect(x, y, pw, ph);
    rough.ctx.fillStyle = rng() > 0.5 ? '#b0b0b0' : '#8a8a8a';
    rough.ctx.globalAlpha = 0.3;
    rough.ctx.fillRect(x, y, pw, ph);
  }
  albedo.ctx.globalAlpha = 1;
  rough.ctx.globalAlpha = 1;

  // meso panel-seam grid: irregular dark seam lines (localOverride panelSeams)
  albedo.ctx.strokeStyle = 'rgba(18, 19, 22, 0.85)';
  albedo.ctx.lineWidth = Math.max(1, size / 1024);
  for (let x = 0; x < w; ) {
    x += (0.015 + rng() * 0.05) * w;
    albedo.ctx.beginPath();
    albedo.ctx.moveTo(x, 0);
    albedo.ctx.lineTo(x, h);
    albedo.ctx.stroke();
  }
  for (let y = 0; y < h; ) {
    y += (0.03 + rng() * 0.08) * h;
    albedo.ctx.beginPath();
    albedo.ctx.moveTo(0, y);
    albedo.ctx.lineTo(w, y);
    albedo.ctx.stroke();
  }
  // secondary finer seams
  albedo.ctx.strokeStyle = 'rgba(24, 26, 30, 0.5)';
  for (let i = 0; i < 260; i += 1) {
    const x = rng() * w;
    const y = rng() * h;
    const len = (0.01 + rng() * 0.05) * w;
    const horiz = rng() > 0.45;
    albedo.ctx.beginPath();
    albedo.ctx.moveTo(x, y);
    albedo.ctx.lineTo(x + (horiz ? len : 0), y + (horiz ? 0 : len));
    albedo.ctx.stroke();
  }

  // vent grilles (localOverride ventGrilles): groups of short parallel slats
  for (let i = 0; i < 46; i += 1) {
    const x = rng() * w * 0.9;
    const y = rng() * h * 0.9;
    const slats = 3 + Math.floor(rng() * 4);
    const slatLen = (0.008 + rng() * 0.012) * w;
    albedo.ctx.fillStyle = 'rgba(12, 13, 15, 0.9)';
    for (let s = 0; s < slats; s += 1) {
      albedo.ctx.fillRect(x, y + s * 3 * (size / 1024), slatLen, 1.4 * (size / 1024));
    }
  }

  // edge wear (localOverride edgeWear): light scuffed strokes, lowered roughness
  albedo.ctx.strokeStyle = 'rgba(122, 126, 133, 0.5)';
  rough.ctx.strokeStyle = 'rgba(72, 72, 72, 0.6)';
  for (let i = 0; i < 130; i += 1) {
    const x = rng() * w;
    const y = rng() * h;
    const len = (0.004 + rng() * 0.02) * w;
    const horiz = rng() > 0.5;
    for (const c of [albedo.ctx, rough.ctx]) {
      c.lineWidth = 1;
      c.beginPath();
      c.moveTo(x, y);
      c.lineTo(x + (horiz ? len : 0), y + (horiz ? 0 : len));
      c.stroke();
    }
  }

  // orange window strips (localOverride windowStrips): short lit rows
  const strip = (x: number, y: number, len: number, thick: number) => {
    for (const [c, col] of [
      [albedo.ctx, '#ff9a2f'],
      [emissive.ctx, '#ff9a2f'],
    ] as [CanvasRenderingContext2D, string][]) {
      c.fillStyle = col;
      c.fillRect(x, y, len, thick);
    }
  };
  for (let i = 0; i < 210; i += 1) {
    const x = rng() * w * 0.92;
    const y = rng() * h * 0.92;
    const len = (0.006 + rng() * 0.02) * w;
    strip(x, y, len, Math.max(1.5, 2.2 * (size / 1024)));
  }
  // porthole dots (localOverride portholeDots)
  for (let i = 0; i < 130; i += 1) {
    const x = rng() * w;
    const y = rng() * h;
    const r = Math.max(1, (0.0012 + rng() * 0.0015) * w);
    for (const [c, col] of [
      [albedo.ctx, '#ffb45e'],
      [emissive.ctx, '#ff9a2f'],
    ] as [CanvasRenderingContext2D, string][]) {
      c.fillStyle = col;
      c.beginPath();
      c.arc(x, y, r, 0, Math.PI * 2);
      c.fill();
    }
  }

  const wrap = (canvas: HTMLCanvasElement, srgb: boolean): THREE.CanvasTexture => {
    const tex = new THREE.CanvasTexture(canvas);
    if (srgb) tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 8;
    tex.wrapS = THREE.ClampToEdgeWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    return tex;
  };
  return {
    map: wrap(albedo.canvas, true),
    roughnessMap: wrap(rough.canvas, false),
    emissiveMap: wrap(emissive.canvas, true),
  };
}

// ---------------------------------------------------------------------------
// factory
// ---------------------------------------------------------------------------
export function createVoidBattlecruiserModel(options: ProceduralModelOptions = {}): THREE.Group {
  const textureSize = options.textureSize ?? 2048;
  const castShadow = options.castShadow ?? true;
  const receiveShadow = options.receiveShadow ?? true;

  const root = new THREE.Group();
  root.name = 'void-battlecruiser';

  const nodes: SculptRuntime['nodes'] = {};
  const meshes: SculptRuntime['meshes'] = {};
  const socketMap: SculptRuntime['sockets'] = {};
  const colliders: SculptRuntime['colliders'] = {};
  const destructionGroups: SculptRuntime['destructionGroups'] = {};
  nodes['root'] = root;

  // ---- materials -----------------------------------------------------------
  const deckTex = generateDeckTextures(textureSize, 1337, '#26282c', '#41454c', '#141517');
  const matHullDark = new THREE.MeshStandardMaterial({
    name: 'mat-hull-dark',
    map: deckTex.map,
    roughnessMap: deckTex.roughnessMap,
    emissiveMap: deckTex.emissiveMap,
    emissive: new THREE.Color('#ff9a2f'),
    emissiveIntensity: 1.6,
    color: '#ffffff',
    metalness: 0.55,
    roughness: 1.0, // driven by roughnessMap
    wireframe: options.wireframe ?? false,
  });
  const plateTex = generateDeckTextures(textureSize, 4242, '#3c4046', '#4d525a', '#26292e');
  const matHullLight = new THREE.MeshStandardMaterial({
    name: 'mat-hull-light',
    map: plateTex.map,
    roughnessMap: plateTex.roughnessMap,
    emissiveMap: plateTex.emissiveMap,
    emissive: new THREE.Color('#ff9a2f'),
    emissiveIntensity: 1.2,
    color: '#ffffff',
    metalness: 0.5,
    roughness: 1.0,
    wireframe: options.wireframe ?? false,
  });
  const matGreeble = new THREE.MeshStandardMaterial({
    name: 'mat-greeble-dark',
    color: '#1e2023',
    metalness: 0.55,
    roughness: 0.62,
    wireframe: options.wireframe ?? false,
  });
  const matGreebleLight = new THREE.MeshStandardMaterial({
    name: 'mat-greeble-light',
    color: '#33363c',
    metalness: 0.55,
    roughness: 0.58,
    wireframe: options.wireframe ?? false,
  });
  const matAccent = new THREE.MeshStandardMaterial({
    name: 'mat-accent-emissive',
    color: '#241505',
    emissive: new THREE.Color('#ff9a2f'),
    emissiveIntensity: 2.6,
  });
  const matGlowCone = new THREE.MeshBasicMaterial({
    name: 'mat-engine-glow',
    color: '#35c7ff',
    transparent: true,
    opacity: 0.8,
    blending: THREE.NormalBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const matGlowCore = new THREE.MeshBasicMaterial({
    name: 'mat-engine-glow-core',
    color: '#eafaff',
    transparent: true,
    opacity: 0.95,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });

  // plain flank material: extruded pieces use [caps: textured, sides: plain]
  // so the top-projected deck texture never stretches down the side walls.
  const matHullSide = new THREE.MeshStandardMaterial({
    name: 'mat-hull-side',
    color: '#202226',
    metalness: 0.5,
    roughness: 0.66,
    wireframe: options.wireframe ?? false,
  });

  const glowMeshes: THREE.Mesh[] = [];

  // helpers -----------------------------------------------------------------
  const registerMesh = (
    id: string,
    mesh: THREE.Mesh | THREE.InstancedMesh,
    parentNode: THREE.Object3D,
    fractureGroup: string,
    explodeWithParent = false,
  ): void => {
    mesh.name = id;
    mesh.castShadow = castShadow;
    mesh.receiveShadow = receiveShadow;
    if (explodeWithParent) mesh.userData.explodeWithParent = true;
    parentNode.add(mesh);
    meshes[id] = mesh;
    (destructionGroups[fractureGroup] ??= []).push(id);
  };

  const makeNode = (id: string, parent: THREE.Object3D, pos: [number, number, number]): THREE.Group => {
    const node = new THREE.Group();
    node.name = `${id}__pivot`;
    node.position.set(pos[0], pos[1], pos[2]);
    parent.add(node);
    nodes[id] = node;
    return node;
  };

  const addSocket = (ownerId: string, socketId: string, node: THREE.Object3D, pos: [number, number, number]): void => {
    const s = new THREE.Object3D();
    s.name = socketId;
    s.position.set(pos[0], pos[1], pos[2]);
    node.add(s);
    socketMap[`${ownerId}:${socketId}`] = s;
  };

  const box = (w: number, h: number, d: number): THREE.BoxGeometry => new THREE.BoxGeometry(w, h, d);

  // ---- hull-core: plan-profile slab, x -5.0..+1.8 (world), node at (-1.6,0,0)
  const hullNode = makeNode('hull-core', root, [-1.6, 0, 0]);
  // half-beam profile (world x, half-beam); built CCW: starboard aft -> bow -> port back
  // half-beam profile measured from the reference mask (153.5 px/unit)
  const hullPlanWorld: [number, number][] = [
    [-4.7, 0.66], [-4.35, 0.98], [-3.9, 1.1], [-3.5, 0.98], [-2.9, 1.0],
    [-2.0, 1.05], [-1.4, 1.1], [-0.7, 1.15], [0.3, 1.1], [1.1, 0.98], [1.9, 0.95], [2.55, 0.9],
  ];
  const hullOutline: [number, number][] = [
    ...hullPlanWorld.map(([x, b]) => [x + 1.6, b] as [number, number]),
    ...hullPlanWorld.map(([x, b]) => [x + 1.6, -b] as [number, number]).reverse(),
  ];
  const hullGeo = planExtrude(hullOutline, 0.9, -0.45);
  planarTopUVs(hullGeo, -1.6, 0);
  registerMesh('hull-core', new THREE.Mesh(hullGeo, [matHullDark, matHullSide]), hullNode, 'hull-core');
  // outboard shelf decks: the reference carries a wide lower deck between the
  // module pods and the hull amidships-aft (half-beam ~1.6), so the waist has
  // no empty notch in plan view.
  const shelfPlanWorld: [number, number][] = [
    [-4.3, 0.9], [-3.9, 1.08], [-3.3, 1.02], [-2.6, 1.1], [-1.6, 1.12], [-0.6, 1.14], [0.4, 1.08], [1.0, 0.98],
  ];
  const shelfOutline: [number, number][] = [
    ...shelfPlanWorld.map(([x, b]) => [x + 1.6, b] as [number, number]),
    ...shelfPlanWorld.map(([x, b]) => [x + 1.6, -b] as [number, number]).reverse(),
  ];
  const shelfGeo = planExtrude(shelfOutline, 0.55, -0.3);
  planarTopUVs(shelfGeo, -1.6, 0);
  registerMesh('hull-shelf-deck', new THREE.Mesh(shelfGeo, [matHullDark, matHullSide]), hullNode, 'hull-core', true);
  // shallow keel slab underneath (inferred; underside hidden in reference)
  const keelOutline = hullOutline.map(([x, z]) => [x, z * 0.72] as [number, number]);
  const keelGeo = planExtrude(keelOutline, 0.3, -0.75);
  planarTopUVs(keelGeo, -1.6, 0);
  registerMesh('hull-core-keel', new THREE.Mesh(keelGeo, matGreeble), hullNode, 'hull-core', true);
  addSocket('hull-core', 'socket-spine', hullNode, [1.55, 0.45, 0]);

  // ---- bow-wedge: chisel taper x +1.8..+5.0, node at (3.4,0,0)
  const bowNode = makeNode('bow-wedge', root, [3.4, 0, 0]);
  // measured bow taper: sharp step down at x~2.6, then long chisel to the tip
  const bowPlanWorld: [number, number][] = [
    [2.4, 0.9], [2.75, 0.68], [3.6, 0.67], [4.0, 0.57], [4.4, 0.41], [4.77, 0.27], [5.0, 0.04],
  ];
  const bowLocal = (pts: [number, number][], scaleB: number, xMax: number): [number, number][] => {
    const clipped = pts.filter(([x]) => x <= xMax).map(([x, b]) => [x - 3.4, b * scaleB] as [number, number]);
    const last = pts.filter(([x]) => x <= xMax).slice(-1)[0];
    if (last[0] < xMax) clipped.push([xMax - 3.4, interpBeam(pts, xMax) * scaleB]);
    return [...clipped, ...clipped.map(([x, b]) => [x, -b] as [number, number]).reverse()];
  };
  function interpBeam(pts: [number, number][], x: number): number {
    for (let i = 1; i < pts.length; i += 1) {
      if (x <= pts[i][0]) {
        const t = (x - pts[i - 1][0]) / (pts[i][0] - pts[i - 1][0]);
        return pts[i - 1][1] + t * (pts[i][1] - pts[i - 1][1]);
      }
    }
    return pts[pts.length - 1][1];
  }
  // base slab + two stepped plateaus (bow-plate-chamfers detail: real steps)
  const bowBase = planExtrude(bowLocal(bowPlanWorld, 1.0, 5.0), 0.75, -0.375);
  planarTopUVs(bowBase, 3.4, 0);
  registerMesh('bow-wedge', new THREE.Mesh(bowBase, [matHullDark, matHullSide]), bowNode, 'bow-wedge');
  const bowStep2 = planExtrude(bowLocal(bowPlanWorld, 0.78, 4.55), 0.16, 0.375);
  planarTopUVs(bowStep2, 3.4, 0);
  registerMesh('bow-step-2', new THREE.Mesh(bowStep2, [matHullDark, matHullSide]), bowNode, 'bow-wedge', true);
  const bowStep3 = planExtrude(bowLocal(bowPlanWorld, 0.52, 4.0), 0.14, 0.535);
  planarTopUVs(bowStep3, 3.4, 0);
  registerMesh('bow-step-3', new THREE.Mesh(bowStep3, [matHullDark, matHullSide]), bowNode, 'bow-wedge', true);

  // ---- dorsal spine: segmented raised strip, node local to hull-core
  const spineNode = makeNode('spine-dorsal', hullNode, [1.55, 0.62, 0]);
  const spineBase = new THREE.Mesh(box(6.8, 0.34, 0.7), matGreeble);
  registerMesh('spine-dorsal', spineBase, spineNode, 'spine-dorsal');
  // rep-spine-segments: 9 instanced raised blocks with orange slots between
  const segGeo = box(0.6, 0.18, 0.74);
  const segMesh = new THREE.InstancedMesh(segGeo, matGreebleLight, 9);
  const m4 = new THREE.Matrix4();
  for (let i = 0; i < 9; i += 1) {
    const x = -3.3 + 0.37 + i * 0.74;
    m4.setPosition(x + 0.05, 0.26, 0);
    segMesh.setMatrixAt(i, m4);
  }
  segMesh.instanceMatrix.needsUpdate = true;
  registerMesh('spine-segments', segMesh, spineNode, 'spine-dorsal', true);
  // litSlots: emissive strips in the segment gaps
  const slotGeo = box(0.09, 0.12, 0.5);
  const slotMesh = new THREE.InstancedMesh(slotGeo, matAccent, 8);
  for (let i = 0; i < 8; i += 1) {
    const x = -3.3 + 0.74 * (i + 1);
    m4.setPosition(x + 0.05, 0.22, 0);
    slotMesh.setMatrixAt(i, m4);
  }
  slotMesh.instanceMatrix.needsUpdate = true;
  registerMesh('spine-lit-slots', slotMesh, spineNode, 'spine-dorsal', true);

  // ---- delta deck plates (port -Z / starboard +Z), node local to hull-core
  // measured envelope: apex 1.89 at x=-0.7, tapering to ~1.2 by x=+0.9
  const deltaQuadPort: [number, number][] = [
    [-1.6, -0.9], [-0.95, -1.89], [-0.35, -1.87], [0.35, -1.5], [1.0, -1.15], [1.0, -0.85],
  ];
  for (const side of ['port', 'starboard'] as const) {
    const sign = side === 'port' ? -1 : 1;
    const id = `delta-plate-${side}`;
    const node = makeNode(id, hullNode, [1.6, 0.45, 0]);
    const quad = side === 'port' ? [...deltaQuadPort].reverse() : mirrorPlan([...deltaQuadPort].reverse());
    const plateGeo = planExtrude(quad, 0.18, 0);
    planarTopUVs(plateGeo, 0, 0);
    registerMesh(id, new THREE.Mesh(plateGeo, [matHullLight, matHullSide]), node, id);
    // insetPanels: smaller raised inner plate reads as inset border from top
    const cx = quad.reduce((s, p) => s + p[0], 0) / quad.length;
    const cz = quad.reduce((s, p) => s + p[1], 0) / quad.length;
    const inner = quad.map(([x, z]) => [cx + (x - cx) * 0.62, cz + (z - cz) * 0.62] as [number, number]);
    const innerGeo = planExtrude(inner, 0.05, 0.18);
    planarTopUVs(innerGeo, 0, 0);
    registerMesh(`delta-inset-${side}`, new THREE.Mesh(innerGeo, [matHullLight, matHullSide]), node, id, true);
    addSocket(id, 'socket-antenna', node, [-1.5, 0.2, sign * 1.35]);
  }

  // ---- stern block + engine nozzles ---------------------------------------
  const sternNode = makeNode('stern-block', hullNode, [-2.7, 0, 0]);
  const sternMesh = new THREE.Mesh(box(1.1, 1.0, 1.7), matGreeble);
  registerMesh('stern-block', sternMesh, sternNode, 'stern-block');
  // stern collar plates bridging the nozzle bank to the hull sides
  for (const sign of [-1, 1]) {
    const collar = new THREE.Mesh(box(0.6, 0.55, 0.45), matGreebleLight);
    collar.position.set(-0.3, 0, sign * 0.72);
    registerMesh(`stern-collar-${sign < 0 ? 'port' : 'starboard'}`, collar, sternNode, 'stern-block', true);
  }
  const NOZZLES: [string, number, number][] = [
    ['center', 0.0, 0.24], ['port', -0.5, 0.2], ['starboard', 0.5, 0.2],
  ];
  for (const [nid, z, r] of NOZZLES) {
    const id = `engine-nozzle-${nid}`;
    addSocket('stern-block', `socket-nozzle-${nid}`, sternNode, [-0.6, 0, z]);
    const node = makeNode(id, sternNode, [-0.45, 0, z]);
    // housing: lathe-like profile via cylinder segments along -X
    const housing = new THREE.Mesh(new THREE.CylinderGeometry(r, r * 0.92, 0.9, 24), matGreeble);
    housing.rotation.z = Math.PI / 2;
    registerMesh(id, housing, node, id);
    // nozzle rim ring + dark bore: reads as an engine bell from plan view
    const rim = new THREE.Mesh(new THREE.TorusGeometry(r * 0.88, r * 0.12, 8, 24), matGreebleLight);
    rim.rotation.y = Math.PI / 2;
    rim.position.x = -0.45;
    registerMesh(`${id}-rim`, rim, node, id, true);
    const bore = new THREE.Mesh(new THREE.CircleGeometry(r * 0.8, 20), new THREE.MeshStandardMaterial({
      name: 'mat-nozzle-bore', color: '#0b0c0e', metalness: 0.3, roughness: 0.9,
    }));
    bore.rotation.y = -Math.PI / 2;
    bore.position.x = -0.46;
    registerMesh(`${id}-bore`, bore, node, id, true);
    // collarRibs: three raised rings
    const ribGeo = new THREE.TorusGeometry(r * 1.02, r * 0.09, 8, 24);
    const ribs = new THREE.InstancedMesh(ribGeo, matGreebleLight, 3);
    const rot = new THREE.Matrix4().makeRotationY(Math.PI / 2);
    for (let i = 0; i < 3; i += 1) {
      const mm = new THREE.Matrix4().copy(rot);
      mm.setPosition(-0.32 + i * 0.3, 0, 0);
      ribs.setMatrixAt(i, mm);
    }
    ribs.instanceMatrix.needsUpdate = true;
    registerMesh(`${id}-ribs`, ribs, node, id, true);
    // glowCone + core disc (additive) pointing -X
    // soft exhaust plume: squashed sphere reads as a glow blob from any angle
    const plume = new THREE.Mesh(new THREE.SphereGeometry(r * 0.85, 20, 14), matGlowCone);
    plume.scale.set(2.2, 1, 1);
    plume.position.x = -0.72;
    plume.name = `${id}-glow-cone`;
    node.add(plume);
    glowMeshes.push(plume);
    const core = new THREE.Mesh(new THREE.CircleGeometry(r * 0.7, 20), matGlowCore);
    core.rotation.y = -Math.PI / 2;
    core.position.x = -0.47;
    core.name = `${id}-glow-core`;
    node.add(core);
    glowMeshes.push(core);
  }

  // ---- side nacelles with axial ribs --------------------------------------
  for (const side of ['port', 'starboard'] as const) {
    const sign = side === 'port' ? -1 : 1;
    const id = `nacelle-${side}`;
    const node = makeNode(id, hullNode, [-2.0, 0.15, sign * 0.82]);
    registerMesh(id, new THREE.Mesh(box(1.2, 0.55, 0.35), matGreeble), node, id);
    const finGeo = box(0.04, 0.59, 0.39);
    const fins = new THREE.InstancedMesh(finGeo, matGreebleLight, 5);
    for (let i = 0; i < 5; i += 1) {
      m4.setPosition(-0.48 + i * 0.24, 0, 0);
      fins.setMatrixAt(i, m4);
    }
    fins.instanceMatrix.needsUpdate = true;
    registerMesh(`${id}-fins`, fins, node, id, true);
  }

  // ---- bow flank blocks: small greeble stations at the measured 0.76 bump --
  for (const side of ['port', 'starboard'] as const) {
    const sign = side === 'port' ? -1 : 1;
    const id = `bow-flank-${side}`;
    const node = makeNode(id, bowNode, [-0.2, 0.15, sign * 0.68]);
    registerMesh(id, new THREE.Mesh(box(0.55, 0.22, 0.16), matGreeble), node, 'bow-wedge', true);
    const rod = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.012, 0.5, 8), matGreebleLight);
    rod.rotation.z = Math.PI / 2;
    rod.position.set(0.45, 0.05, 0);
    registerMesh(`${id}-rod`, rod, node, 'bow-wedge', true);
  }

  // ---- module pods (aft big / fore small) + greeble + turrets -------------
  // measured stations: aft pods outer edge 1.35 (x -3.25..-2.1), fore pods
  // outer edge 1.06 (x 1.45..2.55)
  const PODS = {
    aft: { dims: [1.5, 0.6, 0.48] as const, local: [-1.05, 0.2] as const, z: 1.11 },
    fore: { dims: [1.1, 0.45, 0.3] as const, local: [3.6, 0.2] as const, z: 0.91 },
  };
  const podRng = mulberry32(777);
  for (const loc of ['aft', 'fore'] as const) {
    const p = PODS[loc];
    for (const side of ['port', 'starboard'] as const) {
      const sign = side === 'port' ? -1 : 1;
      const id = `pod-${loc}-${side}`;
      const node = makeNode(id, hullNode, [p.local[0], p.local[1], sign * p.z]);
      registerMesh(id, new THREE.Mesh(box(p.dims[0], p.dims[1], p.dims[2]), matGreeble), node, id);
      // greebleBlocks: seeded stacked boxes on the pod shell
      const gCount = loc === 'aft' ? 14 : 10;
      const gGeo = box(1, 1, 1);
      const greeble = new THREE.InstancedMesh(gGeo, matGreebleLight, gCount);
      for (let i = 0; i < gCount; i += 1) {
        const gw = 0.12 + podRng() * 0.35;
        const gh = 0.06 + podRng() * 0.14;
        const gd = 0.1 + podRng() * 0.3;
        const gx = (podRng() - 0.5) * (p.dims[0] - gw);
        const gz = (podRng() - 0.5) * (p.dims[2] - gd);
        const mm = new THREE.Matrix4().makeScale(gw, gh, gd);
        mm.setPosition(gx, p.dims[1] / 2 + gh / 2 - 0.01, gz);
        greeble.setMatrixAt(i, mm);
      }
      greeble.instanceMatrix.needsUpdate = true;
      registerMesh(`${id}-greeble`, greeble, node, id, true);
      if (loc === 'aft') {
        // litSlots on the pod outboard face
        const slots = new THREE.InstancedMesh(box(0.16, 0.05, 0.02), matAccent, 4);
        for (let i = 0; i < 4; i += 1) {
          m4.setPosition(-0.5 + i * 0.34, 0.08, sign * (p.dims[2] / 2 + 0.005));
          slots.setMatrixAt(i, m4);
        }
        slots.instanceMatrix.needsUpdate = true;
        registerMesh(`${id}-lit-slots`, slots, node, id, true);
      }
      addSocket(id, 'socket-turret', node, [p.dims[0] * 0.25, p.dims[1] / 2, 0]);
      // turret: base ring + housing + twin barrels pointing aft (-X)
      const tid = `turret-${loc}-${side}`;
      const tNode = makeNode(tid, node, [p.dims[0] * 0.25, p.dims[1] / 2, 0]);
      const base = new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.24, 0.08, 20), matGreebleLight);
      base.position.y = 0.04;
      registerMesh(`${tid}-base`, base, tNode, tid, true);
      const head = new THREE.Mesh(box(0.34, 0.16, 0.3), matGreebleLight);
      head.position.y = 0.15;
      registerMesh(tid, head, tNode, tid);
      const barrelGeo = new THREE.CylinderGeometry(0.025, 0.03, 0.55, 10);
      const barrels = new THREE.InstancedMesh(barrelGeo, matGreeble, 2);
      const bRot = new THREE.Matrix4().makeRotationZ(Math.PI / 2);
      for (let i = 0; i < 2; i += 1) {
        const mm = new THREE.Matrix4().copy(bRot);
        mm.setPosition(-0.4, 0.15, (i === 0 ? -1 : 1) * 0.06);
        barrels.setMatrixAt(i, mm);
      }
      barrels.instanceMatrix.needsUpdate = true;
      registerMesh(`${tid}-barrels`, barrels, tNode, tid, true);
    }
  }

  // ---- antenna masts on delta plates --------------------------------------
  for (const side of ['port', 'starboard'] as const) {
    const sign = side === 'port' ? -1 : 1;
    const id = `antenna-${side}`;
    const node = makeNode(id, nodes[`delta-plate-${side}`], [-1.45, 0.23, sign * 1.1]);
    const rodGeo = new THREE.CylinderGeometry(0.015, 0.015, 0.9, 8);
    const rods = new THREE.InstancedMesh(rodGeo, matGreebleLight, 2);
    const rRot = new THREE.Matrix4().makeRotationZ(Math.PI / 2);
    for (let i = 0; i < 2; i += 1) {
      const mm = new THREE.Matrix4().copy(rRot);
      mm.setPosition(-0.45, 0, (i === 0 ? -1 : 1) * 0.05);
      rods.setMatrixAt(i, mm);
    }
    rods.instanceMatrix.needsUpdate = true;
    registerMesh(id, rods, node, id);
    const tip = new THREE.Mesh(new THREE.SphereGeometry(0.03, 8, 8), matGreebleLight);
    tip.position.set(-0.9, 0, -sign * 0.05);
    registerMesh(`${id}-tip`, tip, node, id, true);
  }

  // ---- dorsal greeble field: seeded boxes riding the hull top -------------
  const fieldNode = makeNode('greeble-field-dorsal', hullNode, [0.1, 0.5, 0]);
  const fieldRng = mulberry32(31337);
  // local deck half-beam at world x (hull amidships + bow taper), for keeping
  // scattered greeble on the deck as the hull narrows
  const deckHalfBeam = (worldX: number): number => {
    if (worldX <= 2.4) return interpBeam(hullPlanWorld, worldX) * 0.92;
    return interpBeam(bowPlanWorld, worldX) * 0.85;
  };
  const fieldCount = 150;
  const fieldMesh = new THREE.InstancedMesh(box(1, 1, 1), matGreeble, fieldCount);
  const lightEvery = 5;
  for (let i = 0; i < fieldCount; i += 1) {
    const gw = 0.08 + fieldRng() * 0.42;
    const gh = 0.03 + fieldRng() * (i % 7 === 0 ? 0.22 : 0.1);
    const gd = 0.06 + fieldRng() * 0.32;
    // spread over hull + bow decks, avoid the spine strip (|z| < 0.45)
    const gx = -3.3 + fieldRng() * 7.5;
    const worldX = gx + 0.1 - 1.6;
    const bMax = deckHalfBeam(worldX);
    let gz = (fieldRng() * 2 - 1) * bMax;
    if (Math.abs(gz) < 0.45 && worldX < 3.2) gz = Math.sign(gz || 1) * (0.45 + fieldRng() * Math.max(0.05, bMax - 0.45));
    const mm = new THREE.Matrix4().makeScale(gw, gh, gd);
    // bow deck plateaus sit higher than the amidships deck
    const gy = worldX > 2.4 ? (worldX > 4.0 ? 0.1 : 0.18) : gh / 2 - 0.02;
    mm.setPosition(gx, gy, gz);
    fieldMesh.setMatrixAt(i, mm);
    void lightEvery;
  }
  fieldMesh.instanceMatrix.needsUpdate = true;
  registerMesh('greeble-field-dorsal', fieldMesh, fieldNode, 'hull-core', true);
  // plate-top module clusters: each delta plate carries a few raised boxes
  const plateRng = mulberry32(9001);
  for (const side of ['port', 'starboard'] as const) {
    const sign = side === 'port' ? -1 : 1;
    const cluster = new THREE.InstancedMesh(box(1, 1, 1), matGreeble, 8);
    for (let i = 0; i < 8; i += 1) {
      const gw = 0.15 + plateRng() * 0.35;
      const gh = 0.03 + plateRng() * 0.07;
      const gd = 0.12 + plateRng() * 0.28;
      const gx = -1.2 + plateRng() * 1.9;
      const gz = sign * (1.0 + plateRng() * 0.6);
      const mm = new THREE.Matrix4().makeScale(gw, gh, gd);
      mm.setPosition(gx, 0.18 + gh / 2, gz);
      cluster.setMatrixAt(i, mm);
    }
    cluster.instanceMatrix.needsUpdate = true;
    registerMesh(`delta-greeble-${side}`, cluster, nodes[`delta-plate-${side}`], `delta-plate-${side}`, true);
  }

  // ---- runtime contract ----------------------------------------------------
  addSocket('root', 'socket-hover-anchor', root, [0, 0, 0]);

  const partIds = Object.keys(nodes).filter((id) => id !== 'root');
  const basePositions = new Map<string, THREE.Vector3>();
  for (const id of partIds) basePositions.set(id, nodes[id].position.clone());

  const runtime: SculptRuntime = {
    nodes,
    meshes,
    sockets: socketMap,
    colliders,
    destructionGroups,
    parts: partIds,
    // idle animation: engine glow pulse + slow hover drift
    tick: (t: number) => {
      const pulse = 0.85 + 0.15 * Math.sin(t * 3.1) + 0.05 * Math.sin(t * 7.7);
      for (const g of glowMeshes) {
        const m = g.material as THREE.MeshBasicMaterial;
        m.opacity = (g.name.includes('core') ? 0.95 : 0.55) * pulse;
      }
      root.position.y = Math.sin(t * 0.6) * 0.04;
      root.rotation.z = Math.sin(t * 0.45) * 0.004;
    },
    // explode by SCALING the part layout about the model centre (assembly gate:
    // separates parts by opening gaps, never a uniform same-distance push).
    // Detail meshes flagged explodeWithParent ride their pivot node, so explode
    // and part-picking share one definition of "a part": the pivot nodes.
    explode: (factor: number) => {
      root.updateWorldMatrix(true, true);
      const center = new THREE.Vector3(0, 0, 0);
      for (const id of partIds) {
        const node = nodes[id];
        const parent = node.parent!;
        const worldBase = parent.localToWorld(basePositions.get(id)!.clone());
        const target = center.clone().addScaledVector(worldBase.sub(center), 1 + factor);
        node.position.copy(parent.worldToLocal(target));
      }
    },
  };
  root.userData.sculptRuntime = runtime;
  return root;
}

// deterministic review camera framing (plan view matches the reference)
export function frameTopDownOrtho(aspect: number, margin = 1.065): THREE.OrthographicCamera {
  // Framing matches the reference photo: the ship's centerline sits ~26 px above
  // the image center, and the hull fills ~94% of the frame width.
  const width = 10.0 * margin;
  const height = width / aspect;
  const zOffset = 0.18;
  const cam = new THREE.OrthographicCamera(-width / 2, width / 2, height / 2, -height / 2, 0.1, 100);
  cam.position.set(0, 20, zOffset);
  cam.up.set(0, 0, -1); // image up = port side (-Z); bow (+X) points image-right
  cam.lookAt(0, 0, zOffset);
  cam.updateProjectionMatrix();
  return cam;
}

export function configureRenderer(renderer: THREE.WebGLRenderer): void {
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
}
