'use strict';

// The scene draws the match in 3D with WebGL. A picture depends only on the
// state, the camera, the size and the quality. X is across the field, Y along it
// and Z up, in Unreal units, which are left-handed.

// The scale is how many pixels are drawn for each pixel of the screen, shadow is
// the size of the shadow map, and samples smooth the edges.
const QUALITIES = {
  low: { scale: 0.5, shadow: 0, samples: 0, crowd: 0 },
  medium: { scale: 0.75, shadow: 1024, samples: 2, crowd: 1 },
  high: { scale: 1, shadow: 2048, samples: 4, crowd: 1 },
  ultra: { scale: 1.5, shadow: 4096, samples: 4, crowd: 1 },
};

const NIGHT = [0.055, 0.09, 0.13];
const HAZE = [0.13, 0.21, 0.29];
const TEAMS = { blue: [0.13, 0.42, 1], orange: [1, 0.42, 0.06], none: [0.55, 0.6, 0.63] };
const GOAL_HEIGHT = 643;
const RAMP = 256; // The radius of the curve between floor and wall.
const SUN = unit([-0.28, 0.22, 1]);
const WHEEL_HEIGHT = 17; // From the ground to the middle of a parked car.
const KIND = { solid: 0, ground: 1, ball: 2, stands: 3, wall: 4, glow: 5, sky: 6 };

const VERTEX = `#version 300 es
layout(location=0) in vec3 position; layout(location=1) in vec3 normal; layout(location=2) in vec4 paint;
uniform mat4 view, model, sun; uniform int kind;
out vec3 at, facing, local; out vec4 color; out vec4 lit;
void main() {
  vec4 world = model * vec4(position, 1.);
  at = world.xyz; local = position; color = paint; lit = sun * world;
  facing = kind == 5 ? normal : mat3(model) * normal;
  gl_Position = view * world;
}`;

