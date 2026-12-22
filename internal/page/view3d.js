'use strict';

// PROTOTYPE. The 3D view chooses the camera and draws name tags on top of the
// scene. Except for a camera that the viewer moves, a picture depends only on
// the state and its size, never on the pictures before it.

const FOCUS_STEP = 50;
const FOCUS_SPREAD = 9; // How much the broadcast camera's path is smoothed, in steps.

function createView3d(canvas, overlay, timeline) {
  const scene = createScene(canvas, timeline);
  if (!scene) return null;
  const { field } = scene;
  const context = overlay.getContext('2d');
  const focus = focusPath(timeline);
  const tracks = (timeline.players || []).map((_, player) =>
    timeline.tracks.filter((track) => track.player === player).sort((a, b) => a.t[0] - b.t[0]));
  const goalY = field.goal ? field.goal.y : field.y;
  let camera = 'broadcast'; // Or 'free', or the number of a player.
  let orbit = null; // The camera that the viewer moves.
  let last = null;
  let width = 0;
  let height = 0;

  function broadcastCamera(time) {
    const [x, y, z] = focus(time);
    const near = Math.max(-1, Math.min(1, y / field.y));
    return {
      eye: [-field.x - 3300, near * field.y * 0.55, 3300],
      target: [x * 0.2 - 50, near * field.y * 0.72, z * 0.3 + 60],
      fov: 42, carScale: 1.4, ballScale: 1, // Cars are hard to see from here.
    };
  }

  // The camera is behind a player's car, looking at the ball. It averages a short
  // time around the moment, so that it turns calmly.
  function playerCamera(player, time) {
    const track = lastAt(tracks[player], time, ({ t }) => t[0]);
    if (!track || time > track.end + MAX_ABSENCE) return broadcastCamera(time);
    const sum = [0, 0, 0];
    const way = [0, 0, 0];
    let total = 0;
    for (const direction of [-1, 1]) {
      let previous = null;
      for (let step = direction < 0 ? 0 : 1; step <= 8; step++) {
        const at = Math.max(track.t[0], Math.min(track.end, time + direction * step * 30));
        const { position } = poseAt(track, at);
        if (previous && isJump(position, previous, 30)) break;
        previous = position;
        const weight = 1 - step / 9;
        const toBall = unit(minus(focus.ball(time + direction * step * 30), position));
        for (let i = 0; i < 3; i++) {
          sum[i] += position[i] * weight;
          way[i] += toBall[i] * weight;
        }
        total += weight;
      }
    }
    const car = sum.map((v) => v / total);
    const flat = unit([way[0], way[1], 0]);
    const rise = Math.max(-0.2, Math.min(0.75, unit(way)[2]));
    const level = Math.sqrt(1 - rise * rise);
    const eye = [car[0] - flat[0] * 330 * level, car[1] - flat[1] * 330 * level, Math.max(45, car[2] + 130 - rise * 190)];
    const target = [car[0] + flat[0] * 700 * level, car[1] + flat[1] * 700 * level, car[2] + 40 + rise * 420];
    return { eye, target, fov: 66, carScale: 1, ballScale: 1, near: 15 };
  }

  function orbitCamera() {
    const { target, turn, rise, away } = orbit;
    const eye = [target[0] - Math.cos(turn) * Math.cos(rise) * away, target[1] - Math.sin(turn) * Math.cos(rise) * away, target[2] + Math.sin(rise) * away];
    return { eye: [eye[0], eye[1], Math.max(40, eye[2])], target, fov: 40, carScale: 1.3, ballScale: 1.1, near: 20 };
  }

  function cameraAt(time) {
    if (camera === 'broadcast') return broadcastCamera(time);
    return camera === 'free' ? orbitCamera() : playerCamera(camera, time);
  }

  // free starts to move the camera from where it is.
  function free() {
    if (camera === 'free' && orbit) return;
    const { eye, target } = last || broadcastCamera(0);
    const back = minus(target, eye);
    const away = Math.hypot(...back);
    orbit = { target, away, turn: Math.atan2(back[1], back[0]), rise: Math.asin(-back[2] / away) };
    camera = 'free';
  }

  function turn(dx, dy) {
    free();
    orbit.turn += dx * 0.005;
    orbit.rise = Math.max(0.03, Math.min(1.5, orbit.rise + dy * 0.005));
  }

  function zoom(factor) {
    free();
    orbit.away = Math.max(300, Math.min(14000, orbit.away * factor));
  }

  // resize takes the size in points and how many pixels a point has.
  function resize(nextWidth, nextHeight, sceneRatio, textRatio) {
    width = nextWidth;
    height = nextHeight;
    scene.resize(Math.max(1, Math.round(width * sceneRatio)), Math.max(1, Math.round(height * sceneRatio)));
    overlay.width = Math.round(width * textRatio);
    overlay.height = Math.round(height * textRatio);
    context.setTransform(textRatio, 0, 0, textRatio, 0, 0);
  }

  function render(state) {
    if (!width || !height) return;
    last = cameraAt(state.time);
    const view = scene.render(state, last);
    context.clearRect(0, 0, width, height);
    drawNames(state, view);
  }

  function drawNames(state, view) {
    const size = width < 600 ? 11 : 14;
    const tall = size + 6;
    context.font = `600 ${size}px ${FONT}`;
    context.textAlign = 'center';
    context.textBaseline = 'middle';
    const tags = [];
    for (const car of state.cars) {
      if (car.player === null || car.player === camera) continue;
      const at = project(view, raise(car.position, 62 * last.carScale), width, height);
      if (!at || at.x < 0 || at.x > width || at.y < 0 || at.y > height) continue;
      const text = shortName(timeline.players[car.player].name);
      const wide = context.measureText(text).width + 12;
      const y = Math.max(tall / 2 + 2, at.y - tall / 2 - 5);
      tags.push({ car, text, width: wide, x: Math.max(wide / 2 + 2, Math.min(width - wide / 2 - 2, at.x)), y, below: at.y + tall * 2, depth: at.depth });
    }
    tags.sort((a, b) => a.depth - b.depth || a.car.player - b.car.player);
    placeTags(tags, tall + 2, tall / 2 + 2);
    for (const tag of tags.reverse()) {
      context.fillStyle = COLORS[`${teamName(tag.car.team)}Tag`];
      context.fillRect(tag.x - tag.width / 2, tag.target - tall / 2, tag.width, tall);
      context.fillStyle = '#ffffff';
      context.fillText(tag.text, tag.x, tag.target + 0.5);
    }
  }

  return {
    render, resize, turn, zoom,
    setQuality: scene.setQuality,
    get camera() { return camera; },
    set camera(next) {
      if (next === 'free') free();
      else camera = next;
    },
  };
}

