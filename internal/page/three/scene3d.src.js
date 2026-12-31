// The 3D scene, drawn with Three.js. It replaces createScene from scene.js and
// keeps its interface. It draws the arena from arena.js and the effects from
// effects.js, and uses the page's other scripts: poseAt and lastAt from
// playback.js, fieldOf from field.js, axes, teamName and BALL_RADIUS from
// renderer.js, and viewMatrix and carMesh from scene.js.
//
// Everything is in Unreal units, which are left-handed. The world is mirrored
// along Y so that Three.js, which is right-handed, shows it the same way.
/* global behindStands, poseAt, lastAt, fieldOf, STANDARD_FIELD, axes, teamName, BALL_RADIUS, viewMatrix, carMesh,
   BOOST_PADS, CEILING, GOAL_HEIGHT, POST_RADIUS, RAMP, arenaEdges, arenaSweep, crowdSpots, fieldCorners, floodlightSpots,
   goalFrame, goalNets, hoopRim, padChanges, rampProfile, seededRandom, standSteps, wallProfile,
   TEAM_GLOW, demoSparks, goalSparks, smokePoints, trailPoints */

import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

const WHEEL_HEIGHT = 17;
const PAINT = { blue: 0x0f4fe0, orange: 0xf05200, none: 0x8b979e };
const GLOW = Object.fromEntries(Object.entries(TEAM_GLOW).map(([team, color]) => [team, new THREE.Color(...color)]));

