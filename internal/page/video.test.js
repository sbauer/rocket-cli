'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');

// In the page, the scripts share their top-level names.
for (const name of ['playback', 'field', 'renderer', 'scene', 'tags', 'view3d', 'broadcast']) {
  Object.assign(globalThis, require(`./${name}.js`));
}
const { encodeVideo } = require('./video.js');

// encode makes a video of 30 pictures, and calls a function before each picture
// and at the end with the canvases. It returns what was sent, and the boxes that
// were drawn: [color, left, width].
async function encode(before, players = [], state = {}) {
  const boxes = [];
  const canvases = [];
  const canvas = () => {
    const listeners = {};
    const created = {
      lost: false,
      addEventListener: (type, listener) => { listeners[type] = listener; },
      send: (type) => listeners[type](),
      getContext: () => context,
    };
    const context = {
      isContextLost: () => created.lost,
      measureText: (text) => ({ width: 9 * text.length }),
      fillRect: (left, top, width) => boxes.push([context.fillStyle, left, width]),
      setTransform() {}, drawImage() {}, fillText() {},
    };
    canvases.push(created);
    return created;
  };
  let picture = 0;
  Object.assign(globalThis, {
    document: { createElement: canvas },
    createScene: () => ({ maxSize: 4096, resize: () => true, render: () => { before(picture++, ...canvases); } }),
    createPlayback: () => ({ stateAt: (time) => ({ time, cars: [], demos: [], countdown: null, ...state }) }),
    createTags: () => ({ resize() {}, draw() {} }),
    createCameras: () => ({ at: () => ({ carScale: 1 }) }),
    VideoFrame: class { constructor(_, { timestamp }) { this.timestamp = timestamp; } close() {} },
    VideoEncoder: class {
      static async isConfigSupported() { return { supported: true }; }
      constructor({ output }) { this.output = output; this.encodeQueueSize = 0; }
      configure() {}
      encode({ timestamp }) { this.output({ timestamp, byteLength: 1, type: 'key', copyTo() {} }); }
      async flush() { before('end', ...canvases); }
    },
  });
  const sent = [];
  const timeline = { duration: 1000, players };
  await encodeVideo(timeline, { width: 1280, height: 720, rate: 30, bitrate: 1e6, codec: 'avc1.4d0020', scene: 'low' }, async (name) => { sent.push(name); });
  return { sent, picture, boxes };
}

test('a video fails when the graphics card stops drawing', async () => {
  const { sent, picture } = await encode(() => {});
  assert.deepEqual([sent, picture], [['pictures'], 30]);
  const stopped = { message: /graphics card stopped/ };
  for (const when of [0, 10, 29, 'end']) {
    let drawn = 0;
    await assert.rejects(encode((picture, scene) => {
      if (picture !== 'end') drawn = picture;
      if (picture === when) scene.lost = true;
    }), stopped, `picture ${when}`);
    assert.equal(drawn, when === 'end' ? 29 : when); // It does not go on.
    await assert.rejects(encode((picture, scene, overlay) => { if (picture === when) overlay.send('contextlost'); }), stopped, `overlay at ${when}`);
    await assert.rejects(encode((picture, scene) => { if (picture === when) scene.send('webglcontextlost'); }), stopped, `event at ${when}`);
  }
});

test('demolitions do not cover the score', async () => {
  const state = { score: { blue: 1, orange: 2 }, clock: { seconds: 90 }, demos: [{ attacker: 0, attackerTeam: 0, victim: 1, victimTeam: 1 }] };
  for (const [name, shortest] of [['A', 100], ['A name with thirty-two characters', 400]]) {
    const { boxes } = await encode(() => {}, [{ name }, { name }], state);
    const [, , orange, demo] = boxes;
    assert.equal(orange[0], '#c24e00');
    assert.ok(demo[1] >= orange[1] + orange[2] + 10, `${name}: ${demo} is on ${orange}`);
    assert.equal(demo[1] + demo[2], 1260);
    assert.ok(demo[2] > shortest, `${name} is cut to ${demo[2]}`);
  }
});
