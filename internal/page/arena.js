'use strict';

// The arena of the 3D view as plain numbers: the shape of the field, its ramps,
// walls, goals and stands, where spectators and floodlights are, and the boost
// pads. scene3d.js turns these into meshes. Everything is in Unreal units, with
// X across the field, Y along it and Z up. CEILING is in renderer.js.

const GOAL_HEIGHT = 643;
const RAMP = 256; // The radius of the curve between floor and wall.
const POST_RADIUS = 16;

// Boost pads of the standard field, with whether they are big.
const BOOST_PADS = [
  ...[[3584, 0], [-3584, 0], [3072, 4096], [-3072, 4096], [3072, -4096], [-3072, -4096]].map(([x, y]) => [x, y, true]),
  ...[[0, -4240], [-1792, -4184], [1792, -4184], [-940, -3308], [940, -3308], [0, -2816], [-3584, -2484], [3584, -2484],
    [-1788, -2300], [1788, -2300], [-2048, -1036], [0, -1024], [2048, -1036], [-1024, 0], [1024, 0], [-2048, 1036],
    [0, 1024], [2048, 1036], [-1788, 2300], [1788, 2300], [-3584, 2484], [3584, 2484], [0, 2816], [-940, 3310],
    [940, 3308], [0, 4240], [-1792, 4184], [1792, 4184]].map(([x, y]) => [x, y, false]),
];

// MAX_PAD_ERROR is how far the timeline's estimate of where a pad is can be
// from the pad. Estimates are within about 300 units, and pads at least 1000
// apart.
const MAX_PAD_ERROR = 600;

// padChanges returns when each pad of BOOST_PADS is taken and comes back. The
// timeline estimates where its pads are, from the cars that took them, so the
// closest pairs of its pads and BOOST_PADS are matched first.
function padChanges(timeline) {
  const pairs = [];
  (timeline.pads || []).forEach(({ p }, pad) => BOOST_PADS.forEach(([x, y], index) => {
    const distance = Math.hypot(p[0] - x, p[1] - y);
    if (distance <= MAX_PAD_ERROR) pairs.push({ distance, pad, index });
  }));
  pairs.sort((a, b) => a.distance - b.distance);
  const matched = new Map();
  const used = new Set();
  for (const { pad, index } of pairs) {
    if (matched.has(pad) || used.has(index)) continue;
    matched.set(pad, index);
    used.add(index);
  }
  const changes = BOOST_PADS.map(() => []);
  for (const pickup of timeline.pickups || []) {
    if (matched.has(pickup.pad)) changes[matched.get(pickup.pad)].push(pickup);
  }
  return changes;
}

// fieldCorners returns the corners of the floor, in order around it.
function fieldCorners({ x, y, corner }) {
  return [[x - corner, -y], [x, corner - y], [x, y - corner], [x - corner, y],
    [corner - x, y], [-x, y - corner], [-x, corner - y], [corner - x, -y]];
}

// arenaEdges returns the sides of the field, split where the goals are. Each end
// has the direction into the field, made longer at corners so that a point d
// along it is d away from both sides.
function arenaEdges(field) {
  const points = fieldCorners(field);
  const inward = points.map((a, i) => {
    const b = points[(i + 1) % points.length];
    const size = Math.hypot(b[0] - a[0], b[1] - a[1]);
    let n = [(a[1] - b[1]) / size, (b[0] - a[0]) / size];
    if (n[0] * (a[0] + b[0]) + n[1] * (a[1] + b[1]) > 0) n = [-n[0], -n[1]];
    return n;
  });
  const miter = (i) => {
    const a = inward[(i + points.length - 1) % points.length];
    const b = inward[i];
    const scale = 1 + a[0] * b[0] + a[1] * b[1];
    return [(a[0] + b[0]) / scale, (a[1] + b[1]) / scale];
  };
  const edges = [];
  points.forEach((a, i) => {
    const j = (i + 1) % points.length;
    const b = points[j];
    const start = { at: a, offset: miter(i) };
    const end = { at: b, offset: miter(j) };
    const back = Math.abs(a[1]) === field.y && a[1] === b[1];
    if (back && field.goal) {
      const side = Math.sign(b[0] - a[0]);
      const post = (x) => ({ at: [x, a[1]], offset: inward[i] });
      const team = a[1] < 0 ? 'blue' : 'orange';
      edges.push({ from: start, to: post(-side * field.goal.x), goal: false, team });
      edges.push({ from: post(-side * field.goal.x), to: post(side * field.goal.x), goal: true, team });
      edges.push({ from: post(side * field.goal.x), to: end, goal: false, team });
    } else {
      edges.push({ from: start, to: end, goal: false, team: null });
    }
  });
  return edges;
}

