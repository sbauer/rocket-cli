'use strict';

// Playback turns a timeline into the state of the match at any time. It knows
// nothing about drawing. Times are in milliseconds.

// Actors that rest send no updates, so a longer gap after hardly any speed says
// little about when the next movement began. Some recordings also have long gaps
// while actors move.
const MAX_GAP = 300;
const REST_SPEED = 100;

// Nothing moves faster than this in Unreal units per second, so a longer step
// between samples is a jump and not a movement.
const MAX_SPEED = 8000;

// How long the page shows a demolition, the "go" of a kickoff, and a goal whose
// celebration was not recorded.
const DEMO_TIME = 4000;
const MAX_DEMOS = 4;
const GO_TIME = 900;
const GOAL_TIME = 3000;

// A goal is replayed from this long before it, but not from before the kickoff.
const LEAD_UP = 6000;

// The celebration of a goal ends at the next kickoff, which comes sooner than
// this. Some game modes play on after a goal instead.
const MAX_CELEBRATION = 12000;
const MIN_CELEBRATION = 500;

// Players without a car for longer than this have left. Respawns take 3 seconds.
const MAX_ABSENCE = 10000;

function createPlayback(timeline) {
  const { duration, tracks } = timeline;
  const listOf = (name) => timeline[name] || [];
  const goals = findCelebrations(listOf('goals'), listOf('cuts'), listOf('countdown'), listOf('phases'));
  const hasStats = listOf('stats').length > 0;

  const players = listOf('players').map(({ team }, player) => {
    const own = (list) => list.filter((entry) => entry.player === player);
    return {
      player,
      team,
      tracks: own(tracks).sort((a, b) => a.t[0] - b.t[0]),
      boost: own(listOf('boost')),
      stats: own(listOf('stats')),
    };
  });

  const demos = listOf('demos').map((demo) => {
    const track = trackAt(players[demo.victim], demo.t);
    return {
      ...demo,
      attackerTeam: teamAt(players[demo.attacker], demo.t),
      victimTeam: teamAt(players[demo.victim], demo.t),
      position: track && poseAt(track, Math.min(demo.t, track.end)).position,
    };
  });

  function isVisible(track, time) {
    return time >= track.t[0] && (time < track.end || (time === track.end && track.end === duration));
  }

  // playerAt returns null for someone who has not joined yet or has left.
  function playerAt(player, time) {
    const track = trackAt(player, time);
    if (!track || time > track.end + MAX_ABSENCE) return null;
    const driving = player.tracks.some((track) => isVisible(track, time));
    return {
      player: player.player,
      team: teamAt(player, time),
      driving,
      boost: driving ? boostAt(player.boost, time) : null,
      stats: hasStats ? lastAt(player.stats, time) || NO_STATS : null,
    };
  }

  function stateAt(time) {
    time = Math.max(0, Math.min(duration, time));
    const goal = lastAt(goals, time);
    const state = {
      time,
      score: lastAt(listOf('score'), time),
      clock: lastAt(listOf('clock'), time),
      countdown: countdownAt(listOf('countdown'), time),
      goal: goal && time < goal.until ? goal : null,
      demos: demos.filter((demo) => demo.t <= time && time < demo.t + DEMO_TIME).slice(-MAX_DEMOS),
      players: players.map((player) => playerAt(player, time)).filter((player) => player !== null),
      cars: [],
      balls: [],
    };
    for (const track of tracks) {
      if (!isVisible(track, time)) continue;
      const pose = poseAt(track, time);
      if (track.kind === 'car') {
        state.cars.push({ track, player: track.player, team: track.team, ...pose });
      } else {
        state.balls.push({ track, ...pose });
      }
    }
    return state;
  }

  return { duration, goals, stateAt };
}

const NO_STATS = { score: 0, goals: 0, assists: 0, saves: 0, shots: 0 };

// trackAt returns the newest track of a player that started by a time, or null.
function trackAt({ tracks }, time) {
  return lastAt(tracks, time, (track) => track.t[0]);
}

function teamAt(player, time) {
  const track = trackAt(player, time);
  return track && track.team !== null ? track.team : player.team;
}

// findCelebrations adds to each goal from when to replay it, until when to show
// it, and the time of the kickoff that a viewer can skip to, if there is one.
function findCelebrations(goals, cuts, countdown, phases) {
  const kickoffs = [
    ...cuts,
    ...countdown.filter(({ number }) => number > 0),
    ...phases.filter(({ name }) => name === 'Countdown'),
  ].map(({ t }) => t).sort((a, b) => a - b);
  let lastKickoff = 0;
  return goals.map((goal, i) => {
    const from = Math.max(0, lastKickoff, goal.t - LEAD_UP);
    const next = i + 1 < goals.length ? goals[i + 1].t : Infinity;
    const kickoff = kickoffs.find((t) => t >= goal.t + MIN_CELEBRATION);
    const celebrated = kickoff !== undefined && kickoff <= Math.min(next, goal.t + MAX_CELEBRATION) &&
      !cuts.some(({ t }) => t >= goal.t && t < kickoff);
    if (celebrated) lastKickoff = kickoff;
    return { ...goal, from, kickoff: celebrated ? kickoff : null, until: celebrated ? kickoff : Math.min(next, goal.t + GOAL_TIME) };
  });
}

