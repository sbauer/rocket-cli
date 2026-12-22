'use strict';

// Cameras decide where the 3D view looks from. Except for the free camera, which
// the viewer moves, they depend only on the time.

const FOCUS_STEP = 50; // Milliseconds between the points of the broadcast camera's path.
const FOCUS_SPREAD = 9; // How much that path is smoothed, in steps.
const LOWEST_EYE = 40; // Above the ground.
const CALM_STEP = 15; // Milliseconds between the moments that players' cameras average.
const CALM_TIME = 255; // How far those are from the time of the picture.
const HALF_VIEW = (29 * Math.PI) / 180; // A bit less than what players' cameras see up and down.

// createCameras returns cameras with an eye, a target, a vertical field of view
// in degrees, and how many times their real size cars are drawn.
function createCameras(timeline) {
  const field = fieldOf(timeline.map) || STANDARD_FIELD;
  const balls = timeline.tracks.filter((track) => track.kind === 'ball').sort((a, b) => a.t[0] - b.t[0]);
  const cars = (timeline.players || []).map((_, player) =>
    timeline.tracks.filter((track) => track.player === player).sort((a, b) => a.t[0] - b.t[0]));
  const focus = focusPath(timeline, ballAt);
  const paths = new Map(); // Of the cars that a camera has followed.
  let last = null;
  let orbit = null; // How the viewer has moved the free camera.

  // With several balls, it is the newest one that is still there.
  function ballAt(time) {
    const track = balls.filter(({ t, end }) => t[0] <= time && time <= end).pop() || lastAt(balls, time, ({ t }) => t[0]) || balls[0];
    return track ? poseAt(track, Math.max(track.t[0], Math.min(track.end, time))).position : [0, 0, BALL_RADIUS];
  }

  function broadcast(time) {
    const [x, y, z] = focus(time);
    const along = Math.max(-1, Math.min(1, y / field.y)) * field.y;
    return {
      eye: [-field.x - 3300, along * 0.55, 3300],
      target: [x * 0.2 - 50, along * 0.72, z * 0.3 + 60],
      fov: 42, carScale: 1.4, near: 40, // Cars are hard to see from here.
    };
  }

  // pathOf returns a car's way at fixed moments, so that the choice of the side
  // for a half turn is the same in every picture.
  function pathOf(track) {
    if (paths.has(track)) return paths.get(track);
    const start = track.t[0] - CALM_TIME;
    const path = [];
    let last = null;
    for (let t = start; t <= track.end + MAX_ABSENCE + CALM_TIME; t += CALM_STEP) {
      const { position, rotation } = poseIn(track, t);
      // Twice the time, because games also correct positions by a bit.
      const jump = last && isJump(last.position, position, 2 * CALM_STEP);
      if (jump) last = null;
      // With the ball on the car, the camera looks where the car is going.
      const away = minus(ballAt(t), position);
      const ahead = 250 * Math.exp(-((Math.hypot(...away) / 150) ** 2));
      const { forward } = axes(rotation);
      const toBall = unit(away.map((value, i) => value + forward[i] * ahead));
      const flat = Math.hypot(toBall[0], toBall[1]);
      // Straight above or below the car, the ball gives no direction. Angles can
      // go past a half turn, so that the camera also turns and does not flip.
      let angle = last ? last.angle : Math.atan2(...heading(rotation).slice(0, 2).reverse());
      if (flat > 1e-6) {
        const next = Math.atan2(toBall[1], toBall[0]);
        angle = last ? angle + turnBetween(next - angle) : next;
      }
      const part = path.length ? path[path.length - 1].part + (jump ? 1 : 0) : 0;
      last = { t, position, toBall, flat, angle, part };
      path.push(last);
    }
    paths.set(track, path);
    return path;
  }

  function poseIn(track, time) {
    return poseAt(track, Math.max(track.t[0], Math.min(track.end, time)));
  }

  // behind returns the camera behind a player's car that looks at the ball, and
  // has both in the picture. It averages a short time around the moment, so that
  // it turns calmly.
  function behind(player, time) {
    const track = lastAt(cars[player], time, ({ t }) => t[0]);
    if (!track || time > track.end + MAX_ABSENCE) return broadcast(time);
    const path = pathOf(track);
    const now = poseIn(track, time).position;
    const before = Math.min(path.length - 2, Math.floor((time - path[0].t) / CALM_STEP));
    // Not across a jump, which can be between two of the moments.
    const away = (sample) => Math.hypot(...minus(sample.position, now));
    const { part } = path[away(path[before]) <= away(path[before + 1]) ? before : before + 1];
    const at = [0, 0, 0];
    const way = [0, 0, 0];
    let total = 0;
    let turned = 0;
    let turnedTotal = 0;
    const reach = Math.ceil(CALM_TIME / CALM_STEP);
    for (const sample of path.slice(Math.max(0, before - reach), before + reach + 2)) {
      const weight = 1 - Math.abs(sample.t - time) / CALM_TIME;
      if (weight <= 0 || sample.part !== part) continue;
      for (let i = 0; i < 3; i++) {
        at[i] += sample.position[i] * weight;
        way[i] += sample.toBall[i] * weight;
      }
      total += weight;
      // The steeper the way to the ball is, the less its direction says.
      turned += sample.angle * weight * (sample.flat + 0.01);
      turnedTotal += weight * (sample.flat + 0.01);
    }
    const [x, y, z] = at.map((value) => value / total);
    const [dx, dy] = [Math.cos(turned / turnedTotal), Math.sin(turned / turnedTotal)];
    const rise = Math.max(-0.2, Math.min(0.75, unit(way)[2]));
    const level = Math.sqrt(1 - rise * rise);
    const height = Math.max(45, z + 130 - rise * 190);
    // sight returns the lowest and highest angle to the car and the whole ball,
    // where they are now.
    const ball = ballAt(time);
    const ahead = (point) => (point[0] - x) * dx + (point[1] - y) * dy;
    const [carAhead, ballAhead] = [ahead(now), ahead(ball)];
    const sight = (back) => {
      const car = Math.atan2(now[2] - height, back + carAhead);
      const center = Math.atan2(ball[2] - height, back + ballAhead);
      const half = Math.asin(Math.min(1, BALL_RADIUS / Math.hypot(ball[2] - height, back + ballAhead)));
      return [Math.min(car, center - half), Math.max(car, center + half)];
    };
    const fits = ([low, high]) => high - low <= 2 * HALF_VIEW;
    let back = 330 * level;
    if (!fits(sight(back))) {
      // From further away the angle between them is smaller.
      let near = back;
      back = 6000;
      for (let i = 0; i < 20; i++) {
        const middle = (near + back) / 2;
        if (fits(sight(middle))) back = middle;
        else near = middle;
      }
    }
    const [low, high] = sight(back);
    const distance = back + 700 * level;
    const look = Math.max(high - HALF_VIEW, Math.min(low + HALF_VIEW, Math.atan2(z + 40 + rise * 420 - height, distance)));
    return {
      eye: [x - dx * back, y - dy * back, height],
      target: [x + dx * 700 * level, y + dy * 700 * level, height + Math.tan(look) * distance],
      fov: 66, carScale: 1, near: 15,
    };
  }

  function free() {
    const { target, turn, rise, away } = orbit;
    const flat = Math.cos(rise) * away;
    return {
      eye: [target[0] - Math.cos(turn) * flat, target[1] - Math.sin(turn) * flat, Math.max(LOWEST_EYE, target[2] + Math.sin(rise) * away)],
      target, fov: orbit.fov, near: 15,
      carScale: 1 + 0.4 * Math.max(0, Math.min(1, (away - 2000) / 6000)),
    };
  }

  // at returns the camera at a time. The choice is broadcast, free, or the number
  // of a player. The free camera starts where the one before it was.
  function at(choice, time) {
    if (choice !== 'free') orbit = null;
    else if (!orbit) release(time);
    last = choice === 'free' ? free() : choice === 'broadcast' ? broadcast(time) : behind(choice, time);
    return last;
  }

  function release(time) {
    const { eye, target, fov } = last || broadcast(time);
    const [x, y, z] = minus(target, eye);
    const away = Math.hypot(x, y, z);
    orbit = { target, away, fov, turn: Math.atan2(y, x), rise: Math.asin(-z / away) };
  }

  // turn and zoom move the free camera around what it looks at.
  function turn(right, down) {
    if (!orbit) return;
    orbit.turn += right;
    orbit.rise += down;
    stayAboveGround();
  }

  function zoom(factor) {
    if (!orbit) return;
    orbit.away = Math.max(300, Math.min(14000, orbit.away * factor));
    stayAboveGround();
  }

  // The camera can go down to the ground, also when it looks up from there. How
  // far down that is depends on the distance.
  function stayAboveGround() {
    const lowest = Math.asin(Math.max(-1, Math.min(1, (LOWEST_EYE - orbit.target[2]) / orbit.away)));
    orbit.rise = Math.max(-1.5, lowest, Math.min(1.5, orbit.rise));
  }

  return { at, turn, zoom };
}

