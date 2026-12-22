'use strict';

(() => {
  const element = (id) => document.getElementById(id);
  const timeline = JSON.parse(element('timeline').textContent);
  const playback = createPlayback(timeline);
  const renderer = createRenderer(element('field'), timeline);
  const broadcast = createBroadcast(timeline, playback, seek);
  const button = element('play');
  const scrubber = element('scrubber');
  const speed = element('speed');

  let time = 0;
  let playing = false;
  let changed = false; // The first resize shows the start.
  let lastFrame = null;

  const timeText = (milliseconds) => clockText(Math.floor(milliseconds / 1000));

  function setPlaying(next) {
    if (next && time >= playback.duration) time = 0;
    playing = next;
    button.classList.toggle('playing', playing);
    button.setAttribute('aria-label', playing ? 'Pause' : 'Play');
  }

  function seek(next) {
    time = next;
    changed = true;
  }

  function show() {
    const state = playback.stateAt(time);
    renderer.render(state);
    broadcast.render(state);
    const text = timeText(time);
    if (element('time').textContent !== text) element('time').textContent = text;
    scrubber.value = time;
    scrubber.setAttribute('aria-valuetext', `${text} of ${timeText(playback.duration)}`);
    scrubber.style.setProperty('--played', `${playback.duration ? (100 * time) / playback.duration : 0}%`);
  }

  function frame(now) {
    // A hidden tab gets no frames, and playback should not skip that time.
    const elapsed = lastFrame === null ? 0 : Math.min(100, now - lastFrame);
    lastFrame = now;
    if (playing) {
      seek(Math.min(playback.duration, time + elapsed * Number(speed.value)));
      if (time >= playback.duration) setPlaying(false);
    }
    if (changed) {
      changed = false;
      show();
    }
    requestAnimationFrame(frame);
  }

  button.addEventListener('click', () => setPlaying(!playing));
  scrubber.max = playback.duration;
  scrubber.addEventListener('input', () => seek(Number(scrubber.value)));
  element('duration').textContent = timeText(playback.duration);
  element('notice').hidden = hasStandardField(timeline.map);

  document.documentElement.style.setProperty('--aspect', renderer.aspect);
  new ResizeObserver(() => {
    renderer.resize();
    show();
  }).observe(element('field'));
  setPlaying(!matchMedia('(prefers-reduced-motion: reduce)').matches);
  requestAnimationFrame(frame);
})();
