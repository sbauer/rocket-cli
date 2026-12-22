'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');

// In the page, the scripts share their top-level names.
Object.assign(globalThis, require('./playback.js'), require('./field.js'), require('./renderer.js'));
Object.assign(globalThis, require('./scene.js'));
const { createCameras } = require('./cameras.js');
const { createAutoQuality, createView3d } = require('./view3d.js');

const close = (got, want, within = 1e-6) => got.forEach((value, i) =>
  assert.ok(Math.abs(value - want[i]) <= within, `got ${got}, want ${want}`));

// track moves at a constant speed, with a sample every 50 ms.
function track(kind, player, from, velocity, start, end) {
  const result = { kind, player, team: 0, end, t: [], p: [], q: [], v: [] };
  for (let t = start; t <= end; t += 50) {
    result.t.push(t);
    result.p.push(...from.map((value, i) => value + (velocity[i] * (t - start)) / 1000));
    result.q.push(0, 0, 0, 1);
    result.v.push(...velocity);
  }
  return result;
}

const timelineOf = (tracks, more) => ({ map: 'Stadium_P', duration: 10000, players: [{ name: 'A' }], tracks, ...more });

test('the picture is not mirrored', () => {
  // As in the 2D view, +Y is to the right and +X is further away.
  const view = viewMatrix({ eye: [-5000, 0, 1000], target: [0, 0, 1000], fov: 40 }, 2);
  const { x, y, depth } = project(view, [0, 0, 1000], 800, 400);
  close([x, y, depth], [400, 200, 5000], 0.01);
  assert.ok(project(view, [0, 500, 1000], 800, 400).x > 400);
  assert.ok(project(view, [0, 0, 1500], 800, 400).y < 200);
  assert.equal(project(view, [-6000, 0, 1000], 800, 400), null);
});

// corners returns the corners of the triangles of a mesh.
function corners(mesh) {
  return Array.from({ length: mesh.length / 10 }, (_, i) => mesh.slice(i * 10, i * 10 + 10));
}

test('nothing is in the way of the ball at a goal', () => {
  const { y, goal } = STANDARD_FIELD;
  const isNet = ([, , , , , , red, green, blue]) => red > 0.5 && green > 0.6 && blue > 0.7;
  const frame = corners(goalMesh(STANDARD_FIELD)).filter((corner) => !isNet(corner));
  assert.ok(frame.length > 0);
  for (const [px, py, pz] of frame) {
    assert.ok(Math.abs(px) >= goal.x || pz >= GOAL_HEIGHT || Math.abs(py) > goal.y, `the frame reaches into the goal at ${[px, py, pz]}`);
  }
  const walls = corners(wallMesh(STANDARD_FIELD));
  const between = [];
  for (let i = 0; i < walls.length; i += 3) {
    const middle = [0, 1, 2].map((axis) => (walls[i][axis] + walls[i + 1][axis] + walls[i + 2][axis]) / 3);
    if (Math.abs(middle[0]) < goal.x && Math.abs(middle[1]) > y - 300 && middle[2] < GOAL_HEIGHT) between.push(middle);
  }
  assert.deepEqual(between, []);
});

test('walls face the field', () => {
  for (const [x, y, , nx, ny] of corners(wallMesh(STANDARD_FIELD))) assert.ok(x * nx + y * ny <= 0, `${[x, y]} faces ${[nx, ny]}`);
});

test('the broadcast camera is calm, except at kickoffs', () => {
  const timeline = timelineOf([
    track('ball', null, [0, -4000, 93], [0, 2000, 0], 0, 4000),
    track('ball', null, [0, 0, 93], [0, 0, 0], 4000, 10000),
  ], { cuts: [{ t: 4000 }] });
  const cameras = createCameras(timeline);
  const eyes = Array.from({ length: 600 }, (_, i) => cameras.at('broadcast', i * 16).eye);
  eyes.slice(1).forEach((eye, i) => {
    const moved = Math.hypot(...minus(eye, eyes[i]));
    if (i * 16 < 3950 || i * 16 > 4050) assert.ok(moved < 25, `moved ${moved} at ${i * 16}`);
  });
  close(cameras.at('broadcast', 4000).eye, [eyes[0][0], 0, 3300], 1);
  // Going somewhere shows the same as playing up to there.
  close(createCameras(timeline).at('broadcast', 1600).eye, eyes[100]);
});

