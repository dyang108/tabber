import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import * as engine from '../dist/engine.js';

// Exercise the actual app event handlers without a browser or audio device.
const app = readFileSync(new URL('../dist/app.js', import.meta.url), 'utf8').replace(/^import .*\n/, '');
const html = readFileSync(new URL('../dist/index.html', import.meta.url), 'utf8');
class Element {
  value = ''; min = 0; max = 1000; dataset = {}; listeners = new Map();
  style = { setProperty() {} }; attributes = {}; children = [];
  clientWidth = 1000; scrollLeft = 0;
  classList = { add() {}, remove() {}, toggle() {} };
  setAttribute(name, value) { this.attributes[name] = value; }
  addEventListener(name, callback) {
    if (!this.listeners.has(name)) this.listeners.set(name, []);
    this.listeners.get(name).push(callback);
  }
  async fire(type, data = {}) {
    for (const callback of this.listeners.get(type) || []) {
      await callback({ target: this, button: 0, pointerId: 1, preventDefault() {}, ...data });
    }
  }
  dispatchEvent(event) { for (const callback of this.listeners.get(event.type) || []) callback(event); }
  replaceChildren(...children) { this.children = children; }
  append(child) { this.children.push(child); }
  closest() { return null; }
  getBoundingClientRect() { return { left: 100, width: 1000 }; }
  setPointerCapture() {}
  hasPointerCapture() { return true; }
  releasePointerCapture() {}
  focus() {}
}
function studio({ suspended = false, saved = null } = {}) {
  const elements = new Map([...html.matchAll(/id="([^"]+)"/g)].map(m => [m[1], new Element()]));
  for (const el of elements.values()) el.parentElement = new Element();
  const window = new Element();
  let resumeAudio;
  const playedBuffers = [];
  class Audio {
    currentTime = 0; sampleRate = 8000; state = suspended ? 'suspended' : 'running'; destination = {};
    resume() { return new Promise(resolve => { resumeAudio = () => { this.state = 'running'; resolve(); }; }); }
    createGain() { return { gain: { value: 0, cancelScheduledValues() {}, setValueAtTime() {} }, connect() {}, disconnect() {} }; }
    createBiquadFilter() { return { frequency: {}, Q: {}, gain: {}, connect() {} }; }
    createDynamicsCompressor() { return { threshold: {}, ratio: {}, connect() {} }; }
    createBuffer(_, length, sampleRate) { const samples = new Float32Array(length); return { length, sampleRate, getChannelData: () => samples }; }
    createBufferSource() { return { connect() {}, start() { playedBuffers.push(this.buffer); }, stop() {} }; }
  }
  window.AudioContext = Audio;
  const document = {
    getElementById: id => elements.get(id), querySelectorAll: () => [],
    createElement: () => new Element(), querySelector: () => new Element(), addEventListener() {}
  };
  vm.runInNewContext(app, {
    ...engine, Event: class { constructor(type) { this.type = type; } }, document, window, localStorage: { getItem() { return saved && JSON.stringify(saved); } },
    setTimeout() {}, clearTimeout() {}, setInterval() {}, clearInterval() {},
    requestAnimationFrame() {}, cancelAnimationFrame() {}
  });
  return { get: id => elements.get(id), window, playedBuffers, resumeAudio: () => resumeAudio() };
}
const settled = () => new Promise(resolve => setImmediate(resolve));
const isPlaying = ui => ui.get('play').attributes['aria-label'] === 'Pause playback';

test('both sliders seek while paused and preserve the paused state', async () => {
  const ui = studio();
  for (const id of ['seek', 'roll-seek']) {
    const slider = ui.get(id);
    await slider.fire('pointerdown'); slider.value = 750; await slider.fire('input');
    await ui.window.fire('pointerup');
    assert.equal(isPlaying(ui), false);
    assert.equal(ui.get('seek').value, 750);
    assert.equal(ui.get('roll-seek').value, 750);
    assert.equal(ui.get('playhead').style.left, '75%');
    assert.match(ui.get('position-label').textContent, /BAR 4/);
  }
});

test('dragging during playback pauses until release, then resumes at the chosen position', async () => {
  const ui = studio();
  await ui.get('play').fire('click'); assert.equal(isPlaying(ui), true);
  await ui.get('roll-seek').fire('pointerdown');
  for (const value of [200, 400, 600]) {
    ui.get('roll-seek').value = value; await ui.get('roll-seek').fire('input');
    assert.equal(isPlaying(ui), false);
  }
  await ui.window.fire('pointerup'); await settled();
  assert.equal(isPlaying(ui), true);
  assert.equal(ui.get('seek').value, 600);
  // Reaching the end stays at the end instead of jumping back to the start.
  await ui.get('seek').fire('pointerdown'); ui.get('seek').value = 1000;
  await ui.get('seek').fire('input'); await ui.window.fire('pointerup');
  assert.equal(isPlaying(ui), false);
  assert.equal(ui.get('roll-seek').value, 1000);
});

test('dragging between notes clamps to the strip and Stop cancels a pending resume', async () => {
  const ui = studio(), roll = ui.get('note-roll');
  await roll.fire('pointerdown', { clientX: 350 });
  assert.equal(ui.get('seek').value, 250);
  await roll.fire('pointermove', { clientX: 1300 });
  assert.equal(ui.get('seek').value, 1000);
  await roll.fire('pointermove', { clientX: 0 });
  assert.equal(ui.get('seek').value, 0);
  await ui.window.fire('pointerup');
  await ui.get('play').fire('click');
  await roll.fire('pointerdown', { clientX: 600 });
  await ui.get('stop').fire('click'); await ui.window.fire('pointerup');
  assert.equal(isPlaying(ui), false);
  assert.equal(ui.get('seek').value, 0);
});

test('Stop prevents a delayed audio initialization from starting playback', async () => {
  const ui = studio({ suspended: true });
  const pending = ui.get('play').fire('click');
  await ui.get('stop').fire('click'); ui.resumeAudio(); await pending;
  assert.equal(isPlaying(ui), false);
});

test('capo and tone controls update the app and note preview pitches', async () => {
  const ui = studio();
  ui.get('tab-input').value = 'Capo: 2\n' + engine.GUITAR_EXAMPLE;
  await ui.get('tab-input').fire('input');
  assert.match(ui.get('tab-meta').textContent, /Capo 2/);
  const original = engine.parseTab(engine.GUITAR_EXAMPLE).notes[0];
  assert.match(ui.get('note-layer').children[0].title, new RegExp(engine.noteName(original.midi + 2)));
  ui.get('capo').value = '0'; await ui.get('capo').fire('change');
  assert.match(ui.get('tab-meta').textContent, /No capo/);
  assert.match(ui.get('note-layer').children[0].title, new RegExp(engine.noteName(original.midi)));
  for (const tone of ['clean', 'acoustic']) {
    ui.get('tone').value = tone; await ui.get('tone').fire('change');
    assert.ok(ui.get('tone-description').textContent);
    assert.equal(ui.get('tone').value, tone);
  }
});

test('dragging a note edge changes its actual audible duration, snaps, and clamps before the next attack', async () => {
  const ui = studio(), note = ui.get('note-layer').children[0], handle = note.children[1];
  // The bass example's first note starts on beat 0; its next same-string note is beat 1.5.
  await handle.fire('pointerdown', { clientX: 100, stopPropagation() {} });
  await handle.fire('pointermove', { clientX: 69 }); // 31px / 62.5px per beat = roughly half a beat shorter.
  await handle.fire('pointerup');
  assert.equal(handle.attributes['aria-valuenow'], 1);
  await note.children[0].fire('click');
  assert.equal(ui.playedBuffers.at(-1).length, 5000, '1 beat at 96 BPM and 8 kHz');
  await handle.fire('pointerdown', { clientX: 100, stopPropagation() {} });
  await handle.fire('pointermove', { clientX: 1000 }); await handle.fire('pointerup');
  assert.equal(handle.attributes['aria-valuenow'], 1.5, 'cannot overlap the next note on this string');
  assert.equal(ui.get('reset-lengths').disabled, false);
  await ui.get('reset-lengths').fire('click');
  assert.equal(ui.get('note-layer').children[0].children[1].attributes['aria-valuenow'], 1.5);
});

test('note resizing pauses playback until release and cancellation or Stop discards an unfinished edit', async () => {
  const ui = studio(), handle = ui.get('note-layer').children[0].children[1];
  await ui.get('play').fire('click');
  await handle.fire('pointerdown', { clientX: 100, stopPropagation() {} });
  await handle.fire('pointermove', { clientX: 69 });
  assert.equal(isPlaying(ui), false);
  await handle.fire('pointerup'); await settled(); assert.equal(isPlaying(ui), true);
  await handle.fire('pointerdown', { clientX: 100, stopPropagation() {} });
  await handle.fire('pointermove', { clientX: 60 }); await handle.fire('pointercancel');
  assert.equal(handle.attributes['aria-valuenow'], 1); assert.equal(isPlaying(ui), false);
  await ui.get('play').fire('click'); await handle.fire('pointerdown', { clientX: 100, stopPropagation() {} });
  await handle.fire('pointermove', { clientX: 69 }); await ui.get('stop').fire('click'); await handle.fire('pointerup');
  assert.equal(handle.attributes['aria-valuenow'], 1); assert.equal(isPlaying(ui), false);
});

test('custom lengths restore from drafts, survive capo changes, support keyboard edits, and clear on source edits', async () => {
  const original = engine.parseTab(engine.BASS_EXAMPLE).notes[0];
  const ui = studio({saved:{text:engine.BASS_EXAMPLE,durations:{[engine.noteKey(original)]:.5}}});
  let handle = ui.get('note-layer').children[0].children[1];
  assert.equal(handle.attributes['aria-valuenow'], .5);
  ui.get('capo').value = '2'; await ui.get('capo').fire('change');
  handle = ui.get('note-layer').children[0].children[1];
  assert.equal(handle.attributes['aria-valuenow'], .5);
  await handle.fire('keydown', {key:'ArrowRight',stopPropagation(){}});
  assert.equal(handle.attributes['aria-valuenow'], .75);
  await ui.get('tab-input').fire('input');
  assert.equal(ui.get('note-layer').children[0].children[1].attributes['aria-valuenow'], 1.5);
});
