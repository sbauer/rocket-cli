// A prototype of the 3D scene with Three.js. It replaces createScene from
// scene.js, keeps its interface, and uses the page's other scripts: poseAt and
// lastAt from playback.js, fieldOf from field.js, axes, teamName and BALL_RADIUS
// from renderer.js, and viewMatrix, GOAL_HEIGHT and carMesh from scene.js.
//
// Everything is in Unreal units, which are left-handed. The world is mirrored
// along Y so that Three.js, which is right-handed, shows it the same way.
/* global poseAt, lastAt, fieldOf, STANDARD_FIELD, axes, teamName, BALL_RADIUS, viewMatrix, GOAL_HEIGHT, carMesh */

import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

const CEILING = 2044;
const RAMP = 256;
const WHEEL_HEIGHT = 17;
const PAINT = { blue: 0x0f4fe0, orange: 0xf05200, none: 0x8b979e };
const GLOW = { blue: new THREE.Color(0.25, 0.55, 1), orange: new THREE.Color(1, 0.45, 0.1), none: new THREE.Color(0.8, 0.85, 0.9) };

// Boost pads of the standard field.
const BIG_PADS = [[3584, 0], [-3584, 0], [3072, 4096], [-3072, 4096], [3072, -4096], [-3072, -4096]];
const SMALL_PADS = [[0, -4240], [-1792, -4184], [1792, -4184], [-940, -3308], [940, -3308], [0, -2816], [-3584, -2484],
  [3584, -2484], [-1788, -2300], [1788, -2300], [-2048, -1036], [0, -1024], [2048, -1036], [-1024, 0], [1024, 0],
  [-2048, 1036], [0, 1024], [2048, 1036], [-1788, 2300], [1788, 2300], [-3584, 2484], [3584, 2484], [0, 2816],
  [-940, 3310], [940, 3308], [0, 4240], [-1792, 4184], [1792, 4184]];

function createScene3d(canvas, timeline) {
  let renderer;
  try {
    renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance', stencil: false });
  } catch (error) {
    return null;
  }
  renderer.setPixelRatio(1);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;
  renderer.shadowMap.type = THREE.PCFShadowMap;

  const known = fieldOf(timeline.map);
  const field = known || STANDARD_FIELD;
  const scene = new THREE.Scene();
  scene.fog = new THREE.FogExp2(0x0a1424, 0.000032);
  const world = new THREE.Group();
  world.scale.set(1, -1, 1);
  scene.add(world);
  const eyeCamera = new THREE.PerspectiveCamera(50, 1, 40, 60000);
  eyeCamera.up.set(0, 0, 1);

  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(environmentScene(), 0.03).texture;
  scene.environmentIntensity = 0.55;
  pmrem.dispose();

  const sky = skyDome();
  scene.add(sky);
  const sun = addLights(world);
  const arenaGroup = arena(field);
  world.add(arenaGroup);
  const crowdState = arenaGroup.userData.cheering;
  if (known && known.goal) world.add(boostPads());

  const boosts = (timeline.players || []).map((_, player) => (timeline.boost || []).filter((change) => change.player === player));
  const cars = createCars(world);
  const balls = createBalls(world);
  const effects = createEffects(world);
  const ballTracks = timeline.tracks.filter((track) => track.kind === 'ball').sort((a, b) => a.t[0] - b.t[0]);
  const scoredAt = (goal) => {
    const track = lastAt(ballTracks, goal.t, ({ t }) => t[0]);
    return track && poseAt(track, Math.min(goal.t, track.end)).position;
  };

  let composer = null;
  let bloom = null;
  let quality = null;
  let size = [0, 0];
  const gl = renderer.getContext();
  const maxSize = Math.min(gl.getParameter(gl.MAX_RENDERBUFFER_SIZE), ...gl.getParameter(gl.MAX_VIEWPORT_DIMS));

  function resize(width, height, next) {
    const changed = quality !== next;
    if (!changed && size[0] === width && size[1] === height) return true;
    size = [width, height];
    renderer.setSize(width, height, false);
    if (changed) {
      quality = next;
      renderer.shadowMap.enabled = quality.shadow > 0;
      world.traverse((object) => {
        if (object.isDirectionalLight && object.castShadow) {
          object.shadow.mapSize.set(quality.shadow || 1, quality.shadow || 1);
          if (object.shadow.map) {
            object.shadow.map.dispose();
            object.shadow.map = null;
          }
        }
        if (object.userData.crowd) object.visible = quality.crowd > 0;
      });
      if (composer) composer.dispose();
      const target = new THREE.WebGLRenderTarget(width, height, { type: THREE.HalfFloatType, samples: quality.samples });
      composer = new EffectComposer(renderer, target);
      composer.addPass(new RenderPass(scene, eyeCamera));
      bloom = new UnrealBloomPass(new THREE.Vector2(width, height), 0.5, 0.4, 0.95);
      bloom.enabled = quality.shadow > 0;
      composer.addPass(bloom);
      composer.addPass(new OutputPass());
    }
    composer.setPixelRatio(1);
    composer.setSize(width, height);
    return true;
  }

  function render(state, camera) {
    const { time } = state;
    const aspect = size[0] / size[1];
    eyeCamera.fov = camera.fov;
    eyeCamera.near = camera.near || 40;
    eyeCamera.far = 60000;
    eyeCamera.aspect = aspect;
    eyeCamera.position.set(camera.eye[0], -camera.eye[1], camera.eye[2]);
    eyeCamera.lookAt(camera.target[0], -camera.target[1], camera.target[2]);
    eyeCamera.updateProjectionMatrix();
    sky.position.copy(eyeCamera.position);
    followShadow(sun, camera, quality ? quality.shadow : 0);

    const boosting = (player, t) => {
      if (player === null || !boosts[player]) return false;
      const change = lastAt(boosts[player], t);
      return Boolean(change && change.active);
    };
    crowdState.time.value = time / 1000;
    crowdState.cheer.value = state.goal ? Math.max(0, 1 - (time - state.goal.t) / 6000) : 0;
    cars.update(state.cars, camera, time, boosting);
    balls.update(state.balls);
    effects.update(state, time, boosting, eyeCamera, size[1], scoredAt);

    composer.render();
    return viewMatrix(camera, aspect);
  }

  return { maxSize, resize, render };
}