const FRAGMENT = `#version 300 es
precision highp float; precision highp int; precision highp sampler2DShadow;
in vec3 at, facing, local; in vec4 color; in vec4 lit; out vec4 result;
uniform int kind; uniform vec3 eye, toSun, tint, blue, orange, night, haze;
uniform vec4 field; // Half width, half length, corner, circle.
uniform vec2 goal;  // Half width and depth of the goals, or 0 in Hoops.
uniform vec2 rim;   // Distance and radius of the Hoops rims, or 0.
uniform vec3 marker; // Where the ball is above the ground, and how high.
uniform sampler2DShadow shadows; uniform float shadowSize, cheer, crowd, time;

float hash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
float line(float d, float width) { float w = fwidth(d) + .001; return 1. - smoothstep(width - w, width + w, abs(d)); }
float sunlight() {
  if (shadowSize == 0.) return 1.;
  vec3 p = lit.xyz * .5 + .5;
  if (p.x < 0. || p.x > 1. || p.y < 0. || p.y > 1.) return 1.;
  float sum = 0.;
  for (int x = -1; x <= 1; x++) for (int y = -1; y <= 1; y++)
    sum += texture(shadows, vec3(p.xy + vec2(x, y) / shadowSize, p.z - .0012));
  return sum / 9.;
}
float outline(vec2 p) {
  p = abs(p);
  return max(max(p.x - field.x, p.y - field.y), (p.x + p.y - field.x - field.y + field.z) * .7071);
}
vec3 side(float y) { return mix(blue, orange, smoothstep(-60., 60., y)); }
vec3 fog(vec3 c) { return mix(c, haze * .6, smoothstep(9000., 26000., distance(at, eye)) * .8); }

void main() {
  vec3 n = normalize(facing), look = normalize(eye - at);
  // From behind, stands would hide the field from a low camera.
  if (kind == 3 && dot(n, look) < 0.) discard;
  if (kind == 6) { result = vec4(mix(haze * .6, night, smoothstep(-.05, .45, normalize(local).z)), 1.); return; }
  if (kind == 5) { float a = color.a * (1. - smoothstep(.1, 1., length(facing))); result = vec4(color.rgb * a, 0.); return; }
  if (kind == 4) {
    // The walls between the camera and the match nearly vanish.
    float inside = smoothstep(-.02, .08, dot(n, look));
    float grid = max(line(mod(color.x + 512., 1024.) - 512., 7.), line(color.y - color.z, 16.));
    float ramp = 1. - smoothstep(0., ${RAMP}., color.y);
    vec3 team = mix(vec3(.6, .75, .85), side(at.y), .25 + .75 * max(ramp, smoothstep(0., 1500., abs(at.y))));
    float glass = mix(.03, .1, pow(1. - abs(dot(n, look)), 2.)) + ramp * .3 + grid * .3;
    result = vec4(mix(team, vec3(1.), grid * .25), 1.) * glass * mix(.12, 1., inside) * (1. - .35 * color.y / color.z);
    return;
  }
  float sun = max(0., dot(n, toSun)), shade = sunlight();
  vec3 c;
  if (kind == 1) {
    float d = outline(at.xy);
    bool net = abs(at.x) < goal.x && abs(at.y) > field.y - 1. && abs(at.y) < field.y + goal.y;
    float band = at.y / (field.y / 8.);
    float edge = clamp(.5 - (abs(fract(band * .5) - .5) - .25) / max(fwidth(band) * .5, .0001), 0., 1.);
    vec3 turf = mix(vec3(.17, .37, .24), vec3(.205, .43, .275), edge);
    float grain = clamp(1. - fwidth(at.x + at.y) / 6., 0., 1.);
    turf *= .96 + .08 * mix(.5, hash(floor(at.xy / 4.)), grain);
    turf = mix(turf * 1.12, side(at.y), .17 * smoothstep(field.y * .1, field.y, abs(at.y)));
    float white = max(line(at.y, 14.), line(length(at.xy) - field.w, 14.));
    if (goal.x > 0.) white = max(white, line(abs(at.y) - field.y, 16.) * step(abs(at.x), goal.x));
    float r = rim.y > 0. ? length(vec2(at.x, abs(at.y) - rim.x)) - rim.y : 1e5;
    c = mix(turf, vec3(.92), white * .85 * step(d, 20.));
    c = mix(c, side(at.y), (r < 0. ? .16 : 0.) * step(d, 0.));
    if (net) c = mix(turf * .55, side(at.y), .28);
    else if (d > 0.) c = mix(vec3(.075, .125, .115), vec3(.05, .08, .1), smoothstep(200., 1500., d));
    float ring = length(at.xy - marker.xy) - 130.;
    c = mix(c, vec3(1.), line(ring, 9.) * smoothstep(150., 500., marker.z) * .8);
    shade = mix(.42, 1., shade); sun = 1.;
    c *= shade * (.93 + .12 * exp(-dot(at.xy, at.xy) / 3e7));
  } else if (kind == 3) {
    float row = floor(color.y / 105.), seat = floor(color.x / 78.);
    float person = hash(vec2(seat, row));
    vec2 cell = vec2(fract(color.x / 78.) - .5, fract(color.y / 105.) - .45);
    float body = 1. - smoothstep(.26, .4, length(cell * vec2(1.15, 1.)));
    vec3 shirt = person < .42 ? side(at.y) * .75 : person < .6 ? vec3(.75) : vec3(.2, .24, .3) + .25 * hash(vec2(row, seat));
    float near = 1. - smoothstep(.25, .9, fwidth(color.x / 78.));
    c = vec3(.07, .1, .135) * (.8 + .4 * fract(color.y / 105.));
    float flash = step(.9985, hash(vec2(seat, row) + floor(time * 7.))) * cheer;
    if (person > .14) c = mix(c, shirt * .42 * (1. + cheer * .6), crowd * mix(.45, body, near)) + flash;
    if (color.y < 0.) c = side(at.y) * .32;
    c *= .75 + .35 * n.z;
  } else {
    vec3 base = mix(color.rgb, tint, color.a);
    if (kind == 2) {
      // The twelve patches of a football are around the corners of an icosahedron.
      vec3 p = abs(normalize(local)); float g = 1.618;
      float corner = max(max(dot(p, normalize(vec3(0., 1., g))), dot(p, normalize(vec3(1., g, 0.)))), dot(p, normalize(vec3(g, 0., 1.))));
      base = mix(vec3(.93), vec3(.13, .17, .22), smoothstep(.925, .935, corner));
      base = mix(base, vec3(.55), line(corner - .855, .006) * .7);
    }
    shade = mix(.35, 1., shade);
    float shine = pow(max(0., dot(n, normalize(toSun + look))), 40.) * shade;
    float edge = pow(1. - max(0., dot(n, look)), 3.);
    c = base * (.38 + .22 * n.z + .68 * sun * shade) + .35 * shine + edge * .22 * mix(vec3(.6, .75, 1.), base, .5);
  }
  result = vec4(fog(c), 1.);
}`;

const SHADOW_VERTEX = `#version 300 es
layout(location=0) in vec3 position; uniform mat4 sun, model; void main() { gl_Position = sun * model * vec4(position, 1.); }`;
const SHADOW_FRAGMENT = `#version 300 es
precision mediump float; void main() {}`;

