'use strict';

// Effects of the 3D view as glowing points: smoke from boosting cars, the trail
// of a fast ball, and sparks for goals and demolitions. Each point has a
// position, a color, how strongly it shows and a size, all in Unreal units.
// Colors can be brighter than 1, which makes them glow.

const TEAM_GLOW = { blue: [0.25, 0.55, 1], orange: [1, 0.45, 0.1], none: [0.8, 0.85, 0.9] };
const SPARK_WHITE = [4, 3.6, 3];

const SMOKE_STEP = 7;
const SMOKE_STEPS = 58;
const GLOW_TRAIL_STEP = 6; // At the top speed of a ball the glows still overlap.
const GLOW_TRAIL_STEPS = 60;
const TRAIL_SPEED = 1400; // Slower balls have no trail.

// smokePoints returns the smoke behind a car, where the car was when it came out,
// so that it stays in place. boosting tells whether the car boosted at a time.
function smokePoints({ track, team, player }, time, boosting) {
  const points = [];
  const glow = TEAM_GLOW[teamName(team)];
  const base = Math.floor(time / SMOKE_STEP) * SMOKE_STEP;
  for (let k = 0; k < SMOKE_STEPS; k++) {
    const t = base - k * SMOKE_STEP;
    if (t < track.t[0] || !boosting(player, t)) continue;
    const age = (time - t) / (SMOKE_STEPS * SMOKE_STEP);
    const { position, rotation } = poseAt(track, t);
    const { forward } = axes(rotation);
    const drift = (seededRandom(Math.round(t / SMOKE_STEP) * 31 + (player || 0) * 7)() - 0.5) * 30 * age;
    const mix = Math.min(1, age * 4);
    points.push({
      position: position.map((value, i) => value - forward[i] * (72 + age * 30) + drift),
      color: SPARK_WHITE.map((value, i) => (value + (glow[i] - value) * mix) * 1.4),
      alpha: (1 - age) ** 2 * 0.11,
      size: 26 + age * 70,
    });
  }
  return points;
}

// trailPoints returns the trail behind a ball, which is stronger the faster it is,
// back to where the ball last jumped.
function trailPoints({ track }, time) {
  const points = [];
  let after = poseAt(track, time).position;
  for (let k = 1; k < GLOW_TRAIL_STEPS; k++) {
    const t = time - k * GLOW_TRAIL_STEP;
    if (t < track.t[0]) break;
    const now = poseAt(track, t).position;
    const before = poseAt(track, t - GLOW_TRAIL_STEP).position;
    if (isJump(now, after, GLOW_TRAIL_STEP) || isJump(before, now, GLOW_TRAIL_STEP)) break;
    after = now;
    const speed = (Math.hypot(now[0] - before[0], now[1] - before[1], now[2] - before[2]) * 1000) / GLOW_TRAIL_STEP;
    const strength = Math.max(0, Math.min(1, (speed - TRAIL_SPEED) / 2200));
    if (strength <= 0) continue;
    const age = k / GLOW_TRAIL_STEPS;
    points.push({ position: now, color: [1.6, 1.9, 2.4], alpha: strength * (1 - age) * 0.22, size: 110 * (1 - age * 0.55) });
  }
  return points;
}

// burstPoints returns sparks that fly out from a place for a time, and fall.
function burstPoints(at, elapsed, lasts, reach, color, count, seed) {
  if (elapsed < 0 || elapsed > lasts) return [];
  const s = elapsed / lasts;
  const random = seededRandom(seed);
  const points = [];
  for (let i = 0; i < count; i++) {
    const z = random() * 2 - 1;
    const turn = random() * Math.PI * 2;
    const out = reach * (0.4 + random() * 0.6) * (1 - (1 - s) ** 3);
    const flat = Math.sqrt(1 - z * z);
    points.push({
      position: [at[0] + Math.cos(turn) * flat * out, at[1] + Math.sin(turn) * flat * out, Math.max(10, at[2] + Math.abs(z) * out * 0.8 - s * s * 300)],
      color: i % 5 ? color : SPARK_WHITE,
      alpha: (1 - s) ** 2 * 0.7,
      size: 14 + 30 * (1 - s) * (0.5 + random()),
    });
  }
  return points;
}

function demoSparks(demo, time) {
  return demo.position ? burstPoints(demo.position, time - demo.t, 1100, 520, [3, 1.4, 0.4], 260, Math.round(demo.t)) : [];
}

function goalSparks(goal, at, time) {
  const color = TEAM_GLOW[teamName(goal.team)].map((value) => value * 2.2);
  return burstPoints(at, time - goal.t, 2400, 1800, color, 900, Math.round(goal.t));
}

if (typeof module !== 'undefined') {
  module.exports = { TEAM_GLOW, TRAIL_SPEED, burstPoints, demoSparks, goalSparks, smokePoints, trailPoints };
}