function followShadow(sun, camera, size) {
  if (!size) return;
  const [ex, ey, ez] = camera.eye;
  const [tx, ty, tz] = camera.target;
  const reach = Math.max(1000, Math.min(7200, Math.hypot(tx - ex, ty - ey) * 0.6 + Math.abs(ez) * 0.4));
  const texel = (2 * reach) / size;
  const fx = Math.round((ex + tx) / 2 / texel) * texel;
  const fy = Math.round((ey + ty) / 2 / texel) * texel;
  const shadow = sun.shadow.camera;
  shadow.left = shadow.bottom = -reach;
  shadow.right = shadow.top = reach;
  shadow.updateProjectionMatrix();
  sun.target.position.set(fx, fy, 0);
  sun.position.set(fx, fy, 0).add(sun.userData.offset);
}

// The arena.

function corners({ x, y, corner }) {
  return [[x - corner, -y], [x, corner - y], [x, y - corner], [x - corner, y],
    [corner - x, y], [-x, y - corner], [-x, corner - y], [corner - x, -y]];
}

// edgesOf returns the sides of the field with the direction into it at each end,
// split where the goals are.
function edgesOf(field) {
  const points = corners(field);
  const inward = points.map((a, i) => {
    const b = points[(i + 1) % points.length];
    const n = new THREE.Vector2(a[1] - b[1], b[0] - a[0]).normalize();
    return n.x * (a[0] + b[0]) + n.y * (a[1] + b[1]) > 0 ? n.negate() : n;
  });
  const miter = (i) => {
    const a = inward[(i + points.length - 1) % points.length];
    const b = inward[i];
    return a.clone().add(b).divideScalar(1 + a.dot(b));
  };
  const edges = [];
  points.forEach((a, i) => {
    const j = (i + 1) % points.length;
    const b = points[j];
    const start = { at: new THREE.Vector2(...a), offset: miter(i) };
    const end = { at: new THREE.Vector2(...b), offset: miter(j) };
    const back = Math.abs(a[1]) === field.y && a[1] === b[1];
    if (back && field.goal) {
      const n = inward[i];
      const side = Math.sign(b[0] - a[0]);
      const post = (x) => ({ at: new THREE.Vector2(x, a[1]), offset: n });
      edges.push({ from: start, to: post(-side * field.goal.x), goal: false });
      edges.push({ from: post(-side * field.goal.x), to: post(side * field.goal.x), goal: true, team: a[1] < 0 ? 'blue' : 'orange' });
      edges.push({ from: post(side * field.goal.x), to: end, goal: false });
    } else {
      edges.push({ from: start, to: end, goal: false });
    }
  });
  return edges;
}

// sweep makes a surface along edges with a profile of [inward, up] points.
function sweep(edges, profileOf, colorOf) {
  const parts = [];
  for (const edge of edges) {
    const profile = profileOf(edge);
    if (!profile) continue;
    const positions = [];
    const colors = [];
    for (const end of [edge.from, edge.to]) {
      for (const [d, z] of profile) {
        const x = end.at.x + end.offset.x * d;
        const y = end.at.y + end.offset.y * d;
        positions.push(x, y, z);
        if (colorOf) colors.push(...colorOf(x, y, z));
      }
    }
    const n = profile.length;
    const index = [];
    for (let k = 0; k < n - 1; k++) index.push(k, k + 1, n + k, k + 1, n + k + 1, n + k);
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    if (colorOf) geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    geometry.setIndex(index);
    geometry.computeVertexNormals();
    parts.push(geometry);
  }
  return mergeGeometries(parts);
}

function teamTint(y, length) {
  const s = Math.max(-1, Math.min(1, y / length));
  const blue = GLOW.blue;
  const orange = GLOW.orange;
  const mix = (s + 1) / 2;
  const sharp = mix < 0.5 ? 0 : 1;
  const w = Math.min(1, Math.abs(s) * 1.6);
  const r = (sharp ? orange.r : blue.r) * w + 0.75 * (1 - w);
  const g = (sharp ? orange.g : blue.g) * w + 0.8 * (1 - w);
  const b = (sharp ? orange.b : blue.b) * w + 0.9 * (1 - w);
  return [r, g, b];
}

function arena(field) {
  const group = new THREE.Group();
  const edges = edgesOf(field);
  const ramp = [];
  for (let k = 0; k <= 10; k++) {
    const a = (k / 10) * (Math.PI / 2);
    ramp.push([RAMP - RAMP * Math.sin(a), RAMP - RAMP * Math.cos(a)]);
  }

  // The floor.
  const shape = new THREE.Shape(corners(field).map(([x, y]) => new THREE.Vector2(x, y)));
  const floor = new THREE.ShapeGeometry(shape);
  const uv = floor.attributes.uv;
  for (let i = 0; i < uv.count; i++) {
    uv.setXY(i, (floor.attributes.position.getX(i) + field.x) / (2 * field.x), (floor.attributes.position.getY(i) + field.y) / (2 * field.y));
  }
  const turf = new THREE.CanvasTexture(turfCanvas(field));
  turf.colorSpace = THREE.SRGBColorSpace;
  turf.anisotropy = 8;
  const floorMesh = new THREE.Mesh(floor, new THREE.MeshStandardMaterial({ map: turf, roughness: 0.92, metalness: 0, envMapIntensity: 0.4 }));
  floorMesh.receiveShadow = true;
  group.add(floorMesh);

  // Ramps between floor and walls.
  const rampMesh = new THREE.Mesh(sweep(edges, (edge) => (edge.goal ? null : ramp)),
    new THREE.MeshStandardMaterial({ color: 0x1c2a36, roughness: 0.55, metalness: 0.35, side: THREE.DoubleSide }));
  rampMesh.receiveShadow = true;
  group.add(rampMesh);

  // Glass walls, and lines that glow in the team colors.
  const walls = sweep(edges, (edge) => (edge.goal ? [[0, GOAL_HEIGHT], [0, CEILING]] : [[0, RAMP], [0, CEILING]]));
  group.add(new THREE.Mesh(walls, new THREE.MeshPhysicalMaterial({
    color: 0x9cc2ff, transparent: true, opacity: 0.07, roughness: 0.05, metalness: 0.1, side: THREE.DoubleSide,
    depthWrite: false, envMapIntensity: 1.5,
  })));
  group.add(wallLines(edges, field));

  // Outside the arena.
  const apron = new THREE.Mesh(new THREE.PlaneGeometry(60000, 60000),
    new THREE.MeshStandardMaterial({ color: 0x0b131c, roughness: 0.95 }));
  apron.position.z = -4;
  group.add(apron);
  const crowd = stands(field, edges);
  group.add(crowd);
  group.userData.cheering = crowd.userData;
  if (field.goal) {
    group.add(goal(field, -1, 'blue'));
    group.add(goal(field, 1, 'orange'));
  }
  return group;
}

