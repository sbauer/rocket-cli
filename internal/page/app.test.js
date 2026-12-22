'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');

// In the page, the scripts share their top-level names.
for (const name of ['playback', 'field', 'renderer', 'scene', 'cameras', 'view3d', 'broadcast', 'keys']) {
  Object.assign(globalThis, require(`./${name}.js`));
}

// start runs the page with these contexts for the canvases of the 3D view.
function start(webgl, overlay) {
  const elements = {};
  const element = (id) => {
    elements[id] ||= {
      listeners: {}, options: [{}], value: '1', textContent: '', style: { setProperty() {} }, classList: { toggle() {} },
      addEventListener(type, listener) { this.listeners[type] = listener; },
      setAttribute(name, value) { this[name] = value; },
      append() {},
      getContext: () => (id === 'scene' ? webgl : overlay),
    };
    return elements[id];
  };
  element('timeline').textContent = JSON.stringify({ map: 'Stadium_P', duration: 10000, players: [], tracks: [] });
  element('view3d').hidden = true;
  let next = null;
  let now = 0;
  Object.assign(globalThis, {
    document: { getElementById: element, addEventListener() {}, documentElement: element('page') },
    ResizeObserver: class { observe() {} },
    Option: class {},
    matchMedia: () => ({ matches: false }),
    requestAnimationFrame: (frame) => { next = frame; },
    createRenderer: () => ({ aspect: 1, render() {}, resize() {} }),
    createBroadcast: () => ({ render() {}, skip() {} }),
    createTags: () => ({ resize() {}, draw() {} }),
  });
  delete require.cache[require.resolve('./app.js')];
  require('./app.js');
  return { element, frame: () => next(now += 50) };
}

test('without 3D the button is disabled and the match plays on', (t) => {
  t.mock.method(console, 'error', () => {});
  const webgl = (parameters) => new Proxy(parameters, { get: (target, name) => (name in target ? target[name] : () => ({})) });
  const works = { MAX_VIEWPORT_DIMS: [4096, 4096], ACTIVE_UNIFORMS: 0, NO_ERROR: 0, getError: () => 0, getParameter: (value) => value, getProgramParameter: (_, value) => value !== 0 && true };
  for (const [name, scene, overlay] of [
    ['no WebGL 2', null, {}],
    ['shaders do not compile', webgl({ ...works, getShaderParameter: () => false }), {}],
    ['shaders do not link', webgl({ ...works, getProgramParameter: () => false }), {}],
    ['no memory for the arena', webgl({ ...works, getError: () => 1285 }), {}],
    ['no canvas for the names', webgl(works), null],
  ]) {
    const { element, frame } = start(scene, overlay);
    frame();
    element('view').listeners.click();
    assert.equal(element('view').disabled, true, name);
    assert.equal(element('view3d').hidden, true, name);
    const before = element('scrubber').value;
    frame();
    frame();
    assert.ok(element('scrubber').value > before, name);
  }
});