// createScene returns null if the browser has no WebGL 2, and throws an error if
// that cannot compile the shaders or has no memory for the arena.
function createScene(canvas, timeline) {
  // Smoothed edges can only be copied to a canvas with the same format, which has
  // transparency. Every pixel is opaque.
  const gl = canvas.getContext('webgl2', { antialias: false, powerPreference: 'high-performance' });
  if (!gl) return null;
  const field = fieldOf(timeline.map) || STANDARD_FIELD;
  const drawing = program(gl, VERTEX, FRAGMENT);
  const casting = program(gl, SHADOW_VERTEX, SHADOW_FRAGMENT);
  const meshes = {
    ground: upload(gl, groundMesh()),
    walls: upload(gl, wallMesh(field)),
    goals: upload(gl, goalMesh(field)),
    stands: upload(gl, standMesh(field)),
    car: upload(gl, carMesh()),
    sphere: upload(gl, sphereMesh()),
  };
  const glow = upload(gl, []);
  const noShadow = shadowMap(gl, 1); // The shader needs one even if it is not used.
  const problem = gl.getError();
  if (problem !== gl.NO_ERROR) throw new Error(`the arena cannot be loaded (WebGL error ${problem})`);
  const boosts = (timeline.players || []).map((_, player) => (timeline.boost || []).filter((change) => change.player === player));
  const limit = gl.getParameter(gl.MAX_SAMPLES);
  const maxSize = Math.min(gl.getParameter(gl.MAX_RENDERBUFFER_SIZE), ...gl.getParameter(gl.MAX_VIEWPORT_DIMS));
  let quality = null;
  let shadow = null;
  let target = null;
  let hasShadow = false; // Whether there was memory for the shadows, if the quality has any.
  let complete = false;

  // resize sets the size of the picture in pixels, and its quality. It returns
  // whether the graphics card has the memory for that.
  function resize(width, height, next) {
    while (gl.getError() !== gl.NO_ERROR); // Only errors from here on count.
    if (quality !== next) {
      quality = next;
      if (shadow) {
        gl.deleteTexture(shadow.texture);
        gl.deleteFramebuffer(shadow.frame);
      }
      shadow = quality.shadow ? shadowMap(gl, quality.shadow) : null;
      hasShadow = !shadow || gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
    } else if (canvas.width === width && canvas.height === height) {
      return complete;
    }
    canvas.width = width;
    canvas.height = height;
    if (target) {
      gl.deleteRenderbuffer(target.color);
      gl.deleteRenderbuffer(target.depth);
      gl.deleteFramebuffer(target.frame);
    }
    const samples = Math.min(limit, quality.samples);
    const buffer = (format, attachment) => {
      const created = gl.createRenderbuffer();
      gl.bindRenderbuffer(gl.RENDERBUFFER, created);
      gl.renderbufferStorageMultisample(gl.RENDERBUFFER, samples, format, width, height);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, attachment, gl.RENDERBUFFER, created);
      return created;
    };
    const frame = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, frame);
    target = { frame, color: buffer(gl.RGBA8, gl.COLOR_ATTACHMENT0), depth: buffer(gl.DEPTH_COMPONENT24, gl.DEPTH_ATTACHMENT) };
    complete = hasShadow && gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE && gl.getError() === gl.NO_ERROR &&
      gl.drawingBufferWidth === width && gl.drawingBufferHeight === height;
    return complete;
  }

  function draw(mesh, uniforms, { kind, model = IDENTITY, tint = TEAMS.none }) {
    gl.uniform1i(uniforms.kind, kind);
    gl.uniformMatrix4fv(uniforms.model, false, model);
    gl.uniform3fv(uniforms.tint, tint);
    gl.bindVertexArray(mesh.array);
    gl.drawArrays(gl.TRIANGLES, 0, mesh.count);
  }

  function render(state, camera) {
    const { time } = state;
    const eye = camera.eye;
    const view = viewMatrix(camera, canvas.width / canvas.height);
    const cars = state.cars.map((car) => {
      const turned = axes(car.rotation);
      // Larger cars stay on their wheels.
      const lift = (camera.carScale - 1) * WHEEL_HEIGHT;
      const position = car.position.map((value, i) => value + turned.up[i] * lift);
      const change = car.player === null ? null : lastAt(boosts[car.player], time);
      return { ...car, turned, model: modelMatrix(position, turned, camera.carScale), boosting: Boolean(change && change.active) };
    });
    const balls = state.balls.map((ball) => ({ ...ball, model: modelMatrix(ball.position, axes(ball.rotation), BALL_RADIUS) }));

    gl.enable(gl.DEPTH_TEST);
    if (shadow) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, shadow.frame);
      gl.viewport(0, 0, quality.shadow, quality.shadow);
      gl.clear(gl.DEPTH_BUFFER_BIT);
      gl.useProgram(casting.program);
      gl.uniformMatrix4fv(casting.uniforms.sun, false, SUN_MATRIX);
      const cast = (mesh, model) => {
        gl.uniformMatrix4fv(casting.uniforms.model, false, model);
        gl.bindVertexArray(mesh.array);
        gl.drawArrays(gl.TRIANGLES, 0, mesh.count);
      };
      cars.forEach(({ model }) => cast(meshes.car, model));
      balls.forEach(({ model }) => cast(meshes.sphere, model));
      cast(meshes.goals, IDENTITY);
    }

    gl.bindFramebuffer(gl.FRAMEBUFFER, target.frame);
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.depthMask(true);
    gl.disable(gl.BLEND);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    const { uniforms } = drawing;
    gl.useProgram(drawing.program);
    gl.uniformMatrix4fv(uniforms.view, false, view);
    gl.uniformMatrix4fv(uniforms.sun, false, SUN_MATRIX);
    gl.uniform3fv(uniforms.eye, eye);
    gl.uniform3fv(uniforms.toSun, SUN);
    gl.uniform3fv(uniforms.blue, TEAMS.blue);
    gl.uniform3fv(uniforms.orange, TEAMS.orange);
    gl.uniform3fv(uniforms.night, NIGHT);
    gl.uniform3fv(uniforms.haze, HAZE);
    gl.uniform4f(uniforms.field, field.x, field.y, field.corner, field.circle);
    gl.uniform2f(uniforms.goal, field.goal ? field.goal.x : 0, field.goal ? field.goal.y - field.y : 0);
    gl.uniform2f(uniforms.rim, field.rim ? field.rim.y : 0, field.rim ? field.rim.radius : 0);
    const above = balls.length ? balls[0].position : [0, 0, 0];
    gl.uniform3f(uniforms.marker, above[0], above[1], above[2]);
    gl.uniform1f(uniforms.shadowSize, quality.shadow);
    gl.uniform1f(uniforms.crowd, quality.crowd);
    gl.uniform1f(uniforms.time, time / 1000);
    const cheer = state.goal ? Math.max(0, 1 - (time - state.goal.t) / 5000) : 0;
    gl.uniform1f(uniforms.cheer, cheer);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, (shadow || noShadow).texture);
    gl.uniform1i(uniforms.shadows, 0);

    gl.disable(gl.DEPTH_TEST);
    draw(meshes.sphere, uniforms, { kind: KIND.sky, model: modelMatrix(eye, axes([0, 0, 0, 1]), 1000) });
    gl.enable(gl.DEPTH_TEST);
    draw(meshes.ground, uniforms, { kind: KIND.ground });
    draw(meshes.stands, uniforms, { kind: KIND.stands });
    draw(meshes.goals, uniforms, { kind: KIND.solid });
    for (const car of cars) draw(meshes.car, uniforms, { kind: KIND.solid, model: car.model, tint: TEAMS[teamName(car.team)] });
    for (const ball of balls) draw(meshes.sphere, uniforms, { kind: KIND.ball, model: ball.model });

    // Light and glass let what is behind them through.
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.depthMask(false);
    draw(meshes.walls, uniforms, { kind: KIND.wall });
    const lights = [];
    for (const car of cars) {
      if (car.boosting) addFlame(lights, car, camera, time);
    }
    for (const ball of balls) addTrail(lights, ball, time, eye);
    for (const demo of state.demos) if (demo.position) addBurst(lights, demo.position, time - demo.t, 900, 420, [1, 0.62, 0.25], camera, 34);
    if (state.goal) {
      const at = scoredAt(state.goal);
      if (at) addBurst(lights, at, time - state.goal.t, 1600, 1500, TEAMS[teamName(state.goal.team)], camera, 90);
    }
    if (lights.length) {
      gl.bindBuffer(gl.ARRAY_BUFFER, glow.buffer);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(lights), gl.DYNAMIC_DRAW);
      glow.count = lights.length / 10;
      draw(glow, uniforms, { kind: KIND.glow });
    }
    gl.depthMask(true);

    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, target.frame);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, null);
    gl.blitFramebuffer(0, 0, canvas.width, canvas.height, 0, 0, canvas.width, canvas.height, gl.COLOR_BUFFER_BIT, gl.NEAREST);
    return view;
  }

  // scoredAt returns where the ball went in, which is the end of its track.
  const ballTracks = timeline.tracks.filter((track) => track.kind === 'ball').sort((a, b) => a.t[0] - b.t[0]);
  function scoredAt(goal) {
    const track = lastAt(ballTracks, goal.t, ({ t }) => t[0]);
    return track && poseAt(track, Math.min(goal.t, track.end)).position;
  }

  return { maxSize, render, resize };
}

