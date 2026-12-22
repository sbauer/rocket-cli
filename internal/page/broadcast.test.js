'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');

// In the page, the scripts share their top-level names.
Object.assign(globalThis, require('./playback.js'), require('./renderer.js'));
const { clockText, createBroadcast } = require('./broadcast.js');

// FakeElement stands in for the parts of an element that the broadcast uses.
class FakeElement {
  constructor(name = '') {
    const classes = new Set();
    const listeners = {};
    Object.assign(this, { name, children: [], parent: null, text: '', hidden: false, dataset: {}, attributes: {}, properties: {} });
    this.style = { setProperty: (property, value) => { this.properties[property] = value; } };
    this.classList = { toggle: (one, on) => (on ? classes.add(one) : classes.delete(one)), contains: (one) => classes.has(one) };
    this.addEventListener = (type, listener) => { listeners[type] = listener; };
    this.click = () => listeners.click();
  }

  get textContent() { return this.text + this.children.map((child) => child.textContent).join(''); }

  set textContent(text) {
    assert.equal(typeof text, 'string');
    this.children = [];
    this.text = text;
  }

  get tBodies() { return this.children; }

  setAttribute(name, value) { this.attributes[name] = value; }

  append(...added) { for (const child of added) this.insertBefore(child, null); }

  insertBefore(child, before) {
    if (typeof child === 'string') child = Object.assign(new FakeElement(), { text: child });
    child.remove();
    this.children.splice(before ? this.children.indexOf(before) : this.children.length, 0, child);
    child.parent = this;
  }

  remove() {
    if (this.parent) this.parent.children = this.parent.children.filter((child) => child !== this);
    this.parent = null;
  }
}

// setup returns a page with a function that shows a time, and the times that it
// asked to go to.
function setup(timeline) {
  const elements = {};
  const get = (id) => (elements[id] = elements[id] || Object.assign(new FakeElement(id), { tHead: new FakeElement() }));
  get('goal').hidden = true; // As in the page.
  globalThis.document = { getElementById: get, createElement: (name) => new FakeElement(name), body: new FakeElement('body') };
  const playback = createPlayback({ duration: 60000, tracks: [], ...timeline });
  const sought = [];
  const broadcast = createBroadcast({ tracks: [], ...timeline }, playback, (time) => sought.push(time));
  return { get, sought, body: document.body, show: (time) => broadcast.render(playback.stateAt(time)) };
}

function driving(player, team, from = 0, end = 60000) {
  return { kind: 'car', player, team, end, t: [from], p: [0, 0, 0], v: [0, 0, 0], q: [0, 0, 0, 1000] };
}

const stats = (t, player, score) => ({ t, player, score, goals: 1, assists: 2, saves: 3, shots: 4 });

test('clock texts', () => {
  assert.deepEqual([0, 9, 60, 300, 3671].map(clockText), ['0:00', '0:09', '1:00', '5:00', '61:11']);
});

test('the clock counts up in overtime', () => {
  const { get, show } = setup({ clock: [{ t: 1000, seconds: 5, overtime: false }, { t: 2000, seconds: 65, overtime: true }] });
  const shown = (time) => {
    show(time);
    return [get('clock').hidden, get('remaining').textContent, get('overtime').hidden];
  };
  assert.deepEqual(shown(0), [true, '', false]);
  assert.deepEqual(shown(1000), [false, '0:05', true]);
  assert.deepEqual(shown(2000), [false, '+1:05', false]);
});