test('a camera without a ball or cars still has a picture', () => {
  for (const tracks of [[], [track('car', 0, [0, 0, 17], [0, 0, 0], 0, 1000)]]) {
    const cameras = createCameras(timelineOf(tracks));
    for (const choice of ['broadcast', 0, 'free']) {
      const { eye, target } = cameras.at(choice, 500);
      assert.ok([...eye, ...target].every(Number.isFinite), `${choice}: ${eye} ${target}`);
    }
  }
  assert.ok(createCameras(timelineOf([], { duration: 0 })).at('broadcast', 0).eye.every(Number.isFinite));
});

test('the camera of a player is behind the car and looks at the ball', () => {
  const cameras = createCameras(timelineOf([
    track('ball', null, [0, 3000, 93], [0, 0, 0], 0, 10000),
    track('car', 0, [0, -2000, 17], [0, 500, 0], 0, 5000),
  ]));
  const { eye, target } = cameras.at(0, 2000);
  assert.ok(eye[1] < -1200 && eye[1] > -1500 && target[1] > -1000, `${eye} ${target}`);
  close([eye[0], target[0]], [0, 0], 1);
  // A carried ball is where the car is.
  const carrying = createCameras(timelineOf([
    track('ball', null, [0, 0, 17], [600, 0, 0], 0, 5000),
    track('car', 0, [0, 0, 17], [600, 0, 0], 0, 5000),
  ])).at(0, 2000);
  assert.ok(carrying.eye[0] < 1000 && carrying.target[0] > 1500, `${carrying.eye} ${carrying.target}`);
  // After a demolition it waits there, and shows the match once the player left.
  close([...cameras.at(0, 6000).eye, ...cameras.at(0, 6000).target], [...cameras.at(0, 8000).eye, ...cameras.at(0, 8000).target]);
  const left = createCameras(timelineOf([track('car', 0, [0, 0, 17], [0, 0, 0], 0, 1000)], { duration: 20000 }));
  assert.deepEqual(left.at(0, 15000), left.at('broadcast', 15000));
});

test('the camera of a player has the car and the whole ball in the picture', () => {
  const level = [0, 0, 0, 1];
  const up = [0.5, 0.5, 0.5, -0.5];
  for (const [car, rotation, ball] of [
    [[0, 0, 17], level, [100, 0, 1200]],
    [[0, 0, 17], level, [100, 0, 1900]],
    [[0, 0, 17], level, [-300, 200, 700]],
    [[0, 0, 17], level, [0, 0, 1200]],
    [[0, 0, 400], up, [0, 0, 1200]],
    [[0, 0, 1500], level, [100, 0, 93]],
    [[0, 0, 1500], [0, 0.7071, 0, 0.7071], [0, 0, 93]], // Its nose points down.
    [[0, 0, 17], level, [4000, 0, 93]],
    [[0, 0, 17], level, [0, 0, 150]],
    [[0, 0, 17], level, [0, 0, 250]],
    [[0, 0, 17], level, [-75, 0, 150]],
    [[0, 0, 17], level, [-200, 0, 120]],
    [[0, 0, 17], level, [60, 100, 200]],
  ]) {
    const driving = track('car', 0, car, [0, 0, 0], 0, 1000);
    driving.q = driving.t.flatMap(() => rotation);
    const camera = createCameras(timelineOf([driving, track('ball', null, ball, [0, 0, 0], 0, 1000)])).at(0, 500);
    const view = viewMatrix(camera, 16 / 9);
    const name = `car ${car} ball ${ball}`;
    // Points all around the ball, 15 degrees apart.
    const points = [car];
    for (let turn = 0; turn < 24; turn++) {
      for (let rise = -6; rise <= 6; rise++) {
        const [u, v] = [(turn * Math.PI) / 12, (rise * Math.PI) / 12];
        const way = [Math.cos(u) * Math.cos(v), Math.sin(u) * Math.cos(v), Math.sin(v)];
        points.push(ball.map((value, i) => value + 92.75 * way[i]));
      }
    }
    const seen = points.map((point) => project(view, point, 1600, 900));
    for (const point of seen) {
      assert.ok(point && point.x >= 0 && point.x <= 1600 && point.y >= 0 && point.y <= 900, `${name}: ${JSON.stringify(point)}`);
    }
    // The picture has a width and a height.
    for (const axis of ['x', 'y']) {
      const places = seen.slice(1).map((point) => point[axis]);
      assert.ok(Math.max(...places) - Math.min(...places) > 20, name);
    }
    assert.ok(Math.hypot(...minus(camera.eye, car)) < 2000, `${name}: ${camera.eye}`);
  }
});