// Glowing shapes. Each corner has a position, a place within the shape and a color.

function addQuad(out, corners, places, color, alphas) {
  for (const i of [0, 1, 2, 0, 2, 3]) out.push(...corners[i], places[i][0], places[i][1], 0, ...color, alphas[i]);
}

const SQUARE = [[-1, -1], [1, -1], [1, 1], [-1, 1]];

function addSpot(out, at, size, color, alpha, camera) {
  const { right, up } = basis(camera);
  addQuad(out, SQUARE.map(([x, y]) => at.map((v, i) => v + (right[i] * x + up[i] * y) * size)), SQUARE, color, [alpha, alpha, alpha, alpha]);
}

function addFlame(out, car, camera, time) {
  const size = camera.carScale;
  for (let i = 0; i < 9; i++) {
    const flicker = random(Math.floor(time / 30) * 13 + i);
    const back = 62 + i * 15 * (0.85 + 0.3 * flicker);
    const at = car.position.map((v, k) => v + (car.turned.forward[k] * -back + car.turned.up[k] * 4) * size);
    const heat = i / 9;
    addSpot(out, at, size * (24 - i * 1.4), [1, 0.85 - 0.55 * heat, 0.5 - 0.45 * heat], 0.75 * (1 - heat) + 0.08, camera);
  }
}