test('players are listed under their team at the time', () => {
  const { get, show, body } = setup({
    players: [{ name: 'First', team: 1 }, { name: '<b>Second', team: 0 }, { name: 'Third', team: 0 }],
    tracks: [driving(0, 0, 0, 5000), driving(0, 1, 5000), driving(1, 0, 3000), driving(2, 0, 0, 10000)],
    boost: [{ t: 0, player: 0, amount: 33.3, active: false }],
    stats: [stats(4000, 2, 120)],
  });
  const rows = (id) => get(id).children.map((line) => line.children.map((row) => row.children.map((cell) => cell.textContent).join('|')).join('/'));
  show(0);
  assert.deepEqual([rows('blue-players'), rows('orange-players')], [['First|33//0|0|0|0|0', 'Third|//0|0|0|0|0'], []]);
  show(4000);
  assert.deepEqual(rows('blue-players'), ['First|33//0|0|0|0|0', '<b>Second|//0|0|0|0|0', 'Third|//120|1|2|3|4']);
  show(15000);
  assert.deepEqual([rows('blue-players').length, rows('orange-players')], [2, ['First|33//0|0|0|0|0']]);
  assert.ok(get('blue-players').children[1].classList.contains('away'));
  show(30000);
  assert.deepEqual(rows('blue-players'), ['<b>Second|//0|0|0|0|0']);
  show(0);
  assert.deepEqual([rows('blue-players').length, rows('orange-players').length], [2, 0], 'seeking back restores the lists');
  assert.ok(!body.classList.contains('bare'));
});

test('missing boost and stats leave no gaps', () => {
  const players = [{ name: 'A', team: 0 }];
  const { get, show, body } = setup({ players, tracks: [driving(0, 0)], stats: [stats(0, 0, 7)] });
  show(0);
  assert.equal(get('blue-players').textContent, 'A71234');
  assert.ok(!body.classList.contains('bare'));
  assert.ok(setup({ players, tracks: [driving(0, 0)] }).body.classList.contains('bare'));
  assert.ok(setup({ players: [{ name: 'A', team: null }], tracks: [driving(0, null)], stats: [stats(0, 0, 7)] }).body.classList.contains('bare'));
});

test('goals can be skipped and replayed', () => {
  const { get, show, sought } = setup({
    goals: [{ t: 10000, team: 1, name: 'A' }, { t: 16000, team: 0, name: '' }, { t: 50000, team: 0, name: 'B' }], cuts: [{ t: 13000 }],
  });
  const shown = (time) => {
    show(time);
    return get('goal').hidden ? null : [get('scorer').textContent, get('goal').classList.contains('orange'), get('skip').hidden];
  };
  assert.deepEqual([9999, 10000, 13000, 16000].map(shown), [null, ['A', true, false], null, ['Blue', false, true]]);
  show(11000);
  get('skip').click();
  const markers = get('markers').children;
  assert.deepEqual(markers.map((marker) => marker.title), ['A scores for orange at 0:10', 'Blue scores at 0:16', 'B scores for blue at 0:50']);
  markers.forEach((marker) => marker.click());
  assert.deepEqual(sought, [13000, 4000, 13000, 44000], 'the kickoff, then the times before each goal');
});

test('goals in a row are replayed with their lead-up', () => {
  const goal = (t) => ({ t, team: 0, name: 'A' });
  const { get, sought } = setup({ goals: [goal(2000), goal(10000), goal(11000), goal(20000)], cuts: [{ t: 5000 }, { t: 12000 }] });
  get('markers').children.forEach((marker) => marker.click());
  assert.deepEqual(sought, [0, 5000, 5000, 14000], 'only a kickoff limits how far back they go');
});

test('demolitions name both players', () => {
  const { get, show } = setup({
    players: [{ name: 'A', team: 0 }, { name: '<i>B', team: 1 }], tracks: [driving(0, 0), driving(1, 1)],
    demos: [{ t: 1000, attacker: 0, victim: 1 }, { t: 3000, attacker: 1, victim: 0 }],
  });
  const shown = (time) => {
    show(time);
    return get('demos').children.map((call) => call.textContent);
  };
  assert.deepEqual([0, 1000, 3000, 5000, 7000].map((time) => shown(time).length), [0, 1, 2, 1, 0]);
  const both = ['A demolished <i>B', '<i>B demolished A'];
  assert.deepEqual(shown(3000), both);
  assert.equal(shown(5000).length, 1);
  assert.deepEqual(shown(3000), both, 'seeking back keeps the order');
});