// arenaSweep makes a surface along edges from a profile of [into the field, up]
// points, which goes from the field outwards or up. The front of each triangle
// faces the field. It returns positions, normals and the corners of triangles.
function arenaSweep(edges, profileOf) {
  const mesh = { positions: [], normals: [], index: [] };
  for (const edge of edges) {
    const profile = profileOf(edge);
    if (!profile) continue;
    const first = mesh.positions.length / 3;
    const n = profile.length;
    // The normal of each piece of the profile, turned a quarter from its way.
    const pieces = profile.slice(1).map(([d, z], k) => {
      const [dd, dz] = [d - profile[k][0], z - profile[k][1]];
      const size = Math.hypot(dd, dz) || 1;
      return [dz / size, -dd / size];
    });
    // Each side is flat, so its normals are square to it, also at corners.
    const [a, b] = [edge.from.at, edge.to.at];
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    let inward = [(a[1] - b[1]) / length, (b[0] - a[0]) / length];
    if (inward[0] * edge.from.offset[0] + inward[1] * edge.from.offset[1] < 0) inward = [-inward[0], -inward[1]];
    for (const end of [edge.from, edge.to]) {
      profile.forEach(([d, z], k) => {
        mesh.positions.push(end.at[0] + end.offset[0] * d, end.at[1] + end.offset[1] * d, z);
        // Smooth along curves, but sharp at steps.
        const [a, b] = [pieces[Math.max(0, k - 1)], pieces[Math.min(pieces.length - 1, k)]];
        const smooth = a[0] * b[0] + a[1] * b[1] > 0.7;
        const [nd, nz] = smooth ? [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2] : (k === 0 ? b : a);
        const length = Math.hypot(nd, nz) || 1;
        mesh.normals.push((inward[0] * nd) / length, (inward[1] * nd) / length, nz / length);
      });
    }
    for (let k = 0; k < n - 1; k++) {
      for (const triangle of [[k, k + 1, n + k], [k + 1, n + k + 1, n + k]]) {
        mesh.index.push(...faceForward(mesh, triangle.map((corner) => first + corner)));
      }
    }
  }
  return mesh;
}

// faceForward orders the corners of a triangle so that its front is on the side
// of its normals.
function faceForward({ positions, normals }, [a, b, c]) {
  const at = (i) => positions.slice(i * 3, i * 3 + 3);
  const [pa, pb, pc] = [at(a), at(b), at(c)];
  const u = [pb[0] - pa[0], pb[1] - pa[1], pb[2] - pa[2]];
  const v = [pc[0] - pa[0], pc[1] - pa[1], pc[2] - pa[2]];
  const face = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
  let facing = 0;
  for (const i of [a, b, c]) facing += face[0] * normals[i * 3] + face[1] * normals[i * 3 + 1] + face[2] * normals[i * 3 + 2];
  return facing >= 0 ? [a, b, c] : [a, c, b];
}

// The profiles of the arena.

function rampProfile() {
  const profile = [];
  for (let k = 0; k <= 10; k++) {
    const a = (k / 10) * (Math.PI / 2);
    profile.push([RAMP - RAMP * Math.sin(a), RAMP - RAMP * Math.cos(a)]);
  }
  return profile;
}

// wallProfile starts above the goal where there is one.
function wallProfile(edge) {
  return edge.goal ? [[0, GOAL_HEIGHT + 2 * POST_RADIUS], [0, CEILING]] : [[0, RAMP], [0, CEILING]];
}

// standSteps returns how far out and high the stands are, and where rows of
// spectators are.
function standSteps(field) {
  const start = field.goal ? field.goal.y - field.y + 250 : 300;
  const profile = [[-start, 0], [-start, 700]];
  const rows = [];
  for (let k = 0; k < 28; k++) {
    const d = -start - 60 - k * 160;
    const z = 700 + k * 92;
    profile.push([d, z], [d - 160, z]);
    rows.push([d - 80, z]);
  }
  const [backD, backZ] = profile[profile.length - 1];
  profile.push([backD, backZ + 900], [backD + 1300, backZ + 1300]);
  return { profile, rows, lip: [backD + 1380, backZ + 1180] };
}

// alongEdges returns points at a distance d from the field along every edge, about
// every step apart. pick decides which to keep.
function alongEdges(edges, d, step, pick = () => true) {
  const points = [];
  for (const edge of edges) {
    const a = [edge.from.at[0] + edge.from.offset[0] * d, edge.from.at[1] + edge.from.offset[1] * d];
    const b = [edge.to.at[0] + edge.to.offset[0] * d, edge.to.at[1] + edge.to.offset[1] * d];
    const count = Math.max(1, Math.floor(Math.hypot(b[0] - a[0], b[1] - a[1]) / step));
    for (let i = 0; i < count; i++) {
      const s = (i + 0.5) / count;
      if (pick()) points.push([a[0] + (b[0] - a[0]) * s, a[1] + (b[1] - a[1]) * s]);
    }
  }
  return points;
}

