'use strict';

// The 3D view puts name tags on the scene, and has the choices of camera and
// quality.

const MAX_PIXELS = 12e6; // Of the scene, which needs up to 32 bytes for each.
const DRAG_START = 4;

// createView3d takes the elements of the view, and functions to call when it has
// to be drawn again and when it cannot be drawn anymore. It returns null if the
// browser cannot draw in 3D.
function createView3d({ scene: canvas, names, camera, quality }, timeline, redraw, fail) {
  const context = names.getContext('2d');
  let scene = null;
  try {
    scene = createScene(canvas, timeline);
  } catch (error) {
    console.error(error); // Some graphics cards have WebGL 2, but cannot compile the shaders.
  }
  if (!scene || !context) return null;
  const tags = createTags(context, timeline);
  const cameras = createCameras(timeline);
  let auto = createAutoQuality();
  let width = 0;
  let height = 0;

  // resizeScene returns whether the scene can be drawn in a quality.
  function resizeScene(name, ratio) {
    const scale = Math.min(QUALITIES[name].scale * ratio, Math.sqrt(MAX_PIXELS / (width * height)),
      scene.maxSize / width, scene.maxSize / height);
    return scene.resize(Math.max(1, Math.floor(width * scale)), Math.max(1, Math.floor(height * scale)), QUALITIES[name]);
  }

  function resize() {
    const ratio = window.devicePixelRatio || 1;
    if (width !== names.clientWidth || height !== names.clientHeight) auto.retry();
    width = names.clientWidth;
    height = names.clientHeight;
    const automatic = quality.value === 'auto';
    if (width && height) {
      // With too little memory for a quality, a lower one can still work.
      const levels = Object.keys(QUALITIES);
      let level = levels.indexOf(automatic ? auto.name : quality.value);
      while (level >= 0 && !resizeScene(levels[level], ratio)) level--;
      if (level < 0) {
        fail();
        return;
      }
      if (automatic) auto.limit(levels[level]);
      else quality.value = levels[level];
    }
    quality.options[0].textContent = automatic ? `Auto (${auto.name})` : 'Auto';
    if (!width || !height) return;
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
    // The camera behind a player needs no name.
    tags.draw(state.time, placeCars(state.cars.filter(({ player }) => player !== choice()), view, from, width, height));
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
    if (event.button !== 0) return;
    names.setPointerCapture(event.pointerId);
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
  });
  for (const type of ['pointerup', 'pointercancel']) {
    names.addEventListener(type, ({ pointerId }) => pointers.delete(pointerId));
  }
  // A menu can keep the page from learning that the button was released.
  names.addEventListener('contextmenu', () => pointers.clear());
  names.addEventListener('pointermove', ({ pointerId, buttons, clientX: x, clientY: y }) => {
    if (!buttons) pointers.delete(pointerId);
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

// placeCars returns where cars are in a picture, for their tags.
function placeCars(cars, view, { carScale }, width, height) {
  const placed = [];
  for (const car of cars) {
    const at = project(view, car.position, width, height);
    const top = project(view, raise(car.position, 45 * carScale), width, height);
    if (!at || !top || at.x < 0 || at.x > width || at.y < 0 || at.y > height) continue;
    placed.push({ car, x: at.x, top: top.y - 4, bottom: 2 * at.y - top.y + 4 });
  }
  return placed;
}

// createAutoQuality finds the best quality that a computer draws smoothly, from
// the time between pictures. add returns whether the quality changed.
function createAutoQuality() {
  const PATIENCE = 15; // How often it has to be fast before a quality that was too slow gets another try.
  const names = Object.keys(QUALITIES);
  let level = names.indexOf('high');
  let highest = names.length - 1; // The best quality that there is memory for.
  let best = highest; // The best quality that was not too slow.
  let patience = PATIENCE;
  let fast = 0; // How often it was fast since the last change.
  let raised = false; // Whether that change was to a better quality.
  let pace = 1000 / 60; // How often the screen shows a picture at most.
  let slowed = []; // How slow each quality was that was too slow, since it was last fast.
  let gaps = [];
  let skipped = 0;

  function change(next) {
    raised = next > level;
    level = next;
    fast = 0;
    skipped = 0;
    gaps = [];
    return true;
  }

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
    if (typical <= pace * 1.25) {
      slowed = [];
      pace = Math.max(1000 / 60, Math.min(pace, typical));
      fast++;
      if (raised && fast >= PATIENCE) patience = PATIENCE;
      if (level === highest || (level === best && fast < patience)) return false;
      best = Math.max(best, level + 1);
      return change(level + 1);
    }
    fast = 0;
    if (level > 0) {
      // Each try that fails makes the next one wait longer.
      if (raised) patience *= 2;
      slowed[level] = typical;
      best = level - 1;
      return change(level - 1);
    }
    let same = 0; // The best quality that is as fast as this one.
    while (typical > 0.85 * slowed[same + 1]) same++;
    if (same === 0) return false;
    // Drawing less did not help, so it is the screen that is slow, for example to
    // save power.
    pace = typical;
    best = same;
    slowed = [];
    return change(best);
  }

  // retry starts over for another size, but still knows how slow the screen is.
  function retry() {
    highest = names.length - 1;
    best = highest;
    patience = PATIENCE;
    slowed = [];
    change(Math.max(level, names.indexOf('high')));
    raised = false;
  }

  // limit sets the best quality that there is memory for, if it is lower than the
  // current one.
  function limit(name) {
    const next = names.indexOf(name);
    if (next >= level) return;
    highest = next;
    best = next;
    slowed = [];
    change(next);
  }

  return { add, limit, retry, get name() { return names[level]; } };
}

if (typeof module !== 'undefined') module.exports = { MAX_PIXELS, createAutoQuality, createView3d, placeCars };