function shortName(name) {
  const letters = Array.from(name);
  return letters.length > 16 ? `${letters.slice(0, 15).join('').trimEnd()}…` : name;
}

// focusPath returns the smoothed path of the ball for a whole match, which stops
// at kickoffs. Knowing what comes next, a camera can already move there.
function focusPath(timeline) {
  const balls = timeline.tracks.filter((track) => track.kind === 'ball').sort((a, b) => a.t[0] - b.t[0]);
  const ball = (time) => {
    const track = lastAt(balls, time, ({ t }) => t[0]) || balls[0];
    return track ? poseAt(track, Math.max(track.t[0], Math.min(track.end, time))).position : [0, 0, BALL_RADIUS];
  };
  const count = Math.ceil(timeline.duration / FOCUS_STEP) + 1;
  const cuts = new Set((timeline.cuts || []).map(({ t }) => Math.ceil(t / FOCUS_STEP)));
  const raw = Array.from({ length: count }, (_, i) => ball(i * FOCUS_STEP));
  const part = [0]; // Steps with the same number have no jump between them.
  for (let i = 1; i < count; i++) {
    part.push(part[i - 1] + (cuts.has(i) || isJump(raw[i - 1], raw[i], FOCUS_STEP) ? 1 : 0));
  }
  const reach = FOCUS_SPREAD * 3;
  const weights = Array.from({ length: reach + 1 }, (_, i) => Math.exp(-0.5 * (i / FOCUS_SPREAD) ** 2));
  const smooth = raw.map((_, i) => {
    const sum = [0, 0, 0];
    let total = 0;
    for (let k = Math.max(0, i - reach); k <= Math.min(count - 1, i + reach); k++) {
      if (part[k] !== part[i]) continue;
      const weight = weights[Math.abs(k - i)];
      for (let axis = 0; axis < 3; axis++) sum[axis] += raw[k][axis] * weight;
      total += weight;
    }
    return sum.map((v) => v / total);
  });
  const at = (time) => {
    const place = Math.max(0, Math.min(count - 1, time / FOCUS_STEP));
    const i = Math.min(count - 1, Math.floor(place));
    if (i + 1 >= count || part[i + 1] !== part[i]) return smooth[i];
    return smooth[i].map((v, axis) => v + (smooth[i + 1][axis] - v) * (place - i));
  };
  at.ball = ball;
  return at;
}

// createAutoQuality finds the best quality that the computer draws smoothly. It
// takes the time between pictures and returns another quality to use, or null.
function createAutoQuality(start = 'high') {
  const names = Object.keys(QUALITIES);
  let level = names.indexOf(start);
  let limit = names.length - 1; // The best quality that was not too slow.
  let gaps = [];
  let waiting = 10; // The first pictures after a change are slower.
  return {
    get name() { return names[level]; },
    add(gap) {
      if (waiting > 0) {
        waiting--;
        return null;
      }
      gaps.push(gap);
      if (gaps.length < 40) return null;
      const typical = gaps.sort((a, b) => a - b)[Math.floor(gaps.length * 0.7)];
      gaps = [];
      if (typical > 21 && level > 0) {
        level--;
        limit = level;
      } else if (typical < 18 && level < limit) {
        level++;
      } else {
        return null;
      }
      waiting = 10;
      return names[level];
    },
  };
}