function addTrail(out, ball, time, eye) {
  const points = [ball.position];
  for (let step = 1; step <= 26 && time - step * 25 >= ball.track.t[0]; step++) {
    const { position } = poseAt(ball.track, time - step * 25);
    if (isJump(position, points[points.length - 1], 25)) break;
    points.push(position);
  }
  // The pieces of the trail share their corners, so that they have no gaps.
  const across = [];
  points.forEach((point, i) => {
    const way = minus(points[Math.max(0, i - 1)], points[Math.min(points.length - 1, i + 1)]);
    const side = cross(way, minus(eye, point));
    const before = across[i - 1] || [0, 0, 0];
    if (Math.hypot(...side) < 1) across.push(before); // It does not move, or straight to the camera.
    else across.push(unit(dot(side, before) < 0 ? side.map((v) => -v) : side));
  });
  for (let i = 1; i < points.length; i++) {
    const [a, b] = [points[i - 1], points[i]];
    if (Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) < 4) continue; // A slow ball has no trail.
    const size = (n) => BALL_RADIUS * 0.75 * (1 - n / 28);
    const alpha = (n) => 0.42 * (1 - n / 27);
    const edge = (p, n, s) => p.map((v, k) => v + across[n][k] * size(n) * s);
    addQuad(out, [edge(a, i - 1, -1), edge(a, i - 1, 1), edge(b, i, 1), edge(b, i, -1)], [[0, -1], [0, 1], [0, 1], [0, -1]], [0.8, 0.92, 1],
      [alpha(i - 1), alpha(i - 1), alpha(i), alpha(i)]);
  }
}

function addBurst(out, at, elapsed, lasts, reach, color, camera, count) {
  if (elapsed < 0 || elapsed > lasts) return;
  const progress = elapsed / lasts;
  const spread = 1 - (1 - progress) ** 3;
  addSpot(out, at, reach * (0.35 + spread * 0.5), color, 0.7 * (1 - progress) ** 2, camera);
  for (let i = 0; i < count; i++) {
    const turn = random(i * 3) * 2 * Math.PI;
    const rise = random(i * 3 + 1);
    const far = reach * spread * (0.35 + 0.65 * random(i * 3 + 2));
    const flat = Math.sqrt(1 - rise * rise);
    const place = [at[0] + Math.cos(turn) * flat * far, at[1] + Math.sin(turn) * flat * far, Math.max(10, at[2] + rise * far - 700 * progress * progress)];
    const pale = random(i + 77) * 0.6;
    addSpot(out, place, reach * 0.045 * (1.3 - progress), color.map((v) => v + (1 - v) * pale), 1 - progress, camera);
  }
}

function random(n) {
  const value = Math.sin(n * 127.1 + 11.7) * 43758.5453;
  return value - Math.floor(value);
}

// Meshes are lists of triangles. Each corner has a position, a normal and a paint:
// a color and how much of it is the team's, or coordinates on walls and stands.

function triangle(out, a, b, c, inside, paint, paints) {
  let normal = unit(cross(minus(b, a), minus(c, a)));
  if (inside && dot(normal, minus(a, inside)) < 0) normal = normal.map((v) => -v);
  [a, b, c].forEach((p, i) => out.push(...p, ...normal, ...(paints ? paints[i] : paint)));
}

function quad(out, [a, b, c, d], inside, paint, paints) {
  triangle(out, a, b, c, inside, paint, paints && [paints[0], paints[1], paints[2]]);
  triangle(out, a, c, d, inside, paint, paints && [paints[0], paints[2], paints[3]]);
}

function box(out, [x0, y0, z0], [x1, y1, z1], paint) {
  loft(out, [[x0, y0, y1, z0, z1], [x1, y0, y1, z0, z1]], paint);
}

// loft joins rectangles along X: [x, y from, y to, z from, z to].
function loft(out, stations, paint) {
  const corners = ([x, y0, y1, z0, z1]) => [[x, y0, z0], [x, y1, z0], [x, y1, z1], [x, y0, z1]];
  const middle = stations[0].map((_, i) => stations.reduce((sum, s) => sum + s[i], 0) / stations.length);
  const inside = [middle[0], (middle[1] + middle[2]) / 2, (middle[3] + middle[4]) / 2];
  for (let i = 1; i < stations.length; i++) {
    const [a, b] = [corners(stations[i - 1]), corners(stations[i])];
    for (let k = 0; k < 4; k++) quad(out, [a[k], a[(k + 1) % 4], b[(k + 1) % 4], b[k]], inside, paint);
  }
  quad(out, corners(stations[0]), inside, paint);
  quad(out, corners(stations[stations.length - 1]), inside, paint);
}