// createScene3d returns null if the browser has no WebGL 2, like createScene.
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

  // Light brighter than white needs more than 8 bits, if the graphics card can
  // draw into that. Three.js makes the reflections only that way.
  const precise = renderer.extensions.has('EXT_color_buffer_float') || renderer.extensions.has('EXT_color_buffer_half_float');
  if (precise) {
    const pmrem = new THREE.PMREMGenerator(renderer);
    scene.environment = pmrem.fromScene(environmentScene(), 0.03).texture;
    scene.environmentIntensity = 0.55;
    pmrem.dispose();
  } else {
    // Without reflections, light from all around keeps shiny things from going dark.
    world.add(new THREE.HemisphereLight(0xb4c6ff, 0x24321f, 0.8));
  }

  const sky = skyDome();
  scene.add(sky);
  const sun = addLights(world);
  const arenaGroup = arena(field);
  world.add(arenaGroup);
  const crowdState = arenaGroup.userData.cheering;
  const pads = known && known.goal ? boostPads(padChanges(timeline)) : null;
  if (pads) world.add(pads.group);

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
  let ready = false;
  const gl = renderer.getContext();
  const maxSize = Math.min(gl.getParameter(gl.MAX_RENDERBUFFER_SIZE), ...gl.getParameter(gl.MAX_VIEWPORT_DIMS));

  // resize returns whether the graphics card has the memory for a size and
  // quality.
  function resize(width, height, next) {
    const changed = quality !== next;
    if (!changed && size[0] === width && size[1] === height) return ready;
    while (gl.getError() !== gl.NO_ERROR); // Only errors from here on count.
    size = [width, height];
    renderer.setSize(width, height, false);
    if (changed) {
      quality = next;
      const shadows = quality.shadow > 0;
      // Materials made for the other setting would still read a shadow map.
      const recompile = renderer.shadowMap.enabled !== shadows;
      renderer.shadowMap.enabled = shadows;
      world.traverse((object) => {
        if (recompile && object.material) [object.material].flat().forEach((material) => { material.needsUpdate = true; });
        if (object.isDirectionalLight && object.castShadow) {
          object.shadow.mapSize.set(quality.shadow || 1, quality.shadow || 1);
          if (object.shadow.map) {
            object.shadow.map.dispose();
            object.shadow.map = null;
          }
        }
        if (object.userData.crowd) object.visible = quality.crowd > 0;
      });
      if (composer) {
        for (const pass of composer.passes) pass.dispose();
        composer.dispose();
      }
      const target = new THREE.WebGLRenderTarget(width, height, { type: precise ? THREE.HalfFloatType : THREE.UnsignedByteType, samples: quality.samples });
      composer = new EffectComposer(renderer, target);
      composer.addPass(new RenderPass(scene, eyeCamera));
      bloom = new UnrealBloomPass(new THREE.Vector2(width, height), 0.5, 0.4, 0.95);
      // Bloom costs the most on slow graphics cards, so only the higher
      // qualities have it. It draws into half floats, so it also needs those.
      bloom.enabled = quality.scale >= 1 && precise;
      composer.addPass(bloom);
      composer.addPass(new OutputPass());
    }
    composer.setPixelRatio(1);
    composer.setSize(width, height);
    ready = allocated() && gl.drawingBufferWidth === width && gl.drawingBufferHeight === height;
    return ready;
  }

  // allocated makes the graphics card hold every picture that a frame draws
  // into, and returns whether it could.
  function allocated() {
    const targets = [composer.renderTarget1, composer.renderTarget2];
    if (bloom.enabled) targets.push(bloom.renderTargetBright, ...bloom.renderTargetsHorizontal, ...bloom.renderTargetsVertical);
    let complete = true;
    for (const target of targets) {
      renderer.setRenderTarget(target);
      complete &&= gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
    }
    renderer.setRenderTarget(null);
    // Shadow maps are only made when a frame is drawn.
    if (complete) composer.render();
    return complete && gl.getError() === gl.NO_ERROR;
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
    crowdState.outside.value = behindStands(field, camera.eye) ? 1 : 0;
    crowdState.cheer.value = state.goal ? Math.max(0, 1 - (time - state.goal.t) / 6000) : 0;
    if (pads) pads.update(time);
    cars.update(state.cars, camera, time, boosting);
    balls.update(state.balls);
    effects.update(state, time, boosting, scoredAt);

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

// meshOf turns a mesh from arena.js into a geometry.
function meshOf({ positions, normals, index }) {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geometry.setIndex(index);
  return geometry;
}

// teamTint is white in the middle of the field and a team's color at its end.
function teamTint(y, length) {
  const s = Math.max(-1, Math.min(1, y / length));
  const team = s < 0 ? GLOW.blue : GLOW.orange;
  const w = Math.min(1, Math.abs(s) * 1.6);
  return [team.r * w + 0.75 * (1 - w), team.g * w + 0.8 * (1 - w), team.b * w + 0.9 * (1 - w)];
}

function tinted(geometry, length, brightness) {
  const position = geometry.attributes.position;
  const colors = [];
  for (let i = 0; i < position.count; i++) colors.push(...teamTint(position.getY(i), length).map((v) => v * brightness));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  return geometry;
}

function arena(field) {
  const group = new THREE.Group();
  const edges = arenaEdges(field);

  // The floor.
  const shape = new THREE.Shape(fieldCorners(field).map(([x, y]) => new THREE.Vector2(x, y)));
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
  const ramp = rampProfile();
  const rampMesh = new THREE.Mesh(meshOf(arenaSweep(edges, (edge) => (edge.goal ? null : ramp))),
    new THREE.MeshStandardMaterial({ color: 0x1c2a36, roughness: 0.55, metalness: 0.35 }));
  rampMesh.receiveShadow = true;
  group.add(rampMesh);

  // Glass walls, and lines that glow in the team colors.
  group.add(new THREE.Mesh(meshOf(arenaSweep(edges, wallProfile)), new THREE.MeshPhysicalMaterial({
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
  if (field.rim) {
    for (const [side, team] of [[-1, 'blue'], [1, 'orange']]) {
      const { center, radius, thickness } = hoopRim(field, side);
      const rim = new THREE.Mesh(new THREE.TorusGeometry(radius, thickness, 12, 96),
        new THREE.MeshStandardMaterial({ color: 0xe8eef5, metalness: 0.6, roughness: 0.25, emissive: GLOW[team], emissiveIntensity: 1.6 }));
      rim.position.set(...center);
      rim.castShadow = true;
      group.add(rim);
    }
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
  const random = seededRandom(7);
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
  fieldCorners({ x: field.x - 60, y: field.y - 60, corner: field.corner - 25 })
    .forEach(([x, y], i) => c[i ? 'lineTo' : 'moveTo'](px(x), py(y)));
  c.closePath();
  c.stroke();
  return canvas;
}

function wallLines(edges, field) {
  const positions = [];
  const line = (a, b) => positions.push(...a, ...b);
  for (const edge of edges) {
    const [bottom] = wallProfile(edge);
    for (const z of edge.goal ? [bottom[1], CEILING] : [RAMP, 1100, CEILING]) {
      line([...edge.from.at, z], [...edge.to.at, z]);
    }
    const length = Math.hypot(edge.to.at[0] - edge.from.at[0], edge.to.at[1] - edge.from.at[1]);
    const panels = Math.max(1, Math.round(length / 640));
    for (let k = 0; k <= panels; k++) {
      const x = edge.from.at[0] + ((edge.to.at[0] - edge.from.at[0]) * k) / panels;
      const y = edge.from.at[1] + ((edge.to.at[1] - edge.from.at[1]) * k) / panels;
      line([x, y, bottom[1]], [x, y, CEILING]);
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  tinted(geometry, field.y, 1);
  const group = new THREE.Group();
  group.add(new THREE.LineSegments(geometry, new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.3 })));

  // A strip along the top of the ramps. It glows only a little, so that it shows
  // where the arena ends without drawing the eye from the play.
  const strip = tinted(meshOf(arenaSweep(edges, (edge) => (edge.goal ? null : [[3, RAMP - 22], [0, RAMP + 22]]))), field.y, 1.1);
  group.add(new THREE.Mesh(strip, new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide, toneMapped: false })));
  return group;
}

// Spectators seen from behind the stands would hide the field from the free
// camera, like the stands do not, so they are left out then.
// Both are seenFromBehind from arena.js, where outside is behindStands.
const HIDDEN_FROM_BEHIND = `#include <project_vertex>
  vec4 spot = modelMatrix * instanceMatrix * vec4(0., 0., 0., 1.);
  if (outside > 0. && dot(cameraPosition.xy - spot.xy, spot.xy) > 0.) gl_Position = vec4(0., 0., 2., 1.);`;

function stands(field, edges) {
  const group = new THREE.Group();
  const plain = edges.map((edge) => ({ ...edge, goal: false }));
  // Seen from behind, the stands are left out, so that the free camera sees past them.
  const outside = { value: 0 };
  const standsMaterial = new THREE.MeshStandardMaterial({ color: 0x18212c, roughness: 0.85, metalness: 0.1 });
  standsMaterial.onBeforeCompile = (shader) => {
    shader.uniforms.outside = outside;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 standPoint;')
      .replace('#include <project_vertex>', '#include <project_vertex>\n  standPoint = (modelMatrix * vec4(transformed, 1.)).xyz;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform float outside;\nvarying vec3 standPoint;')
      .replace('#include <clipping_planes_fragment>', `#include <clipping_planes_fragment>
  if (outside > 0. && dot(cameraPosition.xy - standPoint.xy, standPoint.xy) > 0.) discard;`);
  };
  const standsMesh = new THREE.Mesh(meshOf(arenaSweep(plain, () => standSteps(field).profile)), standsMaterial);
  standsMesh.receiveShadow = true;
  group.add(standsMesh);

  // The crowd, which jumps after goals.
  const spots = crowdSpots(field);
  const cheer = { value: 0 };
  const time = { value: 0 };
  const crowdMaterial = new THREE.MeshStandardMaterial({ roughness: 0.8 });
  crowdMaterial.onBeforeCompile = (shader) => {
    shader.uniforms.cheer = cheer;
    shader.uniforms.time = time;
    shader.uniforms.outside = outside;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nuniform float cheer, time, outside;')
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        float phase = fract(sin(float(gl_InstanceID) * 12.9898) * 43758.5453);
        transformed.z += cheer * abs(sin(time * (7. + 3. * phase) + phase * 6.283)) * 28.;`)
      .replace('#include <project_vertex>', HIDDEN_FROM_BEHIND);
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
    color.set(r < 0.5 ? (y < 0 ? PAINT.blue : PAINT.orange) : palette[Math.floor(r * 97) % palette.length]);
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
  group.userData.outside = outside;

  // Floodlights on the edge of the roof.
  const lights = floodlightSpots(field);
  const lamps = new THREE.InstancedMesh(new THREE.BoxGeometry(150, 150, 50),
    new THREE.MeshBasicMaterial({ color: new THREE.Color(3, 2.9, 2.6), toneMapped: false }), lights.length);
  lights.forEach(([x, y, z], i) => lamps.setMatrixAt(i, matrix.makeTranslation(x, y, z)));
  group.add(lamps);
  return group;
}

function goal(field, side, team) {
  const group = new THREE.Group();
  const glow = GLOW[team];
  const frame = new THREE.MeshStandardMaterial({ color: 0xe8eef5, metalness: 0.6, roughness: 0.25, emissive: glow, emissiveIntensity: 1.6 });
  const up = new THREE.Vector3(0, 1, 0);
  for (const [from, to] of goalFrame(field, side)) {
    const a = new THREE.Vector3(...from);
    const b = new THREE.Vector3(...to);
    const bar = new THREE.Mesh(new THREE.CylinderGeometry(POST_RADIUS, POST_RADIUS, a.distanceTo(b) + 2 * POST_RADIUS, 16), frame);
    bar.position.copy(a).add(b).multiplyScalar(0.5);
    bar.quaternion.setFromUnitVectors(up, b.clone().sub(a).normalize());
    bar.castShadow = true;
    group.add(bar);
  }

  const netTexture = new THREE.CanvasTexture(netCanvas());
  netTexture.wrapS = netTexture.wrapT = THREE.RepeatWrapping;
  const net = new THREE.MeshStandardMaterial({
    map: netTexture, transparent: true, alphaTest: 0.05, side: THREE.DoubleSide,
    emissive: glow, emissiveIntensity: 0.35, roughness: 0.6,
  });
  const inside = new THREE.MeshStandardMaterial({ color: 0x10161d, emissive: glow, emissiveIntensity: 0.18, roughness: 0.7 });
  const flat = new THREE.Vector3(0, 0, 1);
  const basis = new THREE.Matrix4();
  for (const { center, size: [w, h], facing, floor } of goalNets(field, side)) {
    const geometry = new THREE.PlaneGeometry(w, h);
    const uv = geometry.attributes.uv;
    for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * (w / 90), uv.getY(i) * (h / 90));
    const panel = new THREE.Mesh(geometry, floor ? inside : net);
    panel.position.set(...center);
    // A plane faces up. Standing ones keep their height upright.
    const normal = new THREE.Vector3(...facing);
    if (Math.abs(normal.z) > 0.5) {
      panel.quaternion.setFromUnitVectors(flat, normal);
    } else {
      panel.quaternion.setFromRotationMatrix(basis.makeBasis(flat.clone().cross(normal), flat, normal));
    }
    panel.receiveShadow = Boolean(floor);
    group.add(panel);
  }
  const line = new THREE.Mesh(new THREE.PlaneGeometry(2 * field.goal.x, 26), new THREE.MeshBasicMaterial({ color: glow.clone().multiplyScalar(3), toneMapped: false }));
  line.position.set(0, side * (field.y + 13), 2);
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

// boostPads draws the pads of the standard field. Taken pads lose their glow
// until they come back.
function boostPads(changes) {
  const group = new THREE.Group();
  const glows = [];
  const ring = new THREE.MeshStandardMaterial({ color: 0x30353c, metalness: 0.7, roughness: 0.35 });
  const light = new THREE.MeshBasicMaterial({ color: new THREE.Color(1.3, 0.75, 0.15), toneMapped: false });
  const orb = new THREE.MeshBasicMaterial({ color: new THREE.Color(1.8, 0.9, 0.12), toneMapped: false, transparent: true, opacity: 0.85 });
  const disc = (radius, bottom, height) => new THREE.CylinderGeometry(radius, bottom, height, 32).rotateX(Math.PI / 2);
  for (const [x, y, big] of BOOST_PADS) {
    const base = new THREE.Mesh(big ? disc(160, 180, 14) : disc(70, 80, 8), ring);
    base.position.set(x, y, big ? 7 : 4);
    const glow = big ? new THREE.Mesh(new THREE.SphereGeometry(55, 24, 16), orb) : new THREE.Mesh(disc(36, 36, 10), light);
    glow.position.set(x, y, big ? 110 : 5);
    group.add(base, glow);
    glows.push(glow);
  }
  function update(time) {
    glows.forEach((glow, index) => {
      const change = lastAt(changes[index], time);
      glow.visible = !(change && change.taken);
    });
  }
  return { group, update };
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

// carParts takes the car from carMesh in scene.js, and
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
    const triangle = [0, 1, 2].map((k) => corners.slice(i + k * 10, i + k * 10 + 6));
    // Only the front of each triangle is drawn, so it must face its normal.
    const [p, q, o] = triangle;
    const u = [q[0] - p[0], q[1] - p[1], q[2] - p[2]];
    const v = [o[0] - p[0], o[1] - p[1], o[2] - p[2]];
    const face = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    if (face[0] * p[3] + face[1] * p[4] + face[2] * p[5] < 0) triangle.reverse();
    buckets[bucket].push(...triangle);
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

// Where the wheels of that car are, with their sizes.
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
      // The mirror of the left wheels is applied before their turn, so all turn
      // the same way.
      for (const wheel of entry.wheels) wheel.rotation.y = angle / wheel.userData.radius;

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

// Glows are squares that face the camera, as wide as their size in Unreal units.
// Points would be simpler, but graphics cards limit how big those are drawn.
const POINT_VERTEX = `
attribute vec3 center; attribute float size; attribute vec4 tint;
varying vec4 vTint; varying vec2 vCorner;
void main() {
  vTint = tint;
  vCorner = position.xy;
  vec4 at = modelViewMatrix * vec4(center, 1.);
  at.xy += position.xy * size * .5;
  gl_Position = projectionMatrix * at;
}`;

const POINT_FRAGMENT = `
varying vec4 vTint; varying vec2 vCorner;
void main() {
  float d = length(vCorner);
  float a = smoothstep(1., 0., d);
  a *= a;
  gl_FragColor = vec4(vTint.rgb * vTint.a * a, 1.);
}`;

const MAX_POINTS = 6000;

function createEffects(world) {
  const positions = new Float32Array(MAX_POINTS * 3);
  const tints = new Float32Array(MAX_POINTS * 4);
  const sizes = new Float32Array(MAX_POINTS);
  const square = new THREE.PlaneGeometry(2, 2);
  const geometry = new THREE.InstancedBufferGeometry();
  geometry.index = square.index;
  geometry.setAttribute('position', square.attributes.position);
  const instanced = (array, size) => new THREE.InstancedBufferAttribute(array, size).setUsage(THREE.DynamicDrawUsage);
  geometry.setAttribute('center', instanced(positions, 3));
  geometry.setAttribute('tint', instanced(tints, 4));
  geometry.setAttribute('size', instanced(sizes, 1));
  geometry.instanceCount = 0;
  const material = new THREE.ShaderMaterial({
    vertexShader: POINT_VERTEX, fragmentShader: POINT_FRAGMENT,
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
  });
  const glows = new THREE.Mesh(geometry, material);
  glows.frustumCulled = false;
  world.add(glows);

  function update(state, time, boosting, scoredAt) {
    const all = [
      ...state.cars.flatMap((car) => smokePoints(car, time, boosting)),
      ...state.balls.flatMap((ball) => trailPoints(ball, time)),
      ...state.demos.flatMap((demo) => demoSparks(demo, time)),
    ];
    const at = state.goal && scoredAt(state.goal);
    if (at) all.push(...goalSparks(state.goal, at, time));
    const count = Math.min(MAX_POINTS, all.length);
    for (let i = 0; i < count; i++) {
      const { position, color, alpha, size } = all[i];
      positions.set(position, i * 3);
      tints.set([...color, alpha], i * 4);
      sizes[i] = size;
    }
    geometry.instanceCount = count;
    geometry.attributes.center.needsUpdate = true;
    geometry.attributes.tint.needsUpdate = true;
    geometry.attributes.size.needsUpdate = true;
  }

  return { update };
}

if (typeof window !== 'undefined') globalThis.createScene = createScene3d;
