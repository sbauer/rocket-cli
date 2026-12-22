'use strict';

// The 3D view puts name tags on the scene, and has the choices of camera and
// quality.

const MAX_PIXELS = 12e6; // Of the scene, which needs up to 32 bytes for each.
const DRAG_START = 4;

// createView3d takes the elements of the view and a function to call when it has
// to be drawn again. It returns null if the browser cannot draw in 3D.
function createView3d({ scene: canvas, names, camera, quality }, timeline, redraw) {
  const scene = createScene(canvas, timeline);
  if (!scene) return null;
  const context = names.getContext('2d');
  const tags = createTags(context, timeline);
  const cameras = createCameras(timeline);
  let auto = createAutoQuality();
  let width = 0;
  let height = 0;

  function resize() {
    const name = quality.value === 'auto' ? auto.name : quality.value;
    const ratio = window.devicePixelRatio || 1;
    width = names.clientWidth;
    height = names.clientHeight;
    quality.options[0].textContent = quality.value === 'auto' ? `Auto (${name})` : 'Auto';
    if (!width || !height) return;
    const scale = Math.min(QUALITIES[name].scale * ratio, Math.sqrt(MAX_PIXELS / (width * height)));
    scene.resize(Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale)), QUALITIES[name]);
    names.width = Math.round(width * ratio);
    names.height = Math.round(height * ratio);
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    tags.resize(width);
    redraw();
  }

  const choice = () => (/^\d+$/.test(camera.value) ? Number(camera.value) : camera.value);

  function render(state) {
    if (!width || !height) return;
    const from = cameras.at(choice(), state.time);
    const view = scene.render(state, from);
    context.clearRect(0, 0, width, height);
    const cars = [];
    for (const car of state.cars) {
      const at = project(view, car.position, width, height);
      const top = project(view, raise(car.position, 45 * from.carScale), width, height);
      // The camera behind a player needs no name.
      if (!at || !top || at.x < 0 || at.x > width || at.y < 0 || at.y > height || car.player === choice()) continue;
      cars.push({ car, x: at.x, top: top.y - 4, bottom: 2 * at.y - top.y + 4 });
    }
    tags.draw(state.time, cars);
  }

  // played takes the time between two pictures, so that the automatic quality
  // can follow the speed of the computer.
  function played(gap) {
    if (quality.value === 'auto' && auto.add(gap)) resize();
  }

  function choose(value) {
    camera.value = value;
    // Swiping up or down still scrolls the page until the camera is free.
    names.style.touchAction = value === 'free' ? 'none' : 'pan-y';
    redraw();
  }

  const pointers = new Map();
  names.addEventListener('pointerdown', (event) => {
    names.setPointerCapture(event.pointerId);
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
  });
  for (const type of ['pointerup', 'pointercancel']) {
    names.addEventListener(type, ({ pointerId }) => pointers.delete(pointerId));
  }
  names.addEventListener('pointermove', ({ pointerId, clientX: x, clientY: y }) => {
    const from = pointers.get(pointerId);
    if (!from) return;
    if (camera.value !== 'free') {
      if (Math.hypot(x - from.x, y - from.y) < DRAG_START) return;
      cameras.at('free', 0);
      choose('free');
    }
    // Two fingers turn the camera half as fast each, and zoom.
    const other = [...pointers].find(([id]) => id !== pointerId);
    const share = other ? 0.5 : 1;
    cameras.turn((x - from.x) * 0.005 * share, (y - from.y) * 0.005 * share);
    if (other) {
      const apart = (point) => Math.max(20, Math.hypot(point.x - other[1].x, point.y - other[1].y));
      cameras.zoom(apart(from) / apart({ x, y }));
    }
    pointers.set(pointerId, { x, y });
    redraw();
  });
  names.addEventListener('wheel', (event) => {
    if (camera.value !== 'free') return;
    event.preventDefault();
    cameras.zoom(Math.exp(Math.max(-300, Math.min(300, event.deltaY)) * 0.001));
    redraw();
  }, { passive: false });

  camera.append(...(timeline.players || []).map(({ name }, player) => new Option(name, player)), new Option('Free', 'free'));
  camera.addEventListener('change', () => choose(camera.value));
  quality.addEventListener('change', () => {
    auto = createAutoQuality();
    resize();
  });
  choose(camera.value);

  return {
    played, render, resize,
    nextCamera: () => choose(camera.options[(camera.selectedIndex + 1) % camera.options.length].value),
  };
}

// createAutoQuality finds the best quality that a computer draws smoothly, from
// the time between pictures. add returns whether the quality changed.
function createAutoQuality() {
  const names = Object.keys(QUALITIES);
  let level = names.indexOf('high');
  let best = names.length - 1; // The best quality that was not too slow.
  let pace = 1000 / 60; // How often the screen shows a picture at most.
  let slowed = null; // Where it became too slow, and how slow it was.
  let gaps = [];
  let skipped = 0;

  function add(gap) {
    // The first pictures after a change take longer.
    if (skipped < 10) {
      skipped++;
      return false;
    }
    gaps.push(gap);
    if (gaps.length < 40) return false;
    const typical = gaps.sort((a, b) => a - b)[28];
    gaps = [];
    const before = level;
    if (typical <= pace * 1.25) {
      slowed = null;
      level = Math.min(best, level + 1);
    } else if (level > 0) {
      slowed = slowed || { level, typical };
      level--;
      best = level;
    } else if (slowed && typical > 0.85 * slowed.typical) {
      // Drawing less did not help, so it is the screen that is slow, for example
      // to save power.
      pace = typical;
      level = slowed.level;
      best = level;
      slowed = null;
    }
    if (level === before) return false;
    skipped = 0;
    return true;
  }

  return { add, get name() { return names[level]; } };
}

if (typeof module !== 'undefined') module.exports = { createAutoQuality };