test('the camera of a player does not flip when the ball is above the car', () => {
  const half = Math.SQRT1_2;
  for (const rotation of [[0, 0, 0, 1], [0, 0, 1, 0], [0, 0, half, half], [0, 0, -half, half]]) {
    for (const [name, from, velocity, most] of [
      ['rises behind the car', [-10, 0, 520], [0, 0, 1000], 1],
      ['rises above the car', [0, 0, 520], [0, 0, 1000], 1],
      ['passes over the car', [-1000, 0, 1000], [2000, 0, 0], 20],
      ['passes over it in between two samples', [-1010, 0, 1000], [2000, 0, 0], 20],
      ...[0.01, 0.1, 1, 10].flatMap((side) => [side, -side].map((y) => [`passes over it at ${y}`, [-1000, y, 1000], [2000, 0, 0], 20])),
      ['stays above the car and leaves', [-500, 0, 1000], [1000, 0, 0], 20],
    ]) {
      const car = track('car', 0, [0, 0, 17], [0, 0, 0], 0, 1000);
      car.q = car.t.flatMap(() => rotation);
      const ball = track('ball', null, from, velocity, 0, 1000);
      if (name.startsWith('stays')) {
        ball.t.forEach((t, i) => { if (t <= 500) ball.p[i * 3] = ball.v[i * 3] = 0; });
      }
      const cameras = createCameras(timelineOf([car, ball]));
      let last = null;
      let turned = 0;
      for (let time = 0; time <= 1000; time += 1000 / 60) {
        const { eye, target } = cameras.at(0, time);
        const angle = Math.atan2(target[1] - eye[1], target[0] - eye[0]);
        if (last !== null) {
          const step = (Math.atan2(Math.sin(angle - last), Math.cos(angle - last)) * 180) / Math.PI;
          assert.ok(Math.abs(step) <= most, `${rotation}, ${name}: ${step} degrees at ${time}`);
          // It does not turn back on the way.
          assert.ok(Math.abs(turned) < 0.5 || turned * step > -0.5, `${rotation}, ${name}: back ${step} degrees at ${time}`);
          turned += step;
        }
        last = angle;
      }
      assert.ok(Math.abs(turned) < 185, `${rotation}, ${name}: ${turned}`);
      // Afterwards it looks at the ball again.
      if (velocity[0]) close([Math.cos(last), Math.sin(last)], [1, 0], 0.05);
    }
  }
});

test('the camera of a player sees the ball bounce', () => {
  const car = track('car', 0, [0, 0, 500], [0, 0, 0], 0, 1000);
  const ball = track('ball', null, [200, 0, 93], [0, 0, 0], 0, 1000);
  ball.t.forEach((t, i) => {
    ball.p[i * 3 + 2] = t < 500 ? 93 + (500 - t) * 3.6 : 93 + (t - 500) * 2.16;
    ball.v[i * 3 + 2] = t < 500 ? -3600 : t > 500 ? 2160 : 0;
  });
  const cameras = createCameras(timelineOf([car, ball]));
  for (let time = 0; time <= 1000; time += 10) {
    const view = viewMatrix(cameras.at(0, time), 16 / 9);
    const { position } = poseAt(ball, time);
    for (const z of [-90, 0, 90]) {
      const { y } = project(view, raise(position, z), 1600, 900);
      assert.ok(y >= 0 && y <= 900, `${y} at ${time}`);
    }
    const seen = project(view, [0, 0, 500], 1600, 900);
    assert.ok(seen.y >= 0 && seen.y <= 900, `car ${seen.y} at ${time}`);
  }
});