// countdownAt returns the number before a kickoff, 0 when it starts, or null.
function countdownAt(countdown, time) {
  const entry = lastAt(countdown, time);
  if (!entry || time >= entry.t + (entry.number > 0 ? 1.5 * GO_TIME : GO_TIME)) return null;
  return entry.number;
}

// boostAt returns null if the amount is not known. While boosting, it changes
// gradually to the next amount.
function boostAt(changes, time) {
  const index = lastIndex(changes.length, (i) => changes[i].t <= time);
  if (index < 0) return null;
  const { t, amount, active } = changes[index];
  const next = changes[index + 1];
  if (!active || !next) return amount;
  return amount + ((next.amount - amount) * (time - t)) / (next.t - t);
}

// lastAt returns the entry that holds at a time from a list of changes, or null
// before the first one.
function lastAt(changes, time, timeOf = (change) => change.t) {
  const index = lastIndex(changes.length, (i) => timeOf(changes[i]) <= time);
  return index < 0 ? null : changes[index];
}

// lastIndex returns the last index that holds, given that all before it do.
function lastIndex(length, holds) {
  let low = 0;
  let high = length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (holds(middle)) low = middle + 1;
    else high = middle;
  }
  return low - 1;
}

// poseAt returns the position and rotation of a track, which passes through
// each of its samples.
function poseAt(track, time) {
  const times = track.t;
  const i = Math.max(0, lastIndex(times.length, (n) => times[n] <= time));
  const from = vectorAt(track.p, i);
  if (i === times.length - 1 || time <= times[i]) {
    return { position: from, rotation: rotationAt(track.q, i) };
  }

  const to = vectorAt(track.p, i + 1);
  const gap = times[i + 1] - times[i];
  if (isJump(from, to, gap)) return { position: from, rotation: rotationAt(track.q, i) };
  let velocity = vectorAt(track.v, i);
  let nextVelocity = vectorAt(track.v, i + 1);
  let progress = (time - times[i]) / gap;
  let position;
  if (gap > MAX_GAP) {
    const moving = length(velocity) >= REST_SPEED;
    const speed = Math.max(moving ? length(velocity) : 0, length(nextVelocity));
    const travel = speed > 0 ? (1000 * distance(from, to)) / speed : 0;
    if (travel === 0 || travel > 2 * gap) {
      // It did not move, or could not have made it in time, so how it got there
      // is unknown.
      progress = 0;
      position = from;
    } else if (moving) {
      // Without a limit, an actor that hardly gets anywhere would make a detour,
      // such as when the game freezes and the speeds on both sides are high.
      const limit = (3000 * distance(from, to)) / gap;
      velocity = shorten(velocity, limit);
      nextVelocity = shorten(nextVelocity, limit);
    } else {
      progress = Math.max(0, 1 - (times[i + 1] - time) / Math.min(gap, travel));
      position = from.map((value, axis) => value + (to[axis] - value) * progress);
    }
  }
  position = position || hermite(from, velocity, to, nextVelocity, gap / 1000, progress);
  return { position, rotation: slerp(rotationAt(track.q, i), rotationAt(track.q, i + 1), progress) };
}

function isJump(from, to, milliseconds) {
  return 1000 * distance(from, to) > MAX_SPEED * milliseconds;
}

function vectorAt(values, i) {
  return [values[i * 3], values[i * 3 + 1], values[i * 3 + 2]];
}

function rotationAt(values, i) {
  const rotation = [values[i * 4], values[i * 4 + 1], values[i * 4 + 2], values[i * 4 + 3]];
  const size = Math.hypot(...rotation);
  return size > 0 ? rotation.map((value) => value / size) : [0, 0, 0, 1];
}

function length(v) {
  return Math.hypot(v[0], v[1], v[2]);
}

function shorten(v, limit) {
  const factor = Math.min(1, limit / (length(v) || 1));
  return v.map((value) => value * factor);
}

function distance(a, b) {
  return Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
}

// hermite follows a cubic curve that matches the position and velocity at both
// ends. Velocities are per second, and s goes from 0 to 1.
function hermite(from, fromVelocity, to, toVelocity, seconds, s) {
  const s2 = s * s;
  const s3 = s2 * s;
  return from.map((value, axis) =>
    (2 * s3 - 3 * s2 + 1) * value + (3 * s2 - 2 * s3) * to[axis] +
    ((s3 - 2 * s2 + s) * fromVelocity[axis] + (s3 - s2) * toVelocity[axis]) * seconds);
}

// slerp turns from one rotation to another at a constant rate, the short way.
function slerp(from, to, s) {
  let dot = from.reduce((sum, value, i) => sum + value * to[i], 0);
  const sign = dot < 0 ? -1 : 1;
  dot *= sign;
  let a = 1 - s;
  let b = s;
  if (dot < 0.9995) {
    const angle = Math.acos(dot);
    a = Math.sin((1 - s) * angle) / Math.sin(angle);
    b = Math.sin(s * angle) / Math.sin(angle);
  }
  const mixed = from.map((value, i) => a * value + b * sign * to[i]);
  const size = Math.hypot(...mixed);
  return mixed.map((value) => value / size);
}

if (typeof module !== 'undefined') module.exports = { createPlayback, isJump, lastAt, poseAt };
