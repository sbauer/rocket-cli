'use strict';

(() => {
  const STEP = 5000; // How far the arrow keys go, in milliseconds.
  const element = (id) => document.getElementById(id);
  const timeline = JSON.parse(element('timeline').textContent);
  const playback = createPlayback(timeline);
  const renderer = createRenderer(element('field'), timeline);
  const view3d = createView3d(element('scene'), element('names'), timeline);
  const camera = element('camera');
  const quality = element('quality');
  let auto = createAutoQuality();
  let in3d = false;
  const broadcast = createBroadcast(timeline, playback, seek);
  const button = element('play');
  const scrubber = element('scrubber');
  const speed = element('speed');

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
      move(time + elapsed * Number(speed.value));
      if (time >= playback.duration) setPlaying(false);
    }
    if (in3d && playing && quality.value === 'auto' && gap < 500 && auto.add(gap)) resize3d();
    if (changed) {
      changed = false;
      show();
    }
    requestAnimationFrame(frame);
  }

  function resize3d() {
    const name = quality.value === 'auto' ? auto.name : quality.value;
    const { clientWidth, clientHeight } = element('scene');
    const ratio = window.devicePixelRatio || 1;
    view3d.setQuality(name);
    view3d.resize(clientWidth, clientHeight, QUALITIES[name].scale * ratio, ratio);
    quality.options[0].textContent = quality.value === 'auto' ? `Auto (${name})` : 'Auto';
    changed = true;
  }

  function switchView() {
    if (!view3d) return;
    in3d = !in3d;
    element('view3d').hidden = !in3d;
    element('view').textContent = in3d ? '2D' : '3D';
    if (in3d) resize3d();
    changed = true;
  }

  function chooseCamera(value) {
    camera.value = value;
    view3d.camera = /^\d+$/.test(value) ? Number(value) : value;
    changed = true;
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
    camera: () => in3d && chooseCamera(camera.options[(camera.selectedIndex + 1) % camera.options.length].value),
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
  scrubber.max = playback.duration;
  scrubber.addEventListener('input', () => seek(Number(scrubber.value)));
  element('duration').textContent = timeText(playback.duration);
  element('notice').hidden = fieldOf(timeline.map) !== null;

  element('view').hidden = !view3d;
  element('view').addEventListener('click', switchView);
  (timeline.players || []).forEach(({ name }, player) => camera.add(new Option(name, player)));
  camera.add(new Option('Free', 'free'));
  camera.addEventListener('change', () => chooseCamera(camera.value));
  quality.addEventListener('change', () => {
    auto = createAutoQuality();
    resize3d();
  });
  const surface = element('names');
  surface.addEventListener('pointerdown', (event) => surface.setPointerCapture(event.pointerId));
  surface.addEventListener('pointermove', (event) => {
    if (!surface.hasPointerCapture(event.pointerId)) return;
    view3d.turn(event.movementX, event.movementY);
    chooseCamera('free');
  });
  surface.addEventListener('wheel', (event) => {
    event.preventDefault();
    view3d.zoom(Math.exp(event.deltaY * 0.001));
    chooseCamera('free');
  }, { passive: false });

  document.documentElement.style.setProperty('--aspect', renderer.aspect);
  new ResizeObserver(() => {
    renderer.resize();
    if (in3d) resize3d();
    show();
  }).observe(element('field'));
  setPlaying(!matchMedia('(prefers-reduced-motion: reduce)').matches);
  requestAnimationFrame(frame);
})();
