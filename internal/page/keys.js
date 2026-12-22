'use strict';

const KEYS = {
  ' ': 'play', ArrowLeft: 'back', ArrowRight: 'forward', Home: 'start', End: 'end',
  p: 'previousGoal', n: 'nextGoal', s: 'skip', v: 'view', c: 'camera', '<': 'slower', '>': 'faster',
};

// keyAction returns what a pressed key does, or null for nothing. A focused
// button keeps the space bar, and a focused list all keys.
function keyAction({ key, ctrlKey, metaKey, altKey, target }) {
  if (ctrlKey || metaKey || altKey) return null;
  if (target.tagName === 'SELECT' || (target.tagName === 'BUTTON' && key === ' ')) return null;
  const name = key.length === 1 ? key.toLowerCase() : key;
  return Object.hasOwn(KEYS, name) ? KEYS[name] : null;
}

// handleKey runs the action of a pressed key instead of what the browser does,
// such as scrolling. Holding the space bar does not keep switching.
function handleKey(event, actions) {
  const action = keyAction(event);
  if (action === null) return;
  event.preventDefault();
  if (!(event.repeat && action === 'play')) actions[action]();
}

// goalBefore and goalAfter return the goal whose lead-up starts before or after
// a time, or undefined. For 1.5 seconds after a viewer went somewhere, goalBefore
// counts from there, so that pressing its key again works while the match plays.
function goalBefore(goals, time, sought, sinceSought) {
  const start = sinceSought < 1500 ? sought : time;
  return goals.filter(({ from }) => from < start).pop();
}

function goalAfter(goals, time) {
  return goals.find(({ from }) => from > time);
}

if (typeof module !== 'undefined') module.exports = { goalAfter, goalBefore, handleKey, keyAction };
