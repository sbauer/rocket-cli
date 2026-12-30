'use strict';

// What the 3D view needs besides the scene that scene3d.js draws: its qualities,
// the shape of a car, and where a point is in a picture of a camera. X is across
// the field, Y along it and Z up, in Unreal units, which are left-handed.

// The scale is how many pixels are drawn for each pixel of the screen, shadow is
// the size of the shadow map, and samples smooth the edges.
const QUALITIES = {
  low: { scale: 0.5, shadow: 0, samples: 0, crowd: 0 },
  medium: { scale: 0.75, shadow: 1024, samples: 2, crowd: 1 },
  high: { scale: 1, shadow: 2048, samples: 4, crowd: 1 },
  ultra: { scale: 1.5, shadow: 4096, samples: 4, crowd: 1 },
};

const WHEEL_HEIGHT = 17; // From the ground to the middle of a parked car.

// The car, as triangles of corners: a position, a normal, and a color with how
// much of it is the team's.
function triangle(out, a, b, c, inside, paint, paints) {
  let normal = unit(cross(minus(b, a), minus(c, a)));
  if (inside && dot(normal, minus(a, inside)) < 0) normal = normal.map((v) => -v);
  [a, b, c].forEach((p, i) => out.push(...p, ...normal, ...(paints ? paints[i] : paint)));
}

function quad(out, [a, b, c, d], inside, paint, paints) {
  triangle(out, a, b, c, inside, paint, paints && [paints[0], paints[1], paints[2]]);
  triangle(out, a, c, d, inside, paint, paints && [paints[0], paints[2], paints[3]]);
}

function box(out, [x0, y0, z0], [x1, y1, z1], paint) {
  loft(out, [[x0, y0, y1, z0, z1], [x1, y0, y1, z0, z1]], paint);
}

// loft joins rectangles along X: [x, y from, y to, z from, z to].
function loft(out, stations, paint) {
  const corners = ([x, y0, y1, z0, z1]) => [[x, y0, z0], [x, y1, z0], [x, y1, z1], [x, y0, z1]];
  const middle = stations[0].map((_, i) => stations.reduce((sum, s) => sum + s[i], 0) / stations.length);
  const inside = [middle[0], (middle[1] + middle[2]) / 2, (middle[3] + middle[4]) / 2];
  for (let i = 1; i < stations.length; i++) {
    const [a, b] = [corners(stations[i - 1]), corners(stations[i])];
    for (let k = 0; k < 4; k++) quad(out, [a[k], a[(k + 1) % 4], b[(k + 1) % 4], b[k]], inside, paint);
  }
  quad(out, corners(stations[0]), inside, paint);
  quad(out, corners(stations[stations.length - 1]), inside, paint);
}

function carMesh() {
  const out = [];
  const body = [0, 0, 0, 1];
  const trim = [0.09, 0.11, 0.14, 0];
  loft(out, [[-60, -35, 35, -5, 11], [-48, -39, 39, -11, 14], [8, -39, 39, -12, 12], [42, -36, 36, -12, 4], [61, -28, 28, -10, -3]], body);
  loft(out, [[-58, -30, 30, -13, -6], [54, -32, 32, -14, -9]], trim);
  loft(out, [[-44, -27, 27, 12, 15], [-26, -25, 25, 12, 29], [4, -24, 24, 11, 29], [32, -29, 29, 5, 8]], [0.1, 0.15, 0.2, 0]);
  loft(out, [[-27, -22, 22, 28, 31], [5, -21, 21, 28, 31]], body);
  loft(out, [[-62, -34, 34, 23, 26], [-50, -34, 34, 22, 25]], body);
  for (const y of [-24, 24]) box(out, [-57, y - 2, 12], [-52, y + 2, 23], trim);
  for (const y of [-22, 22]) box(out, [54, y - 7, -7], [60.5, y + 7, -3], [1, 1, 0.9, 0]);
  for (const [x, radius] of [[-36, 16], [38, 14]]) {
    for (const y of [-37, 37]) wheel(out, x, y, radius - WHEEL_HEIGHT - 0.5, radius);
  }
  return out;
}

function wheel(out, x, y, z, radius) {
  const count = 14;
  const at = (i, side, r) => [x + Math.cos((i / count) * 2 * Math.PI) * r, y + side * 8, z + Math.sin((i / count) * 2 * Math.PI) * r];
  for (let i = 0; i < count; i++) {
    quad(out, [at(i, -1, radius), at(i + 1, -1, radius), at(i + 1, 1, radius), at(i, 1, radius)], [x, y, z], [0.06, 0.07, 0.08, 0]);
    for (const side of [-1, 1]) {
      triangle(out, [x, y + side * 8.6, z], at(i, side, radius), at(i + 1, side, radius), [x, y, z], [0.06, 0.07, 0.08, 0]);
      triangle(out, [x, y + side * 9.4, z], at(i, side * 1.12, radius * 0.6), at(i + 1, side * 1.12, radius * 0.6), [x, y, z], [0.7, 0.74, 0.78, 0]);
    }
  }
}


function minus(a, b) { return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]; }
function dot(a, b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
function cross(a, b) { return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]; }
function unit(v) { const size = Math.hypot(...v) || 1; return v.map((value) => value / size); }
function raise(p, z) { return [p[0], p[1], p[2] + z]; }

// basis returns the directions of a camera, with Y to its right when it looks along X.
function basis({ eye, target }) {
  const forward = unit(minus(target, eye));
  const right = unit(cross([0, 0, 1], forward));
  return { forward, right, up: cross(forward, right) };
}

function viewMatrix(camera, aspect) {
  const { forward, right, up } = basis(camera);
  const f = 1 / Math.tan((camera.fov * Math.PI) / 360);
  const [near, far] = [camera.near || 40, 60000];
  const rows = [
    [...right.map((v) => (v * f) / aspect), (-dot(right, camera.eye) * f) / aspect],
    [...up.map((v) => v * f), -dot(up, camera.eye) * f],
    [...forward.map((v) => (v * (far + near)) / (far - near)), (-dot(forward, camera.eye) * (far + near) - 2 * far * near) / (far - near)],
    [...forward, -dot(forward, camera.eye)],
  ];
  return new Float32Array([0, 1, 2, 3].flatMap((c) => rows.map((row) => row[c])));
}


// project returns where a point is on a picture of a size, or null behind the camera.
function project(view, point, width, height) {
  const at = (row) => view[row] * point[0] + view[row + 4] * point[1] + view[row + 8] * point[2] + view[row + 12];
  const w = at(3);
  return w <= 1 ? null : { x: ((at(0) / w + 1) / 2) * width, y: ((1 - at(1) / w) / 2) * height, depth: w };
}

if (typeof module !== 'undefined') module.exports = { QUALITIES, WHEEL_HEIGHT, carMesh, minus, project, raise, unit, viewMatrix };
