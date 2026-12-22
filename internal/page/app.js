'use strict';

(() => {
  const STEP = 5000; // How far the arrow keys go, in milliseconds.
  const element = (id) => document.getElementById(id);
  const timeline = JSON.parse(element('timeline').textContent);
  const playback = createPlayback(timeline);
  const renderer = createRenderer(element('field'), timeline);
  const broadcast = createBroadcast(timeline, playback, seek);
  const button = element('play');
  const scrubber = element('scrubber');
  const speed = element('speed');
  const view = element('view');

  let view3d = null; // Created when a viewer first wants to see it.
  let in3d = false;
  let time = 0;
  let playing = false;
  let changed = false; // The first resize shows the start.
  let lastFrame = null;
  let sought = { time: 0, at: 0 }; // Where the viewer last went, and when.
  let pointing = false; // Whether a pointer was used last, and not the keyboard.

  const timeText = (milliseconds) => clockText(Math.floor(milliseconds / 1000));

  function setPlaying(next) {
    if (next && time >= playback.duration) seek(0);
    playing = next;
    button.classList.toggle('playing', playing);
    button.setAttribute('aria-label', playing ? 'Pause' : 'Play');
  }

  function move(next) {
    time = Math.max(0, Math.min(playback.duration, next));
    changed = true;
  }

  function seek(next) {
    move(next);
    sought = { time, at: performance.now() };
  }

  function show() {
    const state = playback.stateAt(time);
    if (in3d) view3d.render(state);
    else renderer.render(state);
    broadcast.render(state);
    const text = timeText(time);
    if (element('time').textContent !== text) element('time').textContent = text;
    scrubber.value = time;
    scrubber.setAttribute('aria-valuetext', `${text} of ${timeText(playback.duration)}`);
    scrubber.style.setProperty('--played', `${playback.duration ? (100 * time) / playback.duration : 0}%`);
  }

  function frame(now) {
    // A hidden tab gets no frames, and playback should not skip that time.
    const gap = lastFrame === null ? 0 : now - lastFrame;
    const elapsed = Math.min(100, gap);
    lastFrame = now;
    if (playing) {
      if (in3d && gap < 500) view3d.played(gap);
      move(time + elapsed * Number(speed.value));
      if (time >= playback.duration) setPlaying(false);
    }
    if (changed) {
      changed = false;
      show();
    }
    requestAnimationFrame(frame);
  }

  function setView(next) {
    in3d = next;
    element('view3d').hidden = !in3d;
    view.setAttribute('aria-pressed', in3d);
    if (in3d) view3d.resize();
    changed = true;
  }

  function no3d() {
    view3d = null;
    view.disabled = true;
    view.title = 'This browser cannot draw in 3D';
    setView(false);
  }

  function switchView() {
    if (view.disabled) return;
    if (!view3d) {
      const parts = { scene: element('scene'), names: element('names'), camera: element('camera'), quality: element('quality') };
      parts.scene.addEventListener('webglcontextlost', no3d);
      view3d = createView3d(parts, timeline, () => { changed = true; }, no3d);
      if (!view3d) {
        no3d();
        return;
      }
    }
    setView(!in3d);
  }

  const seekGoal = (goal) => goal && seek(goal.from);
  function changeSpeed(step) {
    speed.selectedIndex = Math.max(0, Math.min(speed.options.length - 1, speed.selectedIndex + step));
  }
  const actions = {
    play: () => setPlaying(!playing),
    back: () => seek(time - STEP),
    forward: () => seek(time + STEP),
    start: () => seek(0),
    end: () => seek(playback.duration),
    previousGoal: () => seekGoal(goalBefore(playback.goals, time, sought.time, performance.now() - sought.at)),
    nextGoal: () => seekGoal(goalAfter(playback.goals, time)),
    skip: () => broadcast.skip(),
    slower: () => changeSpeed(-1),
    faster: () => changeSpeed(1),
    view: switchView,
    camera: () => in3d && view3d.nextCamera(),
  };
  document.addEventListener('keydown', (event) => {
    pointing = false;
    handleKey(event, actions);
  });

  // After a click the keys work for the whole page again, instead of for the
  // control that was clicked.
  document.addEventListener('pointerdown', () => { pointing = true; }, true);
  for (const type of ['click', 'change']) {
    document.addEventListener(type, ({ target }) => {
      const control = target.closest(type === 'click' ? 'button' : 'select');
      if (pointing && control) control.blur();
    });
  }

  button.addEventListener('click', actions.play);
  view.addEventListener('click', switchView);
  scrubber.max = playback.duration;
  scrubber.addEventListener('input', () => seek(Number(scrubber.value)));
  element('duration').textContent = timeText(playback.duration);
  element('notice').hidden = fieldOf(timeline.map) !== null;

  document.documentElement.style.setProperty('--aspect', renderer.aspect);
  const resized = new ResizeObserver(() => {
    renderer.resize();
    if (in3d) view3d.resize();
    show();
  });
  // The 3D view fills the stage, whose size can change without the field's.
  for (const id of ['field', 'view3d']) resized.observe(element(id));
  setPlaying(!matchMedia('(prefers-reduced-motion: reduce)').matches);
  requestAnimationFrame(frame);
})();