function turfCanvas(field) {
  const W = 1536;
  const H = Math.round((W * field.y) / field.x);
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const c = canvas.getContext('2d');
  const px = (x) => ((x + field.x) / (2 * field.x)) * W;
  const py = (y) => (1 - (y + field.y) / (2 * field.y)) * H;
  const unit = W / (2 * field.x);

  c.fillStyle = '#2d6a37';
  c.fillRect(0, 0, W, H);
  const bands = 18;
  for (let i = 0; i < bands; i++) {
    c.fillStyle = i % 2 ? '#2a6334' : '#33743f';
    c.fillRect(0, (i * H) / bands, W, H / bands + 1);
  }
  // Grain.
  const random = seeded(7);
  for (let i = 0; i < 60000; i++) {
    c.fillStyle = `rgba(${random() < 0.5 ? '0,0,0' : '160,220,150'},${0.025 + random() * 0.03})`;
    c.fillRect(random() * W, random() * H, 1 + random() * 2, 1 + random() * 3);
  }
  // Each half takes on its team's color near the goal.
  for (const [y0, y1, color] of [[field.y, field.y * 0.35, '40,110,255'], [-field.y, -field.y * 0.35, '255,120,30']]) {
    const g = c.createLinearGradient(0, py(-y0), 0, py(-y1));
    g.addColorStop(0, `rgba(${color},0.22)`);
    g.addColorStop(1, `rgba(${color},0)`);
    c.fillStyle = g;
    c.fillRect(0, 0, W, H);
  }
  // Hexagons, faintly.
  c.strokeStyle = 'rgba(255,255,255,0.022)';
  c.lineWidth = 1.5;
  const r = 180 * unit;
  for (let row = 0, y = 0; y < H + r; row++, y += r * 1.5) {
    for (let x = (row % 2) * r * 0.866; x < W + r; x += r * 1.732) {
      c.beginPath();
      for (let k = 0; k < 6; k++) {
        const a = Math.PI / 6 + (k * Math.PI) / 3;
        c[k ? 'lineTo' : 'moveTo'](x + r * Math.cos(a), y + r * Math.sin(a));
      }
      c.closePath();
      c.stroke();
    }
  }
  // Lines.
  c.strokeStyle = 'rgba(255,255,255,0.82)';
  c.lineWidth = Math.max(2, 22 * unit);
  c.beginPath();
  c.moveTo(px(-field.x), py(0));
  c.lineTo(px(field.x), py(0));
  c.stroke();
  c.beginPath();
  c.arc(px(0), py(0), field.circle * unit, 0, 2 * Math.PI);
  c.stroke();
  c.beginPath();
  c.arc(px(0), py(0), 40 * unit, 0, 2 * Math.PI);
  c.fillStyle = 'rgba(255,255,255,0.82)';
  c.fill();
  if (field.goal) {
    for (const s of [-1, 1]) {
      const back = s * field.y;
      c.beginPath();
      c.moveTo(px(-1800), py(back));
      c.lineTo(px(-1800), py(back - s * 1100));
      c.arcTo(px(0), py(back - s * 1700), px(1800), py(back - s * 1100), 2200 * unit);
      c.lineTo(px(1800), py(back - s * 1100));
      c.lineTo(px(1800), py(back));
      c.stroke();
    }
  }
  // The edge.
  c.strokeStyle = 'rgba(255,255,255,0.5)';
  c.lineWidth = Math.max(2, 18 * unit);
  c.beginPath();
  corners({ x: field.x - 60, y: field.y - 60, corner: field.corner - 25 })
    .forEach(([x, y], i) => c[i ? 'lineTo' : 'moveTo'](px(x), py(y)));
  c.closePath();
  c.stroke();
  return canvas;
}

function wallLines(edges, field) {
  const positions = [];
  const colors = [];
  const line = (a, b) => {
    positions.push(...a, ...b);
    colors.push(...teamTint(a[1], field.y), ...teamTint(b[1], field.y));
  };
  const at = (end, d, z) => [end.at.x + end.offset.x * d, end.at.y + end.offset.y * d, z];
  for (const edge of edges) {
    for (const z of edge.goal ? [GOAL_HEIGHT, CEILING] : [RAMP, 1100, CEILING]) line(at(edge.from, 0, z), at(edge.to, 0, z));
    const length = edge.from.at.distanceTo(edge.to.at);
    const panels = Math.max(1, Math.round(length / 640));
    for (let k = 0; k <= panels; k++) {
      const s = k / panels;
      const p = edge.from.at.clone().lerp(edge.to.at, s);
      line([p.x, p.y, edge.goal ? GOAL_HEIGHT : RAMP], [p.x, p.y, CEILING]);
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  const lines = new THREE.LineSegments(geometry, new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.55 }));

  // A bright strip along the top of the ramps.
  const strip = sweep(edges, (edge) => (edge.goal ? null : [[2, RAMP - 10], [0, RAMP + 10]]), (x, y) => teamTint(y, field.y).map((v) => v * 3.2));
  const group = new THREE.Group();
  group.add(lines);
  group.add(new THREE.Mesh(strip, new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide, toneMapped: false })));
  return group;
}

