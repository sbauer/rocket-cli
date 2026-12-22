'use strict';

// The broadcast layer shows everything around the field and on top of it that
// is not drawn: clock, goals, demolitions, boost and stats.

const STAT_NAMES = ['score', 'goals', 'assists', 'saves', 'shots'];
const TEAM_NAMES = ['Blue', 'Orange'];

// Goal markers go back this far, but not past a kickoff, to show how the goal
// came about.
const LEAD_UP = 6000;

function createBroadcast(timeline, playback, seek) {
  const element = (id) => document.getElementById(id);
  const players = timeline.players || [];
  const hasBoost = (timeline.boost || []).length > 0;
  const hasStats = (timeline.stats || []).length > 0;
  const lines = new Map(); // The elements of each player who has been shown.
  const calls = new Map(); // The elements of the demolitions that are shown.
  let goal = null;

  function setText(target, text) {
    if (target.textContent !== text) target.textContent = text;
  }

  function create(name, className, text = '') {
    const created = document.createElement(name);
    created.className = className;
    created.textContent = text;
    return created;
  }

  // A line has the player's name and boost, and their stats below.
  function createLine(player) {
    const body = create('tbody', '');
    const name = create('th', 'name', players[player].name);
    name.scope = 'rowgroup';
    name.title = players[player].name;
    name.colSpan = hasBoost ? 4 : 5;
    const top = create('tr', '');
    top.append(name);
    const line = { body, team: null, driving: true, amount: create('td', 'amount'), meter: create('div', 'meter'), stats: [] };
    body.append(top);
    if (hasBoost) {
      top.append(line.amount);
      const cell = create('td', 'boost');
      cell.colSpan = 5;
      cell.append(line.meter);
      const row = create('tr', '');
      row.append(cell);
      body.append(row);
    }
    if (hasStats) {
      const row = create('tr', 'stats');
      line.stats = STAT_NAMES.map(() => create('td', ''));
      row.append(...line.stats);
      body.append(row);
    }
    return line;
  }

  function showPlayers(shown) {
    const present = new Set();
    for (const { player, team, driving, boost, stats } of shown) {
      if (team !== 0 && team !== 1) continue;
      present.add(player);
      if (!lines.has(player)) lines.set(player, createLine(player));
      const line = lines.get(player);
      if (line.team !== team) {
        line.team = team;
        line.body.dataset.player = player;
        const table = element(`${TEAM_NAMES[team].toLowerCase()}-players`);
        const after = [...table.tBodies].find((body) => Number(body.dataset.player) > player);
        table.insertBefore(line.body, after || null);
      }
      if (line.driving !== driving) {
        line.driving = driving;
        line.body.classList.toggle('away', !driving);
      }
      const amount = boost === null ? '' : String(Math.round(boost));
      if (line.amount.textContent !== amount) {
        line.amount.textContent = amount;
        line.meter.style.setProperty('--amount', `${amount || 0}%`);
      }
      line.stats.forEach((cell, i) => setText(cell, String(stats[STAT_NAMES[i]])));
    }
    for (const [player, line] of lines) {
      if (present.has(player) || line.team === null) continue;
      line.body.remove();
      line.team = null;
    }
  }

  function showClock(clock) {
    element('clock').hidden = clock === null;
    if (clock === null) return;
    element('overtime').hidden = !clock.overtime;
    setText(element('remaining'), `${clock.overtime ? '+' : ''}${clockText(clock.seconds)}`);
  }

  function showGoal(next) {
    if (next === goal) return;
    goal = next;
    element('goal').hidden = goal === null;
    if (goal === null) return;
    element('goal').classList.toggle('orange', goal.team === 1);
    setText(element('scorer'), goal.name || TEAM_NAMES[goal.team]);
    element('skip').hidden = goal.kickoff === null;
  }

  function showDemos(demos, shown) {
    if (demos.length === calls.size && demos.every((demo) => calls.has(demo))) return;
    const teamOf = (player) => (shown.find((other) => other.player === player) || players[player]).team;
    for (const [demo, call] of calls) {
      if (demos.includes(demo)) continue;
      call.remove();
      calls.delete(demo);
    }
    for (const demo of demos) {
      if (!calls.has(demo)) {
        const call = create('p', '');
        const name = (player) => create('b', teamName(teamOf(player)), players[player].name);
        call.append(name(demo.attacker), ' demolished ', name(demo.victim));
        calls.set(demo, call);
      }
      element('demos').append(calls.get(demo)); // This moves earlier ones, to keep the order.
    }
  }

  playback.goals.forEach((scored, i) => {
    const marker = create('button', `marker ${teamName(scored.team)}`);
    marker.type = 'button';
    marker.style.setProperty('--at', playback.duration ? scored.t / playback.duration : 0);
    const time = clockText(Math.floor(scored.t / 1000));
    const team = TEAM_NAMES[scored.team];
    marker.title = scored.name ? `${scored.name} scores for ${team.toLowerCase()} at ${time}` : `${team} scores at ${time}`;
    marker.setAttribute('aria-label', marker.title);
    const kickoff = (i > 0 && playback.goals[i - 1].kickoff) || 0;
    marker.addEventListener('click', () => seek(Math.max(kickoff, scored.t - LEAD_UP)));
    element('markers').append(marker);
  });
  element('skip').addEventListener('click', () => {
    if (goal !== null && goal.kickoff !== null) seek(goal.kickoff);
  });
  element('blue-players').tHead.hidden = element('orange-players').tHead.hidden = !hasStats;
  // Without anything to list beside it, the field gets the whole width.
  const hasTeams = [...players, ...timeline.tracks].some(({ team }) => team === 0 || team === 1);
  document.body.classList.toggle('bare', !hasTeams || !(hasBoost || hasStats));

  return {
    render(state) {
      setText(element('blue'), String(state.score ? state.score.blue : 0));
      setText(element('orange'), String(state.score ? state.score.orange : 0));
      showClock(state.clock);
      element('countdown').hidden = state.countdown === null;
      setText(element('countdown'), state.countdown === 0 ? 'Go' : String(state.countdown));
      showGoal(state.goal);
      showDemos(state.demos, state.players);
      showPlayers(state.players);
    },
  };
}

function clockText(seconds) {
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

if (typeof module !== 'undefined') module.exports = { clockText, createBroadcast };
