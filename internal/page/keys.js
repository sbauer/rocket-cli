'use strict';

const KEYS = {
  ' ': 'play', ArrowLeft: 'back', ArrowRight: 'forward', Home: 'start', End: 'end',
  p: 'previousGoal', n: 'nextGoal', s: 'skip', '<': 'slower', '>': 'faster',
};

// keyAction returns what a pressed key does, or null for nothing. A focused
// button keeps the space bar, and a focused list all keys.
function keyAction({ key, ctrlKey, metaKey, altKey, repeat, target }) {
  if (ctrlKey || metaKey || altKey) return null;
  if (target.tagName === 'SELECT' || (target.tagName === 'BUTTON' && key === ' ')) return null;
  const name = key.length === 1 ? key.toLowerCase() : key;
  const action = Object.hasOwn(KEYS, name) ? KEYS[name] : null;
  return repeat && action === 'play' ? null : action;
}

// goalBefore and goalAfter return the goal whose lead-up starts before or after
// a time, or undefined. While the match plays, goalBefore goes one goal further
// back shortly after a start, so that pressing its key again works.
function goalBefore(goals, time, playing) {
  const current = goals.filter(({ from }) => from <= time).pop();
  const limit = playing && current && time - current.from < 1500 ? current.from : time;
  return goals.filter(({ from }) => from < limit).pop();
}

function goalAfter(goals, time) {
  return goals.find(({ from }) => from > time);
}

if (typeof module !== 'undefined') module.exports = { goalAfter, goalBefore, keyAction };
