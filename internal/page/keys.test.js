'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');

const { goalAfter, goalBefore, handleKey, keyAction } = require('./keys.js');

const press = (key, event = {}, tagName = 'BODY') => keyAction({ key, target: { tagName }, ...event });

test('keys do what the page says', () => {
  const actions = {
    ' ': 'play', ArrowLeft: 'back', ArrowRight: 'forward', Home: 'start', End: 'end',
    p: 'previousGoal', N: 'nextGoal', s: 'skip', v: 'view', C: 'camera', '<': 'slower', '>': 'faster',
  };
  for (const [key, action] of Object.entries(actions)) assert.equal(press(key), action, key);
  for (const key of ['x', 'Tab', 'Enter', 'ArrowDown', 'constructor']) assert.equal(press(key), null, key);
});

test('keys leave shortcuts of the browser alone', () => {
  for (const modifier of ['ctrlKey', 'metaKey', 'altKey']) assert.equal(press('s', { [modifier]: true }), null, modifier);
});

test('holding a key never scrolls, and does not keep switching between play and pause', () => {
  // hold returns how often the action ran and how often the browser did not act.
  const hold = (key, tagName) => {
    let ran = 0;
    let prevented = 0;
    const actions = { play: () => ran++, forward: () => ran++ };
    for (const repeat of [false, true, true]) {
      handleKey({ key, repeat, target: { tagName }, preventDefault: () => prevented++ }, actions);
    }
    return [ran, prevented];
  };
  assert.deepEqual(hold(' ', 'BODY'), [1, 3]);
  assert.deepEqual(hold('ArrowRight', 'BODY'), [3, 3]);
  for (const control of ['BUTTON', 'SELECT']) assert.deepEqual(hold(' ', control), [0, 0], control);
  assert.deepEqual(hold('x', 'BODY'), [0, 0]);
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
  assert.equal(goalAfter([], 0), undefined);
  // A while after the last jump, only the time counts.
  assert.deepEqual([10000, 15000, 20000, 20001].map((time) => from(goalBefore(goals, time, 0, 1500))), [undefined, 10000, 10000, 20000]);
  assert.equal(goalBefore([], 0, 0, 0), undefined);
});

test('pressing P again goes further back at any speed', () => {
  // The lead-ups of goals in a row can start within a second.
  const goals = [2000, 4000, 5000, 5000, 9000].map((from) => ({ from }));
  for (const speed of [0, 0.25, 1, 4]) {
    for (const pause of [100, 700, 1400]) {
      const went = [9000];
      for (;;) {
        const sought = went[went.length - 1];
        const goal = goalBefore(goals, sought + pause * speed, sought, pause);
        if (!goal) break;
        went.push(goal.from);
      }
      assert.deepEqual(went, [9000, 5000, 4000, 2000], `${pause} ms at ${speed}x`);
    }
  }
});
