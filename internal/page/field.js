'use strict';

// Arenas with the standard field, by the start of their lowercase file names.
const STANDARD_MAPS = [
  'arc_standard_', 'bb_', 'beach_', 'chn_stadium_', 'cs_', 'eurostadium_', 'farm_', 'ff_dusk_', 'fni_stadium_',
  'haunted_trainstation_', 'mall_day_', 'music_', 'neotokyo_standard_', 'outlaw_', 'paname_', 'park_', 'stadium_',
  'street_', 'trainstation_', 'uf_', 'underwater_', 'utopiastadium_', 'wasteland_grs_', 'wasteland_night_s_',
  'wasteland_s_', 'woods_',
];

// Sizes from the center in Unreal units. X is across the field, and Y along it.
const STANDARD_FIELD = { x: 4096, y: 5120, corner: 1152, circle: 1000, goal: { x: 893, y: 6000 } };

// Hoops has a rim above each end of the floor instead of a goal. The walls,
// corners and rims are where cars and balls turn back in replays. The size of
// the center circle is a guess.
const HOOPS_FIELD = { x: 2966, y: 3581, corner: 780, circle: 700, rim: { y: 3040, radius: 740 } };

// fieldOf returns the field of an arena, or null if its shape is not known.
function fieldOf(map) {
  const name = map.toLowerCase();
  if (name.startsWith('hoops')) return HOOPS_FIELD;
  return STANDARD_MAPS.some((start) => name.startsWith(start)) ? STANDARD_FIELD : null;
}

// viewSize returns how far the view reaches from the center: the field with
// room for name tags, or more in unknown arenas where the action goes further.
function viewSize(timeline) {
  const field = fieldOf(timeline.map);
  let { x, y, goal } = field || STANDARD_FIELD;
  if (goal) y = goal.y;
  if (!field) {
    for (const { p } of timeline.tracks) {
      for (let i = 0; i < p.length; i += 3) {
        x = Math.max(x, Math.abs(p[i]));
        y = Math.max(y, Math.abs(p[i + 1]));
      }
    }
  }
  return { x: x * 1.1, y: y * 1.04 };
}

if (typeof module !== 'undefined') module.exports = { STANDARD_FIELD, fieldOf, viewSize };
