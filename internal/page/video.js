'use strict';

// The page of a video draws and encodes a whole match, and sends the pictures to
// the server that it came from.

const BATCH_SIZE = 4e6;
const REPORT_TIME = 3000; // The server gives up after a minute without any news.
const KEY_SECONDS = 2; // How far apart players can start.
const SCORE_WIDTH = 268; // With the clock.

// The numbers that MP4 files use for the names of colors.
const COLOR_CODES = {
  primaries: { bt709: 1, bt470bg: 5, smpte170m: 6, bt2020: 9 },
  transfer: { bt709: 1, smpte170m: 6, 'iec61966-2-1': 13 },
  matrix: { rgb: 0, bt709: 1, bt470bg: 5, smpte170m: 6, 'bt2020-ncl': 9 },
};

async function encodeVideo(timeline, format, send) {
  const { width, height, rate, bitrate, codec } = format;
  const config = { codec, width, height, bitrate, framerate: rate, avc: { format: 'avc' } };
  if (typeof VideoEncoder === 'undefined' || !(await VideoEncoder.isConfigSupported(config)).supported) {
    throw new Error('this browser cannot encode H.264 videos of this quality');
  }
  const drawing = createVideoDrawing(timeline, format);
  if (!drawing) throw new Error('this browser cannot draw in 3D');

  const playback = createPlayback(timeline);
  const count = Math.max(1, Math.ceil((timeline.duration * rate) / 1000));
  let failure = null;
  let sending = Promise.resolve();
  let waiting = 0;
  let pictures = [];
  let size = 0;
  let last = -1;
  let reported = performance.now();

  function post(name, body) {
    waiting++;
    sending = sending.then(() => send(name, body)).catch((error) => { failure = failure || error; }).finally(() => { waiting--; });
  }

  function sendPictures() {
    reported = performance.now();
    post('pictures', new Blob([new Uint32Array([count]).map(bigEndian), ...pictures]));
    pictures = [];
    size = 0;
  }

  const encoder = new VideoEncoder({
    output(chunk, metadata) {
      if (chunk.timestamp <= last) failure = failure || new Error('this browser sends the pictures in another order');
      last = chunk.timestamp;
      const { description, colorSpace } = (metadata && metadata.decoderConfig) || {};
      if (description) post(`config?${colorQuery(colorSpace)}`, description.slice(0));
      const data = new Uint8Array(chunk.byteLength);
      chunk.copyTo(data);
      pictures.push(new Uint32Array([data.length]).map(bigEndian), new Uint8Array([chunk.type === 'key' ? 1 : 0]), data);
      size += data.length;
      if (size > BATCH_SIZE) sendPictures();
    },
    error(error) { failure = failure || error; },
  });
  encoder.configure(config);
  for (let i = 0; i < count && !failure; i++) {
    // The last picture shows the end, because a goal can be right there.
    const time = i === count - 1 ? timeline.duration : (i * 1000) / rate;
    const picture = new VideoFrame(drawing.draw(playback.stateAt(time)), { timestamp: Math.round((i * 1e6) / rate), duration: Math.round(1e6 / rate) });
    encoder.encode(picture, { keyFrame: i % (KEY_SECONDS * rate) === 0 });
    picture.close();
    while (encoder.encodeQueueSize > 8 && !failure) await new Promise((done) => encoder.addEventListener('dequeue', done, { once: true }));
    if (performance.now() - reported > REPORT_TIME) sendPictures();
    while (waiting > 2) await sending;
  }
  if (!failure) await encoder.flush();
  if (!failure) drawing.check(); // The browser can notice it after the last picture.
  sendPictures();
  await sending;
  if (failure) throw failure;
}

// bigEndian turns the bytes of a number around on computers that need it.
function bigEndian(value) {
  const bytes = new DataView(new ArrayBuffer(4));
  bytes.setUint32(0, value);
  return new Uint32Array(bytes.buffer)[0];
}

function colorQuery(space) {
  const query = new URLSearchParams();
  for (const [name, codes] of Object.entries(COLOR_CODES)) {
    if (space && codes[space[name]] !== undefined) query.set(name, codes[space[name]]);
  }
  query.set('full', Boolean(space && space.fullRange));
  return query;
}