test('cameras follow a ball that is still there', () => {
  const cameras = createCameras(timelineOf([
    track('ball', null, [0, 3000, 93], [0, 0, 0], 0, 10000),
    track('ball', null, [0, -3000, 93], [0, 0, 0], 1000, 5000),
    track('car', 0, [0, 0, 17], [0, 0, 0], 0, 10000),
  ]));
  for (const choice of ['broadcast', 0]) {
    assert.ok(cameras.at(choice, 3000).target[1] < -100, choice);
    assert.ok(cameras.at(choice, 8000).target[1] > 100, choice);
  }
});

test('a camera does not move before a car jumps', () => {
  const jumping = track('car', 0, [0, 0, 17], [0, 0, 0], 0, 1000);
  for (let i = 0; i < jumping.t.length; i++) if (jumping.t[i] >= 500) jumping.p[i * 3] = 3000;
  const cameras = createCameras(timelineOf([jumping, track('ball', null, [0, 4000, 93], [0, 0, 0], 0, 1000)]));
  close(cameras.at(0, 490).eye, cameras.at(0, 200).eye, 5);
  close(cameras.at(0, 510).eye, cameras.at(0, 800).eye, 5);
});

test('turning a camera that looks up does not raise it', () => {
  const cameras = createCameras(timelineOf([
    track('ball', null, [0, 300, 917], [0, 0, 0], 0, 1000),
    track('car', 0, [0, 0, 17], [0, 0, 0], 0, 1000),
  ]));
  const { eye, target } = cameras.at(0, 500);
  assert.ok(target[2] > eye[2] + 200, `${eye} ${target}`);
  cameras.at('free', 500);
  cameras.turn(0.02, 0);
  assert.ok(Math.abs(cameras.at('free', 500).eye[2] - eye[2]) < 1);
  cameras.turn(0, 9);
  assert.ok(cameras.at('free', 500).eye[2] > target[2]);
  cameras.turn(0, -9);
  close([cameras.at('free', 500).eye[2]], [40], 0.01);

  // Zooming out from the ground does not make the next turn jump.
  cameras.zoom(0.01);
  cameras.turn(0, -9);
  cameras.zoom(2);
  const distance = ({ eye, target }) => Math.hypot(...minus(eye, target));
  const zoomed = cameras.at('free', 500);
  assert.ok(Math.abs(distance(zoomed) - 600) < 0.01 && zoomed.eye[2] >= 40, `${zoomed.eye}`);
  cameras.turn(0.02, 0);
  const turned = cameras.at('free', 500);
  assert.ok(Math.hypot(...minus(turned.eye, zoomed.eye)) < 15, `${zoomed.eye} to ${turned.eye}`);
});

test('the free camera starts where the last one was, and stays in reach', () => {
  const cameras = createCameras(timelineOf([track('ball', null, [0, 1000, 93], [0, 0, 0], 0, 10000)]));
  const { eye, target } = cameras.at('broadcast', 1000);
  close(cameras.at('free', 1000).eye, eye, 0.01);
  cameras.turn(1, 0);
  assert.ok(Math.hypot(...minus(cameras.at('free', 1000).eye, eye)) > 1000);
  for (const [down, factor] of [[-9, 0.01], [9, 100]]) {
    cameras.turn(0, down);
    cameras.zoom(factor);
    const free = cameras.at('free', 1000);
    const away = Math.hypot(...minus(free.eye, target));
    assert.ok(free.eye[2] >= 40 && away >= 250 && away <= 14001, `${free.eye}`);
  }
  // Choosing it again starts from the camera before it.
  cameras.at('broadcast', 1000);
  close(cameras.at('free', 1000).eye, eye, 0.01);
});