function stands(field, edges) {
  const group = new THREE.Group();
  const start = field.goal ? field.goal.y - field.y + 250 : 300;
  const profile = [[-start, 0], [-start, 700]];
  const rows = [];
  for (let k = 0; k < 28; k++) {
    const d = -start - 60 - k * 160;
    const z = 700 + k * 92;
    profile.push([d, z], [d - 160, z]);
    rows.push([d - 80, z]);
  }
  const back = profile[profile.length - 1];
  profile.push([back[0], back[1] + 900], [back[0] + 1300, back[1] + 1300], [back[0] + 1400, back[1] + 1200]);
  const plain = edges.map((edge) => ({ ...edge, goal: false }));
  const standsMesh = new THREE.Mesh(sweep(plain, () => profile),
    new THREE.MeshStandardMaterial({ color: 0x18212c, roughness: 0.85, metalness: 0.1, side: THREE.DoubleSide }));
  standsMesh.receiveShadow = true;
  group.add(standsMesh);

  // The crowd.
  const random = seeded(11);
  const spots = [];
  for (const edge of plain) {
    for (const [d, z] of rows) {
      const a = edge.from.at.clone().addScaledVector(edge.from.offset, d);
      const b = edge.to.at.clone().addScaledVector(edge.to.offset, d);
      const count = Math.floor(a.distanceTo(b) / 95);
      for (let i = 0; i < count; i++) {
        if (random() < 0.12) continue;
        const p = a.clone().lerp(b, (i + 0.5 + (random() - 0.5) * 0.4) / count);
        spots.push([p.x, p.y, z, random()]);
      }
    }
  }
  const cheer = { value: 0 };
  const time = { value: 0 };
  const crowdMaterial = new THREE.MeshStandardMaterial({ roughness: 0.8 });
  crowdMaterial.onBeforeCompile = (shader) => {
    shader.uniforms.cheer = cheer;
    shader.uniforms.time = time;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nuniform float cheer, time;')
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        float phase = fract(sin(float(gl_InstanceID) * 12.9898) * 43758.5453);
        transformed.z += cheer * abs(sin(time * (7. + 3. * phase) + phase * 6.283)) * 28.;`);
  };
  const body = new THREE.BoxGeometry(34, 28, 52).translate(0, 0, 26);
  const head = new THREE.SphereGeometry(13, 8, 6).translate(0, 0, 66);
  const matrix = new THREE.Matrix4();
  const color = new THREE.Color();
  const skin = new THREE.Color();
  const palette = [0xdfe6ee, 0x2b3440, 0x6b7480, 0xc9a27a, 0x3d2b22];
  const skins = [0xf1c7a5, 0xd8a47f, 0xa86f4c, 0x6b4430];
  const bodies = new THREE.InstancedMesh(body, crowdMaterial, spots.length);
  const heads = new THREE.InstancedMesh(head, crowdMaterial, spots.length);
  spots.forEach(([x, y, z, r], i) => {
    matrix.makeTranslation(x, y, z);
    bodies.setMatrixAt(i, matrix);
    heads.setMatrixAt(i, matrix);
    const team = y < 0 ? PAINT.blue : PAINT.orange;
    color.set(r < 0.5 ? team : palette[Math.floor(r * 97) % palette.length]);
    bodies.setColorAt(i, color.multiplyScalar(0.6 + 0.4 * ((r * 13.7) % 1)));
    heads.setColorAt(i, skin.set(skins[Math.floor(r * 53) % skins.length]).multiplyScalar(0.7));
  });
  for (const crowd of [bodies, heads]) {
    crowd.userData.crowd = true;
    crowd.frustumCulled = false;
    group.add(crowd);
  }
  group.userData.cheer = cheer;
  group.userData.time = time;

  // Floodlights on the edge of the roof.
  const lip = back[0] + 1380;
  const lipZ = back[1] + 1180;
  const lights = [];
  for (const edge of plain) {
    const a = edge.from.at.clone().addScaledVector(edge.from.offset, lip);
    const b = edge.to.at.clone().addScaledVector(edge.to.offset, lip);
    const count = Math.max(1, Math.floor(a.distanceTo(b) / 420));
    for (let i = 0; i < count; i++) {
      const p = a.clone().lerp(b, (i + 0.5) / count);
      lights.push([p.x, p.y]);
    }
  }
  const lamp = new THREE.BoxGeometry(150, 150, 50);
  const lamps = new THREE.InstancedMesh(lamp, new THREE.MeshBasicMaterial({ color: new THREE.Color(3, 2.9, 2.6), toneMapped: false }), lights.length);
  lights.forEach(([x, y], i) => lamps.setMatrixAt(i, matrix.makeTranslation(x, y, lipZ)));
  group.add(lamps);
  return group;
}

function goal(field, side, team) {
  const group = new THREE.Group();
  const { x: width, y: depth } = field.goal;
  const front = side * field.y;
  const backY = side * depth;
  const glow = GLOW[team];
  const frame = new THREE.MeshStandardMaterial({ color: 0xe8eef5, metalness: 0.6, roughness: 0.25, emissive: glow, emissiveIntensity: 1.6 });
  const post = (x) => {
    const mesh = new THREE.Mesh(new THREE.CylinderGeometry(16, 16, GOAL_HEIGHT, 16), frame);
    mesh.rotation.x = Math.PI / 2;
    mesh.position.set(x, front, GOAL_HEIGHT / 2);
    mesh.castShadow = true;
    return mesh;
  };
  group.add(post(-width), post(width));
  const bar = new THREE.Mesh(new THREE.CylinderGeometry(16, 16, 2 * width + 32, 16), frame);
  bar.rotation.z = Math.PI / 2;
  bar.position.set(0, front, GOAL_HEIGHT);
  bar.castShadow = true;
  group.add(bar);

  // The net, and the floor and back of the goal.
  const netTexture = new THREE.CanvasTexture(netCanvas());
  netTexture.wrapS = netTexture.wrapT = THREE.RepeatWrapping;
  const net = new THREE.MeshStandardMaterial({
    map: netTexture, transparent: true, alphaTest: 0.05, side: THREE.DoubleSide, color: 0xffffff,
    emissive: glow, emissiveIntensity: 0.35, roughness: 0.6, depthWrite: true,
  });
  const panel = (w, h, place) => {
    const geometry = new THREE.PlaneGeometry(w, h);
    const uv = geometry.attributes.uv;
    for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * (w / 90), uv.getY(i) * (h / 90));
    const mesh = new THREE.Mesh(geometry, net);
    place(mesh);
    group.add(mesh);
  };
  const length = Math.abs(backY - front);
  const middle = (front + backY) / 2;
  panel(2 * width, GOAL_HEIGHT, (m) => { m.rotation.x = Math.PI / 2; m.position.set(0, backY, GOAL_HEIGHT / 2); });
  panel(2 * width, length, (m) => { m.position.set(0, middle, GOAL_HEIGHT); });
  for (const s of [-1, 1]) {
    panel(length, GOAL_HEIGHT, (m) => { m.rotation.set(Math.PI / 2, Math.PI / 2, 0); m.position.set(s * width, middle, GOAL_HEIGHT / 2); });
  }
  const inside = new THREE.Mesh(new THREE.PlaneGeometry(2 * width, length),
    new THREE.MeshStandardMaterial({ color: 0x10161d, emissive: glow, emissiveIntensity: 0.18, roughness: 0.7 }));
  inside.position.set(0, middle, 1);
  inside.receiveShadow = true;
  group.add(inside);
  const line = new THREE.Mesh(new THREE.PlaneGeometry(2 * width, 26), new THREE.MeshBasicMaterial({ color: glow.clone().multiplyScalar(3), toneMapped: false }));
  line.position.set(0, front + side * 13, 2);
  group.add(line);
  return group;
}

function netCanvas() {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 64;
  const c = canvas.getContext('2d');
  c.strokeStyle = 'rgba(255,255,255,0.9)';
  c.lineWidth = 3;
  c.strokeRect(0, 0, 64, 64);
  return canvas;
}

function boostPads() {
  const group = new THREE.Group();
  const ring = new THREE.MeshStandardMaterial({ color: 0x30353c, metalness: 0.7, roughness: 0.35 });
  const light = new THREE.MeshBasicMaterial({ color: new THREE.Color(1.3, 0.75, 0.15), toneMapped: false });
  const orb = new THREE.MeshBasicMaterial({ color: new THREE.Color(1.8, 0.9, 0.12), toneMapped: false, transparent: true, opacity: 0.85 });
  for (const [x, y] of SMALL_PADS) {
    const base = new THREE.Mesh(new THREE.CylinderGeometry(70, 80, 8, 24), ring);
    base.rotation.x = Math.PI / 2;
    base.position.set(x, y, 4);
    const glow = new THREE.Mesh(new THREE.CylinderGeometry(36, 36, 10, 24), light);
    glow.rotation.x = Math.PI / 2;
    glow.position.set(x, y, 5);
    group.add(base, glow);
  }
  for (const [x, y] of BIG_PADS) {
    const base = new THREE.Mesh(new THREE.CylinderGeometry(160, 180, 14, 32), ring);
    base.rotation.x = Math.PI / 2;
    base.position.set(x, y, 7);
    const ball = new THREE.Mesh(new THREE.SphereGeometry(55, 24, 16), orb);
    ball.position.set(x, y, 110);
    group.add(base, ball);
  }
  return group;
}

// Light and sky.

function addLights(world) {
  // The sun's shadows cover only what the camera looks at, so that they are sharp.
  world.add(new THREE.HemisphereLight(0x9db8ff, 0x1d2a1f, 0.9));
  const sun = new THREE.DirectionalLight(0xfff3e2, 2.6);
  sun.position.set(-2400, 1900, 8000);
  sun.userData.offset = sun.position.clone();
  sun.target.position.set(0, 0, 0);
  sun.castShadow = true;
  const s = sun.shadow.camera;
  s.left = -6600;
  s.right = 6600;
  s.top = 7200;
  s.bottom = -7200;
  s.near = 1000;
  s.far = 16000;
  sun.shadow.bias = -0.0001;
  sun.shadow.radius = 3;
  sun.shadow.blurSamples = 12;
  sun.shadow.normalBias = 0;
  world.add(sun, sun.target);
  const fill = new THREE.DirectionalLight(0x8fb0ff, 0.6);
  fill.position.set(3000, -2500, 5000);
  world.add(fill);
  return sun;
}

const SKY_VERTEX = `
varying vec3 direction;
void main() {
  direction = normalize(position);
  vec4 at = modelViewMatrix * vec4(position, 1.);
  gl_Position = projectionMatrix * at;
  gl_Position.z = gl_Position.w; // On the far plane.
}`;

const SKY_FRAGMENT = `
varying vec3 direction;
float hash(vec3 p) { return fract(sin(dot(p, vec3(12.9898, 78.233, 37.719))) * 43758.5453); }
void main() {
  float h = direction.z;
  vec3 zenith = vec3(0.006, 0.012, 0.035);
  vec3 middle = vec3(0.02, 0.04, 0.1);
  vec3 horizon = vec3(0.16, 0.1, 0.2);
  vec3 color = mix(horizon, middle, smoothstep(-0.02, 0.25, h));
  color = mix(color, zenith, smoothstep(0.25, 0.9, h));
  vec3 cell = floor(direction * 420.);
  float star = step(0.9975, hash(cell)) * smoothstep(0.1, 0.4, h);
  color += vec3(star) * 0.8;
  gl_FragColor = vec4(color, 1.);
}`;

function skyDome() {
  const sky = new THREE.Mesh(new THREE.SphereGeometry(50000, 48, 24),
    new THREE.ShaderMaterial({ vertexShader: SKY_VERTEX, fragmentShader: SKY_FRAGMENT, side: THREE.BackSide, depthWrite: false, fog: false }));
  sky.renderOrder = -1;
  sky.frustumCulled = false;
  return sky;
}

// environmentScene is what shiny things reflect: a night sky and stadium lights.
function environmentScene() {
  const env = new THREE.Scene();
  const dome = new THREE.Mesh(new THREE.SphereGeometry(100, 32, 16), new THREE.ShaderMaterial({
    side: THREE.BackSide,
    vertexShader: 'varying vec3 d; void main() { d = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }',
    fragmentShader: 'varying vec3 d; void main() { float h = d.y; vec3 c = mix(vec3(0.05,0.06,0.08), vec3(0.08,0.12,0.22), smoothstep(-0.2, 0.6, h)); gl_FragColor = vec4(c, 1.); }',
  }));
  env.add(dome);
  const panel = new THREE.MeshBasicMaterial({ color: new THREE.Color(9, 8.6, 8) });
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * Math.PI * 2;
    const light = new THREE.Mesh(new THREE.PlaneGeometry(14, 5), panel);
    light.position.set(Math.cos(a) * 60, 32, Math.sin(a) * 60);
    light.lookAt(0, 0, 0);
    env.add(light);
  }
  const top = new THREE.Mesh(new THREE.PlaneGeometry(60, 60), new THREE.MeshBasicMaterial({ color: new THREE.Color(1.2, 1.3, 1.6) }));
  top.position.set(0, 90, 0);
  top.lookAt(0, 0, 0);
  env.add(top);
  return env;
}

// Cars.

// carParts takes the car of the classic scene, from carMesh in scene.js, and
// sorts its triangles by what they are made of. Its wheels are left out, since
// these turn.
function carParts() {
  const buckets = { paint: [], dark: [], glass: [], head: [] };
  const corners = carMesh();
  for (let i = 0; i < corners.length; i += 30) {
    const [r, g, b, a] = corners.slice(i + 6, i + 10);
    let bucket = null;
    if (a === 1) bucket = 'paint';
    else if (r === 1) bucket = 'head';
    else if (Math.abs(r - 0.1) < 1e-6) bucket = 'glass';
    else if (Math.abs(r - 0.09) < 1e-6) bucket = 'dark';
    if (!bucket) continue;
    for (let k = 0; k < 3; k++) buckets[bucket].push(corners.slice(i + k * 10, i + k * 10 + 6));
  }
  const geometryOf = (list) => {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(list.flatMap((c) => c.slice(0, 3)), 3));
    geometry.setAttribute('normal', new THREE.Float32BufferAttribute(list.flatMap((c) => c.slice(3, 6)), 3));
    return geometry;
  };
  const box = (sx, sy, sz, x, y, z) => new THREE.BoxGeometry(sx, sy, sz).translate(x, y, z).toNonIndexed().deleteAttribute('uv');
  const dark = mergeGeometries([geometryOf(buckets.dark),
    new THREE.CylinderGeometry(7, 8, 8, 16).rotateZ(Math.PI / 2).translate(-62, 0, 2).toNonIndexed().deleteAttribute('uv')]);
  const tail = mergeGeometries([box(2, 14, 3, -60.6, 26, 6), box(2, 14, 3, -60.6, -26, 6)]);
  const tires = Object.fromEntries([14, 16].map((r) => [r, new THREE.CylinderGeometry(r, r, 16, 28)]));
  const rims = Object.fromEntries([14, 16].map((r) => [r, mergeGeometries([
    new THREE.CylinderGeometry(r * 0.6, r * 0.6, 16.8, 20).toNonIndexed(),
    ...[0, 1, 2, 3, 4].map((k) => new THREE.BoxGeometry(2.2, 1.5, r * 1.15).translate(0, 8.6, 0).rotateY((k * 2 * Math.PI) / 5).toNonIndexed()),
  ])]));
  const flame = new THREE.ConeGeometry(9, 80, 16, 1, true).rotateZ(Math.PI / 2).translate(-106, 0, 2);
  const core = new THREE.ConeGeometry(5, 46, 12, 1, true).rotateZ(Math.PI / 2).translate(-88, 0, 2);
  return { paint: geometryOf(buckets.paint), dark, glass: geometryOf(buckets.glass), head: geometryOf(buckets.head), tail, tires, rims, flame, core };
}

// Where the wheels of the classic car are, with their sizes.
const WHEELS = [[38, 37, 14], [38, -37, 14], [-36, 37, 16], [-36, -37, 16]];

function createCars(world) {
  const parts = carParts();
  const paints = Object.fromEntries(Object.entries(PAINT).map(([team, color]) => [team, new THREE.MeshPhysicalMaterial({
    color, metalness: 0.15, roughness: 0.38, clearcoat: 1, clearcoatRoughness: 0.08, envMapIntensity: 0.7,
  })]));
  const flames = Object.fromEntries(Object.entries(GLOW).map(([team, color]) => [team, new THREE.MeshBasicMaterial({
    color: color.clone().lerp(new THREE.Color(1, 0.8, 0.4), 0.5).multiplyScalar(1.5), transparent: true, opacity: 0.8,
    blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false, side: THREE.DoubleSide,
  })]));
  const coreMaterial = new THREE.MeshBasicMaterial({ color: new THREE.Color(2.6, 2.3, 1.7), transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false });
  const dark = new THREE.MeshStandardMaterial({ color: 0x15181c, roughness: 0.6, metalness: 0.3 });
  const glass = new THREE.MeshPhysicalMaterial({ color: 0x101a24, roughness: 0.04, metalness: 0.8, envMapIntensity: 1.6 });
  const head = new THREE.MeshBasicMaterial({ color: new THREE.Color(2.4, 2.3, 2.1), toneMapped: false });
  const tail = new THREE.MeshBasicMaterial({ color: new THREE.Color(1.6, 0.06, 0.04), toneMapped: false });
  const rubber = new THREE.MeshStandardMaterial({ color: 0x111214, roughness: 0.92 });
  const metal = new THREE.MeshStandardMaterial({ color: 0xb8c0c8, roughness: 0.25, metalness: 1 });

  const pool = [];
  const spins = new Map();
  // The mirrored world turns faces around, so both sides cast shadows.
  const depthBoth = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking, side: THREE.DoubleSide });

  function make() {
    const car = new THREE.Group();
    car.matrixAutoUpdate = false;
    const mesh = (geometry, material) => {
      const m = new THREE.Mesh(geometry, material);
      m.castShadow = true;
      m.customDepthMaterial = depthBoth;
      car.add(m);
      return m;
    };
    const body = mesh(parts.paint, paints.none);
    mesh(parts.dark, dark);
    mesh(parts.glass, glass);
    mesh(parts.head, head).castShadow = false;
    mesh(parts.tail, tail).castShadow = false;
    const flame = new THREE.Mesh(parts.flame, flames.none);
    const core = new THREE.Mesh(parts.core, coreMaterial);
    car.add(flame, core);
    const wheels = WHEELS.map(([x, y, radius]) => {
      const wheel = new THREE.Group();
      wheel.position.set(x, y, radius - WHEEL_HEIGHT - 0.5);
      wheel.userData.radius = radius;
      const t = new THREE.Mesh(parts.tires[radius], rubber);
      t.castShadow = true;
      t.customDepthMaterial = depthBoth;
      wheel.add(t, new THREE.Mesh(parts.rims[radius], metal));
      if (y < 0) wheel.scale.y = -1;
      car.add(wheel);
      return wheel;
    });
    world.add(car);
    return { car, body, flame, core, wheels };
  }

  function update(list, camera, time, boosting) {
    while (pool.length < list.length) pool.push(make());
    pool.forEach((entry, i) => {
      const state = list[i];
      entry.car.visible = Boolean(state);
      if (!state) return;
      const team = teamName(state.team);
      entry.body.material = paints[team];
      entry.flame.material = flames[team];
      const turned = axes(state.rotation);
      const scale = camera.carScale || 1;
      const lift = (scale - 1) * WHEEL_HEIGHT;
      const p = state.position.map((v, k) => v + turned.up[k] * lift);
      const { forward: f, right: r, up: u } = turned;
      entry.car.matrix.set(
        f[0] * scale, r[0] * scale, u[0] * scale, p[0],
        f[1] * scale, r[1] * scale, u[1] * scale, p[1],
        f[2] * scale, r[2] * scale, u[2] * scale, p[2],
        0, 0, 0, 1);
      entry.car.matrixWorldNeedsUpdate = true;

      // Wheels turn with the distance driven.
      const last = spins.get(state.track) || { time, position: state.position, angle: 0 };
      const gap = time - last.time;
      let angle = last.angle;
      if (gap > 0 && gap < 250) {
        const moved = state.position.map((v, k) => v - last.position[k]);
        angle += moved[0] * f[0] + moved[1] * f[1] + moved[2] * f[2];
      }
      spins.set(state.track, { time, position: state.position, angle });
      for (const wheel of entry.wheels) wheel.rotation.y = (wheel.scale.y < 0 ? -angle : angle) / wheel.userData.radius;

      const on = boosting(state.player, time);
      entry.flame.visible = on;
      entry.core.visible = on;
      if (on) {
        const flicker = 0.8 + 0.25 * Math.sin(time * 0.09 + i) + 0.15 * Math.sin(time * 0.23 + i * 3);
        entry.flame.scale.set(flicker, 1, 1);
        entry.core.scale.set(0.9 + 0.2 * Math.sin(time * 0.17 + i), 1, 1);
      }
    });
  }

  return { update };
}

// Balls.

function ballCanvas() {
  const W = 1024;
  const H = 512;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const c = canvas.getContext('2d');
  c.fillStyle = '#bfc5cc';
  c.fillRect(0, 0, W, H);
  const r = 46;
  for (let row = 0, y = 0; y < H + r; row++, y += r * 1.5) {
    for (let x = (row % 2) * r * 0.866; x < W + r; x += r * 1.732) {
      c.beginPath();
      for (let k = 0; k < 6; k++) {
        const a = Math.PI / 6 + (k * Math.PI) / 3;
        c[k ? 'lineTo' : 'moveTo'](x + r * 0.86 * Math.cos(a), y + r * 0.86 * Math.sin(a));
      }
      c.closePath();
      c.fillStyle = (row + Math.round(x / r)) % 3 === 0 ? '#4a5058' : '#aab1b9';
      c.fill();
    }
  }
  return canvas;
}

function createBalls(world) {
  const texture = new THREE.CanvasTexture(ballCanvas());
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  const material = new THREE.MeshPhysicalMaterial({
    map: texture, roughness: 0.5, metalness: 0.05, clearcoat: 0.4, clearcoatRoughness: 0.3, envMapIntensity: 0.6,
  });
  const geometry = new THREE.SphereGeometry(BALL_RADIUS, 48, 32).rotateX(Math.PI / 2);
  const pool = [];
  function update(list) {
    while (pool.length < list.length) {
      const ball = new THREE.Mesh(geometry, material);
      ball.castShadow = true;
      ball.matrixAutoUpdate = false;
      world.add(ball);
      pool.push(ball);
    }
    pool.forEach((ball, i) => {
      const state = list[i];
      ball.visible = Boolean(state);
      if (!state) return;
      const { forward: f, right: r, up: u } = axes(state.rotation);
      const p = state.position;
      ball.matrix.set(f[0], r[0], u[0], p[0], f[1], r[1], u[1], p[1], f[2], r[2], u[2], p[2], 0, 0, 0, 1);
      ball.matrixWorldNeedsUpdate = true;
    });
  }
  return { update };
}

// Effects: boost smoke, the ball's trail, demolitions and goals, all made of
// glowing points.

const POINT_VERTEX = `
attribute float size; attribute vec4 tint; varying vec4 vTint; uniform float scale;
void main() {
  vTint = tint;
  vec4 at = modelViewMatrix * vec4(position, 1.);
  gl_PointSize = size * scale / -at.z;
  gl_Position = projectionMatrix * at;
}`;

const POINT_FRAGMENT = `
varying vec4 vTint;
void main() {
  float d = length(gl_PointCoord - .5) * 2.;
  float a = smoothstep(1., 0., d);
  a *= a;
  gl_FragColor = vec4(vTint.rgb * vTint.a * a, 1.);
}`;

const MAX_POINTS = 6000;
const SMOKE_STEP = 12;
const SMOKE_STEPS = 34;
const TRAIL_STEP = 6;
const TRAIL_STEPS = 60;

function createEffects(world) {
  const positions = new Float32Array(MAX_POINTS * 3);
  const tints = new Float32Array(MAX_POINTS * 4);
  const sizes = new Float32Array(MAX_POINTS);
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3).setUsage(THREE.DynamicDrawUsage));
  geometry.setAttribute('tint', new THREE.BufferAttribute(tints, 4).setUsage(THREE.DynamicDrawUsage));
  geometry.setAttribute('size', new THREE.BufferAttribute(sizes, 1).setUsage(THREE.DynamicDrawUsage));
  const material = new THREE.ShaderMaterial({
    vertexShader: POINT_VERTEX, fragmentShader: POINT_FRAGMENT, uniforms: { scale: { value: 1 } },
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
  });
  const points = new THREE.Points(geometry, material);
  points.frustumCulled = false;
  world.add(points);

  let count = 0;
  const add = (p, color, alpha, size) => {
    if (count >= MAX_POINTS) return;
    positions.set(p, count * 3);
    tints.set([color.r, color.g, color.b, alpha], count * 4);
    sizes[count] = size;
    count++;
  };
  const white = new THREE.Color(4, 3.6, 3);
  const mixed = new THREE.Color();

  function update(state, time, boosting, camera, height, scoredAt) {
    count = 0;
    material.uniforms.scale.value = height / (2 * Math.tan((camera.fov * Math.PI) / 360));

    // Smoke from boosting cars, where they were when it came out.
    for (const car of state.cars) {
      const { track } = car;
      const team = GLOW[teamName(car.team)];
      const base = Math.floor(time / SMOKE_STEP) * SMOKE_STEP;
      for (let k = 0; k < SMOKE_STEPS; k++) {
        const t = base - k * SMOKE_STEP;
        if (t < track.t[0] || !boosting(car.player, t)) continue;
        const age = (time - t) / (SMOKE_STEPS * SMOKE_STEP);
        const pose = poseAt(track, t);
        const { forward } = axes(pose.rotation);
        const r = seeded(Math.round(t / SMOKE_STEP) * 31 + (car.player || 0) * 7)();
        const p = pose.position.map((v, i) => v - forward[i] * (72 + age * 30) + (r - 0.5) * 30 * age);
        mixed.copy(white).lerp(team, Math.min(1, age * 4)).multiplyScalar(1.4);
        add(p, mixed, (1 - age) ** 2 * 0.18, 20 + age * 55);
      }
    }

    // The ball's trail when it is fast.
    for (const ball of state.balls) {
      const { track } = ball;
      for (let k = 1; k < TRAIL_STEPS; k++) {
        const t = time - k * TRAIL_STEP;
        if (t < track.t[0]) break;
        const now = poseAt(track, t).position;
        const before = poseAt(track, t - TRAIL_STEP).position;
        const speed = Math.hypot(now[0] - before[0], now[1] - before[1], now[2] - before[2]) * (1000 / TRAIL_STEP);
        const strength = Math.max(0, Math.min(1, (speed - 1400) / 2200));
        if (strength <= 0) continue;
        const age = k / TRAIL_STEPS;
        mixed.setRGB(1.6, 1.9, 2.4);
        add(now, mixed, strength * (1 - age) * 0.22, 110 * (1 - age * 0.75));
      }
    }

    // Demolitions and goals burst.
    const burst = (at, elapsed, lasts, reach, color, many, seed) => {
      if (elapsed < 0 || elapsed > lasts) return;
      const s = elapsed / lasts;
      const random = seeded(seed);
      for (let i = 0; i < many; i++) {
        const z = random() * 2 - 1;
        const a = random() * Math.PI * 2;
        const speed = 0.4 + random() * 0.6;
        const flat = Math.sqrt(1 - z * z);
        const out = reach * speed * (1 - (1 - s) ** 3);
        add([at[0] + Math.cos(a) * flat * out, at[1] + Math.sin(a) * flat * out, Math.max(10, at[2] + Math.abs(z) * out * 0.8 - s * s * 300)],
          i % 5 ? color : white, (1 - s) ** 2 * 0.7, 14 + 30 * (1 - s) * (0.5 + random()));
      }
    };
    for (const demo of state.demos) {
      if (demo.position) burst(demo.position, time - demo.t, 1100, 520, new THREE.Color(3, 1.4, 0.4), 260, Math.round(demo.t));
    }
    if (state.goal) {
      const at = scoredAt(state.goal);
      if (at) burst(at, time - state.goal.t, 2400, 1800, GLOW[teamName(state.goal.team)].clone().multiplyScalar(2.2), 900, Math.round(state.goal.t));
    }

    geometry.setDrawRange(0, count);
    geometry.attributes.position.needsUpdate = true;
    geometry.attributes.tint.needsUpdate = true;
    geometry.attributes.size.needsUpdate = true;
  }

  return { update };
}

function seeded(seed) {
  let s = (seed >>> 0) || 1;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return (s >>> 0) / 4294967296;
  };
}

if (typeof window !== 'undefined' && !/[?&]classic\b/.test(window.location.search)) {
  globalThis.createScene = createScene3d;
}