// createVideoDrawing returns null if the browser cannot draw a video. Otherwise
// draw draws a state and returns the canvas, and check throws an error if a
// picture can be wrong. Sizes are for a picture of 1280 by 720.
function createVideoDrawing(timeline, { width, height, scene: quality }) {
  const sceneCanvas = document.createElement('canvas');
  const scene = createScene(sceneCanvas, timeline);
  if (!scene) return null;
  const level = QUALITIES[quality];
  const scale = Math.min(level.scale, Math.sqrt(MAX_PIXELS / (width * height)), scene.maxSize / width, scene.maxSize / height);
  if (!scene.resize(Math.floor(width * scale), Math.floor(height * scale), level)) return null;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d', { alpha: false });
  const [w, h] = [1280, 720];
  context.setTransform(width / w, 0, 0, height / h, 0, 0);
  context.imageSmoothingQuality = 'high';
  const tags = createTags(context, timeline);
  tags.resize(w);
  const cameras = createCameras(timeline);
  const nameOf = (player) => timeline.players[player].name;
  let lost = false;
  for (const [target, type] of [[sceneCanvas, 'webglcontextlost'], [canvas, 'contextlost']]) {
    target.addEventListener(type, () => { lost = true; });
  }

  // Without its context a canvas stays empty, and drawing on it is not an error.
  function check() {
    if (lost || sceneCanvas.getContext('webgl2').isContextLost()) throw new Error('the graphics card stopped drawing, for example because its driver restarted');
  }

  // row draws boxes with text next to each other: [text, background, color, width].
  function row(boxes, x, y, tall, size, weight = 600) {
    context.font = `${weight} ${size}px ${FONT}`;
    context.textAlign = 'center';
    context.textBaseline = 'middle';
    const widths = boxes.map(([text, , , fixed]) => fixed || context.measureText(text).width + tall * 0.6);
    let left = x - widths.reduce((sum, value) => sum + value, 0) / 2;
    boxes.forEach(([text, background, color], i) => {
      context.fillStyle = background;
      context.fillRect(left, y, widths[i] + 0.5, tall);
      context.fillStyle = color;
      context.fillText(text, left + widths[i] / 2, y + tall / 2 + 1);
      left += widths[i];
    });
  }

  // drawDemos keeps to the right of the score.
  function drawDemos(demos) {
    context.font = `600 18px ${FONT}`;
    context.textAlign = 'left';
    context.textBaseline = 'middle';
    const verb = ' demolished ';
    const widest = (w / 2 - SCORE_WIDTH / 2 - 56 - context.measureText(verb).width) / 2;
    const name = (player) => shortenText(context, nameOf(player), widest);
    demos.forEach((demo, i) => {
      const parts = [[name(demo.attacker), demo.attackerTeam], [verb, null], [name(demo.victim), demo.victimTeam]];
      const widths = parts.map(([text]) => context.measureText(text).width);
      const wide = widths.reduce((sum, value) => sum + value, 20);
      const top = 20 + i * 34;
      let x = w - 20 - wide;
      context.fillStyle = '#14212b';
      context.fillRect(x, top, wide, 30);
      x += 10;
      parts.forEach(([text, team], k) => {
        context.fillStyle = team === 0 ? '#8fb8ff' : team === 1 ? '#ffac70' : '#ffffff';
        context.fillText(text, x, top + 16);
        x += widths[k];
      });
    });
  }

  function draw(state) {
    const camera = cameras.at('broadcast', state.time);
    const view = scene.render(state, camera);
    context.drawImage(sceneCanvas, 0, 0, w, h);
    check();
    tags.draw(state.time, placeCars(state.cars, view, camera, w, h));
    const { score, clock, goal, countdown } = state;
    const time = clock ? `${clock.overtime ? '+' : ''}${clockText(clock.seconds)}` : '';
    row([
      [String(score ? score.blue : 0), '#1f5fd0', '#ffffff', 76],
      ...(clock ? [[time, '#14212b', '#ffffff', SCORE_WIDTH - 2 * 76]] : []),
      [String(score ? score.orange : 0), '#c24e00', '#ffffff', 76],
    ], w / 2, 20, 44, 32, 700);
    if (countdown !== null) {
      context.font = `700 96px ${FONT}`;
      context.fillStyle = '#ffffff';
      context.fillText(countdown === 0 ? 'Go' : String(countdown), w / 2, 190);
    }
    drawDemos(state.demos);
    if (goal) row([['Goal', goal.team === 1 ? '#c24e00' : '#1f5fd0', '#ffffff'], [goal.name || TEAM_NAMES[goal.team], '#14212b', '#ffffff']], w / 2, h - 80, 52, 28);
    return canvas;
  }

  return { draw, check };
}

if (typeof document !== 'undefined' && document.getElementById('format')) {
  const read = (id) => JSON.parse(document.getElementById(id).textContent);
  const send = async (name, body) => {
    const response = await fetch(name, { method: 'POST', body });
    if (!response.ok) throw new Error('the pictures could not be saved');
  };
  (async () => encodeVideo(read('timeline'), read('format'), send))()
    .then(() => send('done'), (error) => send('error', String((error && error.message) || error)));
}
if (typeof module !== 'undefined') module.exports = { encodeVideo };