test('the free camera sees the ball past the stands', () => {
  // The shader leaves out stands that are seen from behind.
  const stands = corners(standMesh(STANDARD_FIELD));
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  // hits returns whether a triangle is between two points.
  const hits = (from, to, [a, b, c]) => {
    const [way, ab, ac, start] = [minus(to, from), minus(b, a), minus(c, a), minus(from, a)];
    const p = cross(way, ac);
    const size = dot(ab, p);
    if (Math.abs(size) < 1e-9) return false;
    const u = dot(start, p) / size;
    const q = cross(start, ab);
    const v = dot(way, q) / size;
    const t = dot(ac, q) / size;
    return u >= 0 && v >= 0 && u + v <= 1 && t > 0 && t < 1;
  };
  let behind = 0;
  const ball = [0, 0, 92];
  const cameras = createCameras(timelineOf([track('ball', null, ball, [0, 0, 0], 0, 1000)]));
  for (let turn = 0; turn < 6.3; turn += 0.2) {
    for (const down of [-1, -0.3, -0.2, 0, 0.5]) {
      for (const zoom of [0.5, 0.8, 1, 1.5]) {
        cameras.at('broadcast', 0);
        cameras.at('free', 0);
        cameras.turn(turn, down);
        cameras.zoom(zoom);
        const { eye } = cameras.at('free', 0);
        for (let i = 0; i < stands.length; i += 3) {
          const normal = stands[i].slice(3, 6);
          if (!hits(eye, ball, [0, 1, 2].map((k) => stands[i + k].slice(0, 3)))) continue;
          behind++;
          assert.ok(dot(normal, minus(eye, stands[i])) < 0, `the stands hide the ball from ${eye}`);
        }
      }
    }
  }
  assert.ok(behind > 0);
  // All of them face the field.
  for (const [x, y, , nx, ny] of stands) assert.ok(x * nx + y * ny < 0, `${[x, y]} faces ${[nx, ny]}`);
});

test('the trail of the ball has no gaps', () => {
  // The ball passes the camera closely, bounces, and also comes straight at it.
  for (const [from, velocity, eye] of [
    [[-300, -900, 200], [900, 3000, -300], [0, 0, 150]],
    [[0, -2000, 100], [0, 3000, 0], [0, 500, 100]],
  ]) {
    const ball = track('ball', null, from, velocity, 0, 1000);
    for (let i = 0; i < ball.t.length; i++) ball.p[i * 3 + 2] = Math.abs(ball.p[i * 3 + 2] - 150) + 93;
    for (let time = 100; time <= 1000; time += 20) {
      const lights = [];
      addTrail(lights, { track: ball, position: poseAt(ball, time).position }, time, eye);
      assert.ok(lights.length > 0 && lights.every(Number.isFinite));
      const points = corners(lights).map((corner) => corner.slice(0, 3));
      for (let i = 6; i < points.length; i += 6) {
        // Each piece starts with the corners that the one before it ended with.
        close([...points[i], ...points[i + 1]], [...points[i - 1], ...points[i - 2]]);
      }
    }
  }
});

