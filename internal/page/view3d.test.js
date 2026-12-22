'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');

// In the page, the scripts share their top-level names.
Object.assign(globalThis, require('./playback.js'), require('./field.js'), require('./renderer.js'));
Object.assign(globalThis, require('./scene.js'));
const { createCameras } = require('./cameras.js');
const { createAutoQuality } = require('./view3d.js');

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
  assert.deepEqual(cameras.at(0, 6000), cameras.at(0, 8000));
  const left = createCameras(timelineOf([track('car', 0, [0, 0, 17], [0, 0, 0], 0, 1000)], { duration: 20000 }));
  assert.deepEqual(left.at(0, 15000), left.at('broadcast', 15000));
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

test('the automatic quality follows the speed of the computer', () => {
  // run draws pictures on a computer that takes a time for each quality, and
  // returns the quality it ends with and how often that changed.
  const run = (times, screen) => {
    const auto = createAutoQuality();
    let changes = 0;
    for (let i = 0; i < 2000; i++) {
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
});