function carMesh() {
  const out = [];
  const body = [0, 0, 0, 1];
  const trim = [0.09, 0.11, 0.14, 0];
  loft(out, [[-60, -35, 35, -5, 11], [-48, -39, 39, -11, 14], [8, -39, 39, -12, 12], [42, -36, 36, -12, 4], [61, -28, 28, -10, -3]], body);
  loft(out, [[-58, -30, 30, -13, -6], [54, -32, 32, -14, -9]], trim);
  loft(out, [[-44, -27, 27, 12, 15], [-26, -25, 25, 12, 29], [4, -24, 24, 11, 29], [32, -29, 29, 5, 8]], [0.1, 0.15, 0.2, 0]);
  loft(out, [[-27, -22, 22, 28, 31], [5, -21, 21, 28, 31]], body);
  loft(out, [[-62, -34, 34, 23, 26], [-50, -34, 34, 22, 25]], body);
  for (const y of [-24, 24]) box(out, [-57, y - 2, 12], [-52, y + 2, 23], trim);
  for (const y of [-22, 22]) box(out, [54, y - 7, -7], [60.5, y + 7, -3], [1, 1, 0.9, 0]);
  for (const [x, radius] of [[-36, 16], [38, 14]]) {
    for (const y of [-37, 37]) wheel(out, x, y, radius - WHEEL_HEIGHT - 0.5, radius);
  }
  return out;
}

function wheel(out, x, y, z, radius) {
  const count = 14;
  const at = (i, side, r) => [x + Math.cos((i / count) * 2 * Math.PI) * r, y + side * 8, z + Math.sin((i / count) * 2 * Math.PI) * r];
  for (let i = 0; i < count; i++) {
    quad(out, [at(i, -1, radius), at(i + 1, -1, radius), at(i + 1, 1, radius), at(i, 1, radius)], [x, y, z], [0.06, 0.07, 0.08, 0]);
    for (const side of [-1, 1]) {
      triangle(out, [x, y + side * 8.6, z], at(i, side, radius), at(i + 1, side, radius), [x, y, z], [0.06, 0.07, 0.08, 0]);
      triangle(out, [x, y + side * 9.4, z], at(i, side * 1.12, radius * 0.6), at(i + 1, side * 1.12, radius * 0.6), [x, y, z], [0.7, 0.74, 0.78, 0]);
    }
  }
}

function sphereMesh() {
  const out = [];
  const point = (i, k) => {
    const [a, b] = [(i / 40) * 2 * Math.PI, (k / 24) * Math.PI];
    return [Math.sin(b) * Math.cos(a), Math.sin(b) * Math.sin(a), Math.cos(b)];
  };
  for (let i = 0; i < 40; i++) {
    for (let k = 0; k < 24; k++) {
      const [a, b, c, d] = [point(i, k), point(i + 1, k), point(i + 1, k + 1), point(i, k + 1)];
      for (const p of [a, b, c, a, c, d]) out.push(...p, ...p, 1, 1, 1, 0);
    }
  }
  return out;
}

function groundMesh() {
  const out = [];
  const far = 40000;
  quad(out, [[-far, -far, 0], [far, -far, 0], [far, far, 0], [-far, far, 0]], [0, 0, -1], [0, 0, 0, 0]);
  return out;
}