// heading returns the level direction of a car. If its nose points up or down,
// its roof is behind it or in front of it.
function heading(rotation) {
  const { forward, up } = axes(rotation);
  if (Math.hypot(forward[0], forward[1]) > 0.1) return forward;
  return up.map((value) => -value * Math.sign(forward[2]));
}

// turnBetween returns the same angle between a half turn to the right and one to
// the left. Around a half turn it always chooses the same side.
function turnBetween(angle) {
  const limit = Math.PI + 0.01;
  return angle - 2 * Math.PI * Math.ceil((angle - limit) / (2 * Math.PI));
}

// focusPath returns the path of the ball for a whole match, smoothed in both
// directions so that the camera already moves to where the ball goes next. It
// does not smooth across kickoffs and other jumps.
function focusPath(timeline, ballAt) {
  const count = Math.ceil(timeline.duration / FOCUS_STEP) + 1;
  const cuts = new Set((timeline.cuts || []).map(({ t }) => Math.ceil(t / FOCUS_STEP)));
  const points = Array.from({ length: count }, (_, i) => ballAt(i * FOCUS_STEP));
  const part = [0]; // Points with the same number have no jump between them.
  for (let i = 1; i < count; i++) {
    part.push(part[i - 1] + (cuts.has(i) || isJump(points[i - 1], points[i], FOCUS_STEP) ? 1 : 0));
  }
  const reach = FOCUS_SPREAD * 3;
  const smooth = points.map((_, i) => {
    const sum = [0, 0, 0];
    let total = 0;
    for (let k = Math.max(0, i - reach); k <= Math.min(count - 1, i + reach); k++) {
      if (part[k] !== part[i]) continue;
      const weight = Math.exp(-0.5 * ((k - i) / FOCUS_SPREAD) ** 2);
      for (let axis = 0; axis < 3; axis++) sum[axis] += points[k][axis] * weight;
      total += weight;
    }
    return sum.map((value) => value / total);
  });
  return (time) => {
    const place = Math.max(0, Math.min(count - 1, time / FOCUS_STEP));
    const i = Math.floor(place);
    if (i + 1 >= count || part[i + 1] !== part[i]) return smooth[i];
    return smooth[i].map((value, axis) => value + (smooth[i + 1][axis] - value) * (place - i));
  };
}

if (typeof module !== 'undefined') module.exports = { createCameras };
