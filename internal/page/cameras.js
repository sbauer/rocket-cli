'use strict';

// Cameras decide where the 3D view looks from. Except for the free camera, which
// the viewer moves, they depend only on the time.

const FOCUS_STEP = 50; // Milliseconds between the points of the broadcast camera's path.
const FOCUS_SPREAD = 9; // How much that path is smoothed, in steps.
const LOWEST_EYE = 40; // Above the ground.
const CALM_STEP = 15; // Milliseconds between the moments that players' cameras average.
const CALM_STEPS = 16; // How many of them, before and after.
const HALF_VIEW = (29 * Math.PI) / 180; // A bit less than what players' cameras see up and down.

// createCameras returns cameras with an eye, a target, a vertical field of view
// in degrees, and how many times their real size cars are drawn.
function createCameras(timeline) {
  const field = fieldOf(timeline.map) || STANDARD_FIELD;
  const balls = timeline.tracks.filter((track) => track.kind === 'ball').sort((a, b) => a.t[0] - b.t[0]);
  const cars = (timeline.players || []).map((_, player) =>
    timeline.tracks.filter((track) => track.player === player).sort((a, b) => a.t[0] - b.t[0]));
  const focus = focusPath(timeline, ballAt);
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

  // behind returns the camera behind a player's car that looks at the ball, and
  // has both in the picture. It averages a short time around the moment, so that
  // it turns calmly.
  function behind(player, time) {
    const track = lastAt(cars[player], time, ({ t }) => t[0]);
    if (!track || time > track.end + MAX_ABSENCE) return broadcast(time);
    const at = [0, 0, 0];
    const way = [0, 0, 0];
    const ball = [0, 0, 0];
    let total = 0;
    const poseOf = (moment) => poseAt(track, Math.max(track.t[0], Math.min(track.end, moment)));
    // The camera also turns, and does not flip, when the ball passes right over
    // the car. So this averages angles, which can go past a half turn.
    let start = 0;
    let turned = 0;
    let turnedTotal = 0;
    for (const direction of [-1, 1]) {
      let previous = poseOf(time).position; // Not across a jump, in either direction.
      let angle = start;
      for (let step = direction < 0 ? 0 : 1; step <= CALM_STEPS; step++) {
        const moment = time + direction * step * CALM_STEP;
        const { position, rotation } = poseOf(moment);
        if (isJump(position, previous, CALM_STEP)) break;
        previous = position;
        const weight = 1 - step / (CALM_STEPS + 1);
        // With the ball on the car, the camera looks where the car is going.
        const ballNow = ballAt(moment);
        const away = minus(ballNow, position);
        const ahead = 250 * Math.exp(-((Math.hypot(...away) / 150) ** 2));
        const { forward } = axes(rotation);
        const toBall = unit(away.map((value, i) => value + forward[i] * ahead));
        for (let i = 0; i < 3; i++) {
          at[i] += position[i] * weight;
          way[i] += toBall[i] * weight;
          ball[i] += ballNow[i] * weight;
        }
        total += weight;
        // The steeper the way to the ball is, the less its direction says.
        const flat = Math.hypot(toBall[0], toBall[1]);
        const [x, y] = flat > 1e-6 ? toBall : heading(rotation);
        const next = Math.atan2(y, x);
        if (step === 0) {
          start = next;
          angle = next;
        } else {
          angle += direction * turnBetween(direction * (next - angle));
        }
        turned += angle * weight * (flat + 0.01);
        turnedTotal += weight * (flat + 0.01);
      }
    }
    const [x, y, z] = at.map((value) => value / total);
    const [dx, dy] = [Math.cos(turned / turnedTotal), Math.sin(turned / turnedTotal)];
    const rise = Math.max(-0.2, Math.min(0.75, unit(way)[2]));
    const level = Math.sqrt(1 - rise * rise);
    const height = Math.max(45, z + 130 - rise * 190);
    const [ballX, ballY, ballZ] = ball.map((value) => value / total);
    const ahead = (ballX - x) * dx + (ballY - y) * dy;
    // sight returns the lowest and highest angle to the car and the whole ball.
    const sight = (back) => {
      const car = Math.atan2(z - height, back);
      const center = Math.atan2(ballZ - height, back + ahead);
      const half = Math.asin(Math.min(1, BALL_RADIUS / Math.hypot(ballZ - height, back + ahead)));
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
    const reach = back + 700 * level;
    const look = Math.max(high - HALF_VIEW, Math.min(low + HALF_VIEW, Math.atan2(z + 40 + rise * 420 - height, reach)));
    return {
      eye: [x - dx * back, y - dy * back, height],
      target: [x + dx * 700 * level, y + dy * 700 * level, height + Math.tan(look) * reach],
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