// wallMesh returns the walls with their curve at the floor, and a gap for goals.
// The paint is the distance along the wall, the height, and the full height.
function wallMesh({ x, y, corner, goal }) {
  const out = [];
  const outline = [[x, corner - y], [x, y - corner], [x - corner, y], [corner - x, y], [-x, y - corner], [-x, corner - y], [corner - x, -y], [x - corner, -y]];
  const profile = [];
  for (let i = 0; i <= 8; i++) {
    const a = (i / 8) * (Math.PI / 2);
    profile.push([RAMP * (1 - Math.sin(a)), RAMP * (1 - Math.cos(a))]);
  }
  profile.push([0, GOAL_HEIGHT], [0, CEILING]);
  outline.forEach((from, i) => {
    const to = outline[(i + 1) % outline.length];
    const size = Math.hypot(to[0] - from[0], to[1] - from[1]);
    const along = [(to[0] - from[0]) / size, (to[1] - from[1]) / size];
    const inward = [-along[1], along[0]];
    const place = (u, [inset, z], start, end) => {
      // Neighboring walls meet at 45 degrees, so curves get shorter further in.
      const cut = inset * Math.tan(Math.PI / 8);
      const s = Math.max(start ? cut : 0, Math.min(size - (end ? cut : 0), u));
      return [from[0] + along[0] * s + inward[0] * inset, from[1] + along[1] * s + inward[1] * inset, z];
    };
    const panel = (u0, u1, start, end, rings) => {
      for (let k = 1; k < rings.length; k++) {
        const corners = [place(u0, rings[k - 1], start, end), place(u1, rings[k - 1], start, end), place(u1, rings[k], start, end), place(u0, rings[k], start, end)];
        const paints = [[u0, rings[k - 1][1]], [u1, rings[k - 1][1]], [u1, rings[k][1]], [u0, rings[k][1]]].map(([u, z]) => [u - size / 2, z, CEILING, 0]);
        const middle = corners[0].map((v, axis) => (v + corners[2][axis]) / 2);
        quad(out, corners, [middle[0] - inward[0] * 5000, middle[1] - inward[1] * 5000, middle[2] - 5000 * (rings[k][1] <= RAMP ? 0.5 : 0)], null, paints);
      }
    };
    if (goal && Math.abs(along[1]) < 0.01) {
      panel(0, size / 2 - goal.x, true, false, profile);
      panel(size / 2 + goal.x, size, false, true, profile);
      panel(size / 2 - goal.x, size / 2 + goal.x, false, false, profile.slice(-2));
    } else {
      panel(0, size, true, true, profile);
    }
  });
  return out;
}

function goalMesh({ y, goal, rim }) {
  const out = [];
  for (const side of [-1, 1]) {
    const color = [...(side < 0 ? TEAMS.blue : TEAMS.orange).map((v) => v * 0.9 + 0.1), 0];
    if (goal) {
      const bar = 26;
      const post = (x0, y0, z0, x1, y1, z1) =>
        box(out, [Math.min(x0, x1) - bar, Math.min(y0, y1) - bar, z0 - (z0 ? bar : 0)], [Math.max(x0, x1) + bar, Math.max(y0, y1) + bar, z1 + bar], color);
      // The frame is around the opening, so that it does not make it smaller.
      const [wide, top, back] = [goal.x + bar, GOAL_HEIGHT + bar, goal.y + bar];
      for (const x of [-wide, wide]) {
        post(x, side * y, 0, x, side * y, top);
        post(x, side * back, 0, x, side * back, top);
        post(x, side * y, top, x, side * back, top);
      }
      for (const depth of [y, back]) post(-wide, side * depth, top, wide, side * depth, top);
      const string = [0.62, 0.68, 0.72, 0];
      for (let i = 1; i < 14; i++) {
        const x = -goal.x + (i / 14) * 2 * goal.x;
        box(out, [x - 4, side * goal.y - 4, 0], [x + 4, side * goal.y + 4, GOAL_HEIGHT], string);
        box(out, [x - 4, Math.min(side * y, side * goal.y), GOAL_HEIGHT - 4], [x + 4, Math.max(side * y, side * goal.y), GOAL_HEIGHT + 4], string);
      }
      for (let i = 1; i < 5; i++) {
        const z = (i / 5) * GOAL_HEIGHT;
        box(out, [-goal.x, side * goal.y - 4, z - 4], [goal.x, side * goal.y + 4, z + 4], string);
        for (const x of [-goal.x, goal.x]) box(out, [x - 4, Math.min(side * y, side * goal.y), z - 4], [x + 4, Math.max(side * y, side * goal.y), z + 4], string);
      }
    }
    if (rim) {
      const height = 365;
      const count = 40;
      const at = (i, k, r) => {
        const [a, b] = [(i / count) * 2 * Math.PI, (k / 8) * 2 * Math.PI];
        const reach = rim.radius + Math.cos(b) * r;
        return [Math.cos(a) * reach, side * rim.y + Math.sin(a) * reach, height + Math.sin(b) * r];
      };
      for (let i = 0; i < count; i++) {
        const middle = [Math.cos(((i + 0.5) / count) * 2 * Math.PI) * rim.radius, side * rim.y + Math.sin(((i + 0.5) / count) * 2 * Math.PI) * rim.radius, height];
        for (let k = 0; k < 8; k++) quad(out, [at(i, k, 26), at(i + 1, k, 26), at(i + 1, k + 1, 26), at(i, k + 1, 26)], middle, color);
      }
    }
  }
  return out;
}