test('the automatic quality follows the speed of the computer', () => {
  // run draws pictures on a computer that takes a time for each quality, and
  // returns the quality it ends with and how often that changed.
  const run = (times, screen, auto = createAutoQuality(), count = 600) => {
    let changes = 0;
    for (let i = 0; i < count; i++) {
      if (auto.add(Math.ceil(times[auto.name] / screen) * screen)) changes++;
    }
    return [auto.name, changes];
  };
  const computer = (low, medium, high, ultra) => ({ low, medium, high, ultra });
  assert.deepEqual(run(computer(1, 2, 4, 8), 1000 / 60), ['ultra', 1]);
  assert.deepEqual(run(computer(1, 2, 4, 8), 1000 / 144), ['ultra', 1]);
  assert.deepEqual(run(computer(2, 4, 9, 20), 1000 / 60), ['high', 2]);
  assert.deepEqual(run(computer(4, 9, 20, 40), 1000 / 60), ['medium', 1]);
  assert.deepEqual(run(computer(30, 60, 120, 240), 1000 / 60), ['low', 2]);
  // At 30 pictures a second to save power, less quality would not help.
  assert.deepEqual(run(computer(1, 2, 4, 8), 1000 / 30), ['high', 3]);
  assert.deepEqual(run(computer(12, 22, 42, 73), 1000 / 30), ['medium', 3]);

  // It gets better again after something else slowed the computer down.
  const auto = createAutoQuality();
  assert.equal(run(computer(16, 30, 40, 60), 1000 / 60, auto)[0], 'low');
  assert.equal(run(computer(1, 2, 4, 8), 1000 / 60, auto, 4000)[0], 'ultra');

  // Tries of a quality that stays too slow get rare.
  const steady = createAutoQuality();
  const [, first] = run(computer(2, 4, 9, 20), 1000 / 60, steady, 10000);
  const [, later] = run(computer(2, 4, 9, 20), 1000 / 60, steady, 10000);
  assert.ok(first <= 10 && later <= 4, `${first} and ${later} changes`);

  // Another size gets a new try, and a quality without enough memory does not.
  steady.retry();
  assert.deepEqual(run(computer(1, 2, 4, 8), 1000 / 60, steady, 100), ['ultra', 1]);
  steady.limit('medium');
  assert.deepEqual(run(computer(1, 2, 4, 8), 1000 / 60, steady, 5000), ['medium', 0]);
  steady.retry();
  assert.deepEqual(run(computer(1, 2, 4, 8), 1000 / 60, steady, 200), ['ultra', 1]);

  // A slowdown from before a resize does not count after it.
  for (const again of [true, false]) {
    const resized = createAutoQuality();
    const slow = computer(33, 33, 33, 33);
    assert.deepEqual(run(slow, 33, resized, 50), ['medium', 1]);
    resized.limit('low');
    if (again) resized.retry();
    for (let i = 0; i < 5000; i++) {
      resized.add(33);
      assert.ok(again ? resized.name in QUALITIES : resized.name === 'low', resized.name);
    }
    assert.equal(resized.name, again ? 'ultra' : 'low');
  }
});

// fakeGL has a graphics card on which framebuffers up to a size work.
function fakeGL(canvas, largest, largestShadow) {
  let shadow = null; // The size of the shadow map, while its framebuffer is bound.
  const values = {
    MAX_SAMPLES: 4, MAX_RENDERBUFFER_SIZE: 2048, MAX_VIEWPORT_DIMS: [4096, 4096], NO_ERROR: 0, FRAMEBUFFER_COMPLETE: 1, ACTIVE_UNIFORMS: 0,
    getError: () => 0,
    getParameter: (value) => value,
    getProgramParameter: (_, value) => (value === 0 ? 0 : true),
    texStorage2D: (target, levels, format, size) => { shadow = size; },
    createRenderbuffer: () => { shadow = null; },
    checkFramebufferStatus: () => ((shadow === null ? canvas.width * canvas.height <= largest : shadow <= largestShadow) ? 1 : 2),
  };
  return new Proxy(values, {
    get: (target, name) => {
      if (name === 'drawingBufferWidth') return canvas.width;
      if (name === 'drawingBufferHeight') return canvas.height;
      return name in target ? target[name] : () => ({});
    },
  });
}

test('too little memory for a quality leads to a lower one, or back to 2D', () => {
  globalThis.window = { devicePixelRatio: 2 };
  globalThis.Option = class {};
  globalThis.createCameras = createCameras;
  globalThis.createTags = () => ({ resize() {}, draw() {} });
  const setup = (value, largest, largestShadow = Infinity) => {
    const scene = { width: 0, height: 0 };
    const gl = fakeGL(scene, largest, largestShadow);
    scene.getContext = () => gl;
    const names = { clientWidth: 1600, clientHeight: 900, style: {}, addEventListener() {}, getContext: () => ({ setTransform() {} }) };
    const camera = { value: 'broadcast', append() {}, addEventListener() {} };
    const quality = { value, options: [{}], addEventListener() {} };
    let failed = 0;
    createView3d({ scene, names, camera, quality }, timelineOf([]), () => {}, () => failed++).resize();
    return { failed, value: quality.value, text: quality.options[0].textContent, width: scene.width };
  };
  // No side is longer than the graphics card can draw.
  assert.deepEqual(setup('high', Infinity), { failed: 0, value: 'high', text: 'Auto', width: 2048 });
  assert.deepEqual(setup('high', 1.5e6), { failed: 0, value: 'low', text: 'Auto', width: 1600 });
  assert.deepEqual(setup('auto', 1.5e6).text, 'Auto (low)');
  assert.equal(setup('auto', 1e5).failed, 1);
  assert.equal(setup('ultra', Infinity, 2048).value, 'high');
  assert.equal(setup('high', Infinity, 0).value, 'low');
});

