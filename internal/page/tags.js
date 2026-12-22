'use strict';

// Tags are the names above the cars, in both views.

const FONT = '"Avenir Next Condensed", Bahnschrift, "Roboto Condensed", "Arial Narrow", sans-serif';
const TAG_COLORS = { blue: '#1a4fb0', orange: '#b34700', none: '#4c585f' };

// shortenText cuts a text that is wider than allowed, in the font of the context.
function shortenText(context, text, widest) {
  let letters = Array.from(text);
  while (letters.length > 1 && context.measureText(text).width > widest) {
    letters = letters.slice(0, -1);
    text = `${letters.join('').trimEnd()}…`;
  }
  return text;
}

function createTags(context, timeline) {
  const shifts = new Map(); // How far each player's tag has moved up from its car.
  const texts = new Map();
  let width = 0;
  let size = 14;
  let lastTime = null;

  // resize takes the width of the view that the tags stay in.
  function resize(next) {
    width = next;
    size = width < 600 ? 11 : 14;
    texts.clear();
    lastTime = null;
  }

  // tagText returns a player's name, cut short if it is very long.
  function tagText(player) {
    if (!texts.has(player)) {
      const text = shortenText(context, timeline.players[player].name, size * 10);
      texts.set(player, { text, width: context.measureText(text).width });
    }
    return texts.get(player);
  }

  // draw takes the cars with their place on the screen: x, top and bottom.
  function draw(time, cars) {
    const elapsed = time - lastTime;
    const moved = lastTime !== null && elapsed >= 0 && elapsed < 500 ? elapsed : null; // Null after a jump.
    lastTime = time;
    context.font = `600 ${size}px ${FONT}`;
    context.textAlign = 'center';
    context.textBaseline = 'middle';
    const height = size + 6;
    const highest = height / 2 + 2;
    const tags = cars.filter(({ car }) => car.player !== null).map(({ car, x, top, bottom }) => {
      const text = tagText(car.player);
      const wide = text.width + 12;
      return {
        car, text, width: wide,
        x: Math.max(wide / 2 + 2, Math.min(width - wide / 2 - 2, x)),
        y: Math.max(highest, top - highest),
        below: Math.max(highest, bottom + highest),
      };
    });

    tags.sort((a, b) => b.y - a.y || a.car.player - b.car.player);
    placeTags(tags, height + 2, highest);
    for (const tag of tags) {
      const wanted = tag.y - tag.target;
      const shift = shifts.get(tag.car.player);
      // Moving gradually is calmer when tags make way for each other.
      const next = moved === null || shift === undefined ? wanted : shift + (wanted - shift) * (1 - Math.exp(-moved / 90));
      tag.current = Math.max(highest, tag.y - next);
    }
    separateTags(tags, height);
    const shown = new Set();
    for (const { car, text, ...tag } of tags) {
      const y = tag.current;
      shifts.set(car.player, tag.y - y);
      shown.add(car.player);
      context.fillStyle = TAG_COLORS[teamName(car.team)];
      context.beginPath();
      context.rect(tag.x - tag.width / 2, y - height / 2, tag.width, height);
      context.fill();
      context.fillStyle = '#ffffff';
      context.fillText(text.text, tag.x, y + 0.5);
    }
    for (const player of shifts.keys()) {
      if (!shown.has(player)) shifts.delete(player);
    }
  }

  return { draw, resize };
}

// placeTags sets the target height of each tag so that none overlap. Earlier
// tags keep their place, and later ones move up, or below their car if there is
// no room above.
function placeTags(tags, spacing, top) {
  tags.forEach((tag, i) => {
    const others = tags.slice(0, i)
      .filter((other) => Math.abs(other.x - tag.x) < (other.width + tag.width) / 2 + 2)
      .sort((a, b) => b.target - a.target);
    tag.target = tag.y;
    for (const other of others) {
      if (Math.abs(tag.target - other.target) < spacing) tag.target = other.target - spacing;
    }
    if (tag.target >= top) return;
    tag.target = tag.below;
    for (const other of others.reverse()) {
      if (Math.abs(tag.target - other.target) < spacing) tag.target = other.target + spacing;
    }
  });
}

// separateTags moves tags that cover each other on the way to their target
// height straight there.
function separateTags(tags, height) {
  const covers = (a, b) => a !== b && Math.abs(a.x - b.x) < (a.width + b.width) / 2 && Math.abs(a.current - b.current) < height;
  for (;;) {
    const covered = tags.filter((a) => a.current !== a.target && tags.some((b) => covers(a, b)));
    if (!covered.length) return;
    for (const tag of covered) tag.current = tag.target;
  }
}

if (typeof module !== 'undefined') module.exports = { FONT, createTags, shortenText };