// crowdSpots returns where spectators stand, with a number from 0 to 1 for each.
function crowdSpots(field) {
  const random = seededRandom(11);
  const edges = arenaEdges(field).map((edge) => ({ ...edge, goal: false }));
  const spots = [];
  for (const [d, z] of standSteps(field).rows) {
    for (const [x, y] of alongEdges(edges, d, 95, () => random() >= 0.12)) spots.push([x, y, z, random()]);
  }
  return spots;
}

function floodlightSpots(field) {
  const { lip } = standSteps(field);
  return alongEdges(arenaEdges(field), lip[0], 420).map(([x, y]) => [x, y, lip[1]]);
}

// goalFrame returns the posts and crossbar of a goal as [from, to] lines with a
// radius of POST_RADIUS, all outside the space that the ball goes through.
function goalFrame(field, side) {
  const { x } = field.goal;
  const y = side * (field.y + POST_RADIUS);
  const outside = x + POST_RADIUS;
  const top = GOAL_HEIGHT + POST_RADIUS;
  return [
    [[-outside, y, 0], [-outside, y, top]],
    [[outside, y, 0], [outside, y, top]],
    [[-outside, y, top], [outside, y, top]],
  ];
}

// goalNets returns the back, top and sides of a goal as rectangles: a center,
// a width and a height, and the direction it faces.
function goalNets(field, side) {
  const { x, y: back } = field.goal;
  const front = side * field.y;
  const length = back - field.y;
  const middle = side * (field.y + back) / 2;
  return [
    { center: [0, side * back, GOAL_HEIGHT / 2], size: [2 * x, GOAL_HEIGHT], facing: [0, -side, 0] },
    { center: [0, middle, GOAL_HEIGHT], size: [2 * x, length], facing: [0, 0, -1] },
    { center: [-x, middle, GOAL_HEIGHT / 2], size: [length, GOAL_HEIGHT], facing: [1, 0, 0] },
    { center: [x, middle, GOAL_HEIGHT / 2], size: [length, GOAL_HEIGHT], facing: [-1, 0, 0] },
    { center: [0, (front + side * back) / 2, 1], size: [2 * x, length], facing: [0, 0, 1], floor: true },
  ];
}

// seenFromBehind returns whether an eye in or behind the stands is further out
// than a point of them. Such points are left out, so that the free camera sees
// the field from there.
function seenFromBehind(field, eye, point) {
  return behindStands(field, eye) && (eye[0] - point[0]) * point[0] + (eye[1] - point[1]) * point[1] > 0;
}

// behindStands returns whether an eye is behind the front of the stands and below
// their steps, or further out than their back.
function behindStands(field, [x, y, z]) {
  const corners = fieldCorners(field);
  // How far the eye is out from the nearest side, which is the largest distance
  // past one of them.
  const out = Math.max(...corners.map((a, i) => {
    const b = corners[(i + 1) % corners.length];
    const size = Math.hypot(b[0] - a[0], b[1] - a[1]);
    let n = [(b[1] - a[1]) / size, (a[0] - b[0]) / size];
    if (n[0] * (a[0] + b[0]) + n[1] * (a[1] + b[1]) < 0) n = [-n[0], -n[1]];
    return (x - a[0]) * n[0] + (y - a[1]) * n[1];
  }));
  const { profile } = standSteps(field);
  const depth = -Math.min(...profile.map(([d]) => d));
  if (out > depth) return true;
  const below = profile.filter(([d]) => -d <= out);
  return below.length > 0 && z < Math.max(...below.map(([, height]) => height));
}

// hoopRim returns the ring at an end of a Hoops field: the middle of the ring,
// the radius to the middle of its tube, and the radius of the tube.
function hoopRim(field, side) {
  return { center: [0, side * field.rim.y, 365], radius: field.rim.radius, thickness: 26 };
}

// seededRandom returns the same numbers between 0 and 1 for the same seed.
function seededRandom(seed) {
  let s = (seed >>> 0) || 1;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return (s >>> 0) / 4294967296;
  };
}

if (typeof module !== 'undefined') {
  module.exports = {
    BOOST_PADS, GOAL_HEIGHT, POST_RADIUS, RAMP, arenaEdges, arenaSweep, behindStands, crowdSpots, fieldCorners, floodlightSpots,
    goalFrame, goalNets, hoopRim, padChanges, rampProfile, seededRandom, seenFromBehind, standSteps, wallProfile,
  };
}
