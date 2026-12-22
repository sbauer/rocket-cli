'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

// The other tests load each script as a module of its own, but in a page they
// share their top-level names. A second function with a name replaces the first.
const go = fs.readFileSync(path.join(__dirname, 'page.go'), 'utf8');
const pages = [...go.matchAll(/return write\(w, "([^"]+)"[^)]*\)?[^)]*\)/g)]
  .map(([call, page]) => [page, [...call.matchAll(/"([a-z0-9]+\.js)"/g)].map(([, name]) => name)]);

test('scripts of a page do not replace names of each other', () => {
  assert.deepEqual(pages.map(([page]) => page), ['page.html', 'video.html']);
  for (const [page, names] of pages) {
    assert.ok(names.length > 5, `${page}: ${names}`);
    const owners = new Map();
    for (const name of names) {
      const source = fs.readFileSync(path.join(__dirname, name), 'utf8');
      for (const [, declared] of source.matchAll(/^(?:async )?(?:function|const|let|class) +([\w$]+)/gm)) {
        assert.ok(!owners.has(declared), `${page}: ${declared} is in ${owners.get(declared)} and ${name}`);
        owners.set(declared, name);
      }
    }
    assert.equal(owners.get('createPlayback'), 'playback.js');
  }
});

test('a moving actor keeps moving in a long gap with all scripts of a page', () => {
  for (const [page, names] of pages) {
    const context = vm.createContext({});
    for (const name of names) {
      if (name !== 'app.js') vm.runInContext(fs.readFileSync(path.join(__dirname, name), 'utf8'), context, { filename: name });
    }
    // Speeding up evenly from 1000 to 2000 uu/s.
    context.car = { kind: 'car', end: 3000, t: [0, 2000], p: [0, 0, 17, 3000, 0, 17], q: [0, 0, 0, 1, 0, 0, 0, 1], v: [1000, 0, 0, 2000, 0, 0] };
    const [x] = vm.runInContext('poseAt(car, 1000).position', context);
    assert.ok(Math.abs(x - 1250) < 1e-6, `${page}: ${x}`);
  }
});
