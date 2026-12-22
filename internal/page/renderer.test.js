'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');

// In the page, the scripts share their top-level names.
Object.assign(globalThis, require('./playback.js'), require('./field.js'), require('./tags.js'));
const { createRenderer, teamName } = require('./renderer.js');
globalThis.teamName = teamName;

// fakeCanvas stands in for a canvas element. Letters are 10 px wide, and rects
// holds the name tags drawn since it was last emptied.
function fakeCanvas() {
  const canvas = { width: 0, height: 0, clientWidth: 0, clientHeight: 0, style: {}, rects: [], images: 0 };
  const methods = {
    measureText: (text) => ({ width: 10 * text.length }),
    rect: (x, y, width, height) => canvas.rects.push({ x, y, width, height }),
    drawImage(image) {
      if (!image.width || !image.height) throw new Error('InvalidStateError');
      canvas.images++;
    },
  };
  const context = new Proxy({}, {
    get: (target, name) => methods[name] || (() => {}),
    set: () => true,
  });
  canvas.getContext = () => context;
  return canvas;
}

globalThis.window = { devicePixelRatio: 1 };
globalThis.document = { createElement: fakeCanvas };
globalThis.Path2D = class {
  moveTo() {}
  lineTo() {}
  closePath() {}
};

function setup(names) {
  const canvas = fakeCanvas();
  const timeline = { map: 'Stadium_P', duration: 1000, tracks: [], players: names.map((name) => ({ name })) };
  const renderer = createRenderer(canvas, timeline);
  const resize = (width) => {
    canvas.clientWidth = width;
    canvas.clientHeight = Math.round(width / renderer.aspect);
    renderer.resize();
  };
  return { canvas, renderer, resize };
}

function car(player, position) {
  return { player, team: player % 2, position, rotation: [0, 0, 0, 1] };
}

function assertReadable(rects, canvas) {
  rects.forEach((a, i) => {
    assert.ok(a.x >= 0 && a.x + a.width <= canvas.width && a.y >= 0 && a.y + a.height <= canvas.height,
      `${JSON.stringify(a)} is outside the canvas`);
    for (const b of rects.slice(0, i)) {
      assert.ok(a.x >= b.x + b.width || b.x >= a.x + a.width || a.y >= b.y + b.height || b.y >= a.y + a.height,
        `${JSON.stringify(a)} covers ${JSON.stringify(b)}`);
    }
  });
}

test('a window too small for the field can grow again', () => {
  const { canvas, renderer, resize } = setup(['Blue']);
  const state = { time: 0, balls: [], demos: [], cars: [car(0, [0, 0, 17])] };
  for (const [width, images] of [[800, 1], [0, 1], [800, 2]]) {
    resize(width);
    renderer.render(state);
    assert.equal(canvas.images, images);
  }
});

test('name tags at the upper wall do not cover each other', () => {
  const { canvas, renderer, resize } = setup(['First', 'Second', 'Third', 'Fourth']);
  resize(800);
  for (const count of [1, 2, 3, 4]) {
    canvas.rects = [];
    const cars = [-200, 200, 0, 100].slice(0, count).map((y, i) => car(i, [4079, y, 512]));
    renderer.render({ time: 0, balls: [], demos: [], cars });
    assert.equal(canvas.rects.length, count);
    assertReadable(canvas.rects, canvas);
  }
});

test('name tags stay readable wherever the cars are', () => {
  const { canvas, renderer, resize } = setup(['A', 'Second', 'Player three', 'A very long name', 'Five', 'Sixth', '7', 'Eight']);
  let seed = 1;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (const width of [320, 800, 1600]) {
    resize(width);
    for (let round = 0; round < 500; round++) {
      // Small areas make crowds, also at the walls.
      const [cx, cy, spread] = [(2 * random() - 1) * 4096, (2 * random() - 1) * 5120, random() * 1500];
      const near = (center, limit) => Math.max(-limit, Math.min(limit, center + (2 * random() - 1) * spread));
      canvas.rects = [];
      const cars = Array.from({ length: 8 }, (_, i) => car(i, [near(cx, 4096), near(cy, 5120), random() * 2000]));
      renderer.render({ time: 1000 * (round + 1), balls: [], demos: [], cars });
      assert.equal(canvas.rects.length, 8);
      assertReadable(canvas.rects, canvas);
    }
  }
});

test('name tags stay readable while they move', () => {
  const { canvas, renderer, resize } = setup(['First', 'Second', 'Third', 'Fourth', 'Fifth', 'Sixth']);
  const render = (time, positions) => {
    canvas.rects = [];
    renderer.render({ time, balls: [], demos: [], cars: positions.map((position, i) => car(i, position)) });
    assertReadable(canvas.rects, canvas);
    return canvas.rects.map((rect) => rect.y);
  };
  resize(800);
  render(0, [[3600, -100, 17], [3600, 100, 17]]);
  render(30, [[3660, -100, 17], [3660, 100, 17]]); // One tag goes from above its car to below it.

  // Without others in the way, a tag still moves gradually.
  const [, stacked] = render(1000, [[0, 0, 17], [0, 100, 17]]);
  const [, moving] = render(1030, [[0, -2000, 17], [0, 100, 17]]);
  const [, settled] = render(9000, [[0, -2000, 17], [0, 100, 17]]);
  assert.ok(stacked < moving && moving < settled, `${stacked}, ${moving}, ${settled}`);

  let seed = 1;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (const width of [320, 800, 1600]) {
    resize(width);
    // Cars that bounce around a small area at a wall.
    const cars = Array.from({ length: 6 }, () => ({ at: [3300 + 700 * random(), 1500 * random(), 17], speed: [0, 1].map(() => 4 * random() - 2) }));
    for (const side of [1, -1]) {
      for (let time = 0; time < 60000; time += 33) {
        for (const { at, speed } of cars) {
          [[3000, 4090], [0, 1500]].forEach(([low, high], i) => {
            if (at[i] + 33 * speed[i] < low || at[i] + 33 * speed[i] > high) speed[i] = -speed[i];
            at[i] += 33 * speed[i];
          });
        }
        render(time, cars.map(({ at }) => [side * at[0], at[1], at[2]]));
      }
    }
  }
});