// standMesh returns the stands around the field, which face it. The paint is the distance along
// them and how far back they go, or a negative number on the boards in front.
function standMesh({ x, y, goal }) {
  const out = [];
  const near = [x + 1000, (goal ? goal.y : y) + 700];
  const back = 2600;
  const ring = (reach) => [[near[0] + reach, -near[1] - reach], [near[0] + reach, near[1] + reach], [-near[0] - reach, near[1] + reach], [-near[0] - reach, -near[1] - reach]];
  const [inner, outer] = [ring(0), ring(back)];
  for (let i = 0; i < 4; i++) {
    const k = (i + 1) % 4;
    const size = Math.hypot(inner[k][0] - inner[i][0], inner[k][1] - inner[i][1]) / 2;
    const outside = [inner[i][0] + inner[k][0], inner[i][1] + inner[k][1], 85];
    quad(out, [[...inner[i], 0], [...inner[k], 0], [...inner[k], 170], [...inner[i], 170]], outside, null, [-size, size, size, -size].map((u) => [u, -1, 0, 0]));
    quad(out, [[...inner[i], 170], [...inner[k], 170], [...outer[k], 1750], [...outer[i], 1750]], [0, 0, -99999], null,
      [[-size, 0], [size, 0], [size + back, 3000], [-size - back, 3000]].map(([u, v]) => [u, v, 0, 0]));
  }
  return out;
}

// WebGL and matrices.

function program(gl, vertex, fragment) {
  const created = gl.createProgram();
  for (const [type, source] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]]) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader));
    gl.attachShader(created, shader);
  }
  gl.linkProgram(created);
  if (!gl.getProgramParameter(created, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(created));
  const uniforms = {};
  for (let i = 0; i < gl.getProgramParameter(created, gl.ACTIVE_UNIFORMS); i++) {
    const { name } = gl.getActiveUniform(created, i);
    uniforms[name] = gl.getUniformLocation(created, name);
  }
  return { program: created, uniforms };
}

function upload(gl, corners) {
  const array = gl.createVertexArray();
  const buffer = gl.createBuffer();
  gl.bindVertexArray(array);
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(corners), gl.STATIC_DRAW);
  [[3, 0], [3, 12], [4, 24]].forEach(([size, offset], i) => {
    gl.enableVertexAttribArray(i);
    gl.vertexAttribPointer(i, size, gl.FLOAT, false, 40, offset);
  });
  return { array, buffer, count: corners.length / 10 };
}

function shadowMap(gl, size) {
  const texture = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texStorage2D(gl.TEXTURE_2D, 1, gl.DEPTH_COMPONENT24, size, size);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  const frame = gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER, frame);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, texture, 0);
  gl.drawBuffers([gl.NONE]);
  return { texture, frame };
}

function minus(a, b) { return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]; }
function dot(a, b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
function cross(a, b) { return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]; }
function unit(v) { const size = Math.hypot(...v) || 1; return v.map((value) => value / size); }
function raise(p, z) { return [p[0], p[1], p[2] + z]; }

const IDENTITY = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);

function modelMatrix(position, { forward, right, up }, scale) {
  const column = (v) => [v[0] * scale, v[1] * scale, v[2] * scale, 0];
  return new Float32Array([...column(forward), ...column(right), ...column(up), ...position, 1]);
}

// basis returns the directions of a camera, with Y to its right when it looks along X.
function basis({ eye, target }) {
  const forward = unit(minus(target, eye));
  const right = unit(cross([0, 0, 1], forward));
  return { forward, right, up: cross(forward, right) };
}

function viewMatrix(camera, aspect) {
  const { forward, right, up } = basis(camera);
  const f = 1 / Math.tan((camera.fov * Math.PI) / 360);
  const [near, far] = [camera.near || 40, 60000];
  const rows = [
    [...right.map((v) => (v * f) / aspect), (-dot(right, camera.eye) * f) / aspect],
    [...up.map((v) => v * f), -dot(up, camera.eye) * f],
    [...forward.map((v) => (v * (far + near)) / (far - near)), (-dot(forward, camera.eye) * (far + near) - 2 * far * near) / (far - near)],
    [...forward, -dot(forward, camera.eye)],
  ];
  return new Float32Array([0, 1, 2, 3].flatMap((c) => rows.map((row) => row[c])));
}

// SUN_MATRIX looks at the whole arena from the sun.
const SUN_MATRIX = (() => {
  const right = unit(cross([1, 0, 0], SUN));
  const up = cross(SUN, right);
  const rows = [[...right.map((v) => v / 6800), 0], [...up.map((v) => v / 5000), 0], [...SUN.map((v) => -v / 6000), 0], [0, 0, 0, 1]];
  return new Float32Array([0, 1, 2, 3].flatMap((c) => rows.map((row) => row[c])));
})();

// project returns where a point is on a picture of a size, or null behind the camera.
function project(view, point, width, height) {
  const at = (row) => view[row] * point[0] + view[row + 4] * point[1] + view[row + 8] * point[2] + view[row + 12];
  const w = at(3);
  return w <= 1 ? null : { x: ((at(0) / w + 1) / 2) * width, y: ((1 - at(1) / w) / 2) * height, depth: w };
}

if (typeof module !== 'undefined') module.exports = { GOAL_HEIGHT, QUALITIES, addTrail, createScene, goalMesh, minus, project, raise, standMesh, unit, viewMatrix, wallMesh };
