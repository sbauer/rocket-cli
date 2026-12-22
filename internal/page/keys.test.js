'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');

const { goalAfter, goalBefore, keyAction } = require('./keys.js');

const press = (key, event = {}, tagName = 'BODY') => keyAction({ key, target: { tagName }, ...event });

test('keys do what the page says', () => {
  const actions = {
    ' ': 'play', ArrowLeft: 'back', ArrowRight: 'forward', Home: 'start', End: 'end',
    p: 'previousGoal', N: 'nextGoal', s: 'skip', '<': 'slower', '>': 'faster',
  };
  for (const [key, action] of Object.entries(actions)) assert.equal(press(key), action, key);
  for (const key of ['x', 'Tab', 'Enter', 'ArrowDown', 'constructor']) assert.equal(press(key), null, key);
});

test('keys leave shortcuts of the browser alone', () => {
  for (const modifier of ['ctrlKey', 'metaKey', 'altKey']) assert.equal(press('s', { [modifier]: true }), null, modifier);
});

test('holding a key goes on, but does not switch between play and pause', () => {
  assert.equal(press('ArrowRight', { repeat: true }), 'forward');
  assert.equal(press(' ', { repeat: true }), null);
});

test('a control with the focus keeps the keys it needs', () => {
  assert.equal(press(' ', {}, 'BUTTON'), null);
  assert.equal(press('ArrowLeft', {}, 'BUTTON'), 'back');
  assert.equal(press(' ', {}, 'INPUT'), 'play');
  assert.equal(press('ArrowLeft', {}, 'INPUT'), 'back');
  for (const key of [' ', 'ArrowLeft', 'Home', 's']) assert.equal(press(key, {}, 'SELECT'), null, key);
});

test('goal keys go through the goals one by one', () => {
  const goals = [10000, 20000, 30000].map((from) => ({ from }));
  const from = (goal) => goal && goal.from;
  assert.deepEqual([0, 10000, 15000, 30000].map((time) => from(goalAfter(goals, time))), [10000, 20000, 20000, undefined]);
  const before = (time, playing) => from(goalBefore(goals, time, playing));
  assert.deepEqual([10000, 15000, 20000, 20800, 22000].map((time) => before(time, true)), [undefined, 10000, 10000, 10000, 20000]);
  assert.deepEqual([10000, 15000, 20000, 20800, 22000].map((time) => before(time, false)), [undefined, 10000, 10000, 20000, 20000]);
  assert.equal(goalAfter([], 0), undefined);
  assert.equal(goalBefore([], 0, true), undefined);
  // The lead-ups of goals in a row can start within a second.
  const close = [4000, 5000, 5000].map((start) => ({ from: start }));
  for (const [time, playing] of [[5000, false], [5000, true], [5300, true]]) {
    assert.equal(from(goalBefore(close, time, playing)), 4000, `${time} ${playing}`);
  }
});