test('without everything it needs there is no 3D view', (t) => {
  globalThis.Option = class {};
  globalThis.createCameras = createCameras;
  globalThis.createTags = () => ({ resize() {}, draw() {} });
  const logged = t.mock.method(console, 'error', () => {}).mock;
  const create = (broken, context = {}) => {
    const scene = { width: 0, height: 0 };
    const gl = broken && Object.assign(fakeGL(scene, Infinity, Infinity), broken);
    scene.getContext = () => gl;
    const names = { style: {}, addEventListener() {}, getContext: () => context };
    const camera = { value: 'broadcast', append() {}, addEventListener() {} };
    return createView3d({ scene, names, camera, quality: { value: 'high', options: [{}], addEventListener() {} } }, timelineOf([]), () => {}, () => {});
  };
  assert.notEqual(create({}), null);
  assert.equal(create(null), null);
  assert.equal(create({}, null), null);
  assert.equal(logged.callCount(), 0);
  // The reason is only known here, so it is logged.
  assert.equal(create({ getShaderParameter: () => false, getShaderInfoLog: () => 'cannot compile' }), null);
  assert.equal(logged.calls[0].arguments[0].message, 'cannot compile');
  assert.equal(create({ getProgramParameter: () => false, getProgramInfoLog: () => 'cannot link' }), null);
  assert.equal(logged.calls[1].arguments[0].message, 'cannot link');
  // Reading an error clears it.
  let error = 0;
  assert.equal(create({ bufferData: () => { error = 1285; }, getError: () => [error, error = 0][0] }), null);
  assert.match(logged.calls[2].arguments[0].message, /1285/);
});

test('only the main button turns the camera', () => {
  globalThis.window = { devicePixelRatio: 1 };
  globalThis.Option = class {};
  globalThis.createCameras = createCameras;
  globalThis.createTags = () => ({ resize() {}, draw() {} });
  // drag sends events and returns how often the view was drawn after the last one.
  const drag = (events) => {
    const scene = { width: 0, height: 0 };
    scene.getContext = () => fakeGL(scene, Infinity, Infinity);
    const listeners = {};
    const names = { style: {}, addEventListener: (type, listener) => { listeners[type] = listener; }, setPointerCapture() {}, getContext: () => ({}) };
    const camera = { value: 'broadcast', append() {}, addEventListener() {} };
    let drawn = 0;
    createView3d({ scene, names, camera, quality: { value: 'high', options: [{}], addEventListener() {} } }, timelineOf([]), () => drawn++, () => {});
    let before = 0;
    for (const [type, x, buttons, button = 0] of events) {
      before = drawn;
      listeners[type]({ pointerId: 1, button, buttons, clientX: x, clientY: 0 });
    }
    return [camera.value, drawn - before > 0];
  };
  assert.deepEqual(drag([['pointerdown', 0, 1], ['pointermove', 60, 1]]), ['free', true]);
  assert.deepEqual(drag([['pointerdown', 0, 1], ['pointermove', 2, 1]]), ['broadcast', false]);
  assert.deepEqual(drag([['pointerdown', 0, 2, 2], ['pointermove', 60, 2]]), ['broadcast', false]);
  // After a menu, moves without a button do nothing.
  assert.deepEqual(drag([['pointerdown', 0, 1], ['contextmenu', 0, 1], ['pointermove', 60, 1]]), ['broadcast', false]);
  assert.deepEqual(drag([['pointerdown', 0, 1], ['pointermove', 60, 1], ['pointermove', 90, 0]]), ['free', false]);
});
