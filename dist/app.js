import { BASS_EXAMPLE, GUITAR_EXAMPLE, parseTab, noteName, noteKey, audioBus, scheduleNote, encodeWav } from './engine.js';

const $ = id => document.getElementById(id);
const all = selector => [...document.querySelectorAll(selector)];
const POWER_EXAMPLE = `e|--------------------------------|--------------------------------|
B|--------------------------------|--------------------------------|
G|--------------------------------|--------------------------------|
D|2-------2-------5-------7-------|2-------2-------7-------5-------|
A|2-------2-------5-------7-------|2-------2-------7-------5-------|
E|0-------0-------3-------5-------|0-------0-------5-------3-------|`;
const examples = {
  bass: { text: BASS_EXAMPLE, name: 'A little low end', instrument: 'bass', tone: 'warm' },
  guitar: { text: GUITAR_EXAMPLE, name: 'Sunday strings', instrument: 'guitar', tone: 'acoustic' },
  power: { text: POWER_EXAMPLE, name: 'Make some noise', instrument: 'guitar', tone: 'drive' }
};
const state = { instrument: 'bass', tone: 'warm', tempo: 96, volume: .7, tuning: 'standard', capo: 'auto', loop: false, metronome: false, durations: {} };
let parsed, context, bus, running = false, pausedBeat = 0, anchor = 0, nextNote = 0, cycle = 0, nextClick = 0;
let interval, animation, saveTimer, toastTimer, previousDetected, loadingAudio = false;
const sources = new Set();
let noteElements = [];
let scrubbing = null, playbackRequest = 0;
let lengthDrag = null;
const secondsPerBeat = () => 60 / state.tempo;
const time = seconds => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;
const getPosition = () => running ? Math.max(pausedBeat, (context.currentTime - anchor) / secondsPerBeat()) : pausedBeat;
const currentBeat = () => parsed ? (state.loop && running ? getPosition() % parsed.beats : Math.min(getPosition(), parsed.beats)) : 0;
const setFill = input => input.style.setProperty('--fill', `${(Number(input.value) - Number(input.min)) / (Number(input.max) - Number(input.min)) * 100}%`);

function toast(message) {
  $('toast').textContent = message; $('toast').classList.add('visible');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => $('toast').classList.remove('visible'), 3500);
}
function save() {
  clearTimeout(saveTimer);
  $('save-state').textContent = 'Saving…';
  saveTimer = setTimeout(() => {
    try {
      localStorage.setItem('tabber-session-v1', JSON.stringify({ ...state, text: $('tab-input').value, name: $('session-name').value }));
      $('save-state').innerHTML = '<svg><use href="#i-check"/></svg> Saved on this device';
    } catch { $('save-state').textContent = 'Device storage unavailable'; }
  }, 400);
}
function updateLines() {
  $('line-numbers').replaceChildren(...$('tab-input').value.split('\n').map((_, i) => {
    const line = document.createElement('span'); line.textContent = String(i + 1).padStart(2, '0'); return line;
  }));
}
function updateInstrument() {
  all('[data-instrument]').forEach(el => {
    const active = el.dataset.instrument === state.instrument;
    el.classList.toggle('active', active); el.setAttribute('aria-pressed', active);
  });
  $('detected-badge').textContent = parsed?.detected === state.instrument ? 'AUTO-DETECTED' : 'CUSTOM VOICE';
}
function syncControls() {
  $('tone').value = state.tone; $('tuning').value = state.tuning; $('capo').value = state.capo;
  $('tempo').value = state.tempo; $('tempo-range').value = state.tempo;
  $('volume').value = state.volume * 100;
  $('tone-description').textContent = { clean: 'A clear, balanced electric tone.', acoustic: 'A natural pluck with a warm, woody body.', warm: 'A full, mellow pluck. Right in the pocket.', bright: 'A crisp attack, with a little extra sparkle.', drive: 'A gritty edge. Give that riff some character.' }[state.tone];
  for (const name of ['loop', 'metronome']) {
    $(name).classList.toggle('active', state[name]); $(name).setAttribute('aria-pressed', state[name]);
  }
  $('mute').classList.toggle('active', state.volume === 0); $('mute').setAttribute('aria-pressed', state.volume === 0);
  all('input[type=range]').forEach(setFill); updateInstrument();
}
function parse() {
  stop(); updateLines();
  try {
    parsed = parseTab($('tab-input').value, { tuning: state.tuning, capo: state.capo, durations: state.durations });
    if (previousDetected !== parsed.detected) state.instrument = parsed.detected;
    previousDetected = parsed.detected;
    $('parse-status').innerHTML = '<span class="status-dot"></span> Tab looks good';
    $('parse-status').parentElement.classList.remove('error');
    $('tab-meta').textContent = `${parsed.stringCount} strings · ${parsed.bars} bars · ${state.tuning === 'drop-d' ? 'Drop D' : 'As written'} · ${parsed.capo ? `Capo ${parsed.capo}` : 'No capo'}`;
    $('rhythm-label').textContent = `${parsed.hasCount ? 'Count row sets the rhythm' : 'Spacing sets the rhythm'} · ${parsed.meter}`;
    $('notes-label').textContent = `${parsed.notes.length} notes, one good idea.`;
    $('play').disabled = false; $('export').disabled = false; $('seek').disabled = false; $('roll-seek').disabled = false;
    $('total-time').textContent = time(parsed.beats * secondsPerBeat());
    drawRoll(); updateInstrument(); updatePosition();
  } catch (error) {
    parsed = null;
    const status = $('parse-status'); status.textContent = error.message;
    status.parentElement.classList.add('error'); $('tab-meta').textContent = '';
    $('play').disabled = true; $('export').disabled = true; $('seek').disabled = true; $('roll-seek').disabled = true;
    $('bar-labels').replaceChildren(); $('string-lines').replaceChildren(); $('note-layer').replaceChildren();
    $('playhead').style.display = 'none'; $('notes-label').textContent = 'Your next riff starts here.';
    $('rhythm-label').textContent = 'Add a tab to get started';
    $('total-time').textContent = '0:00'; $('position-label').textContent = 'NO TAB YET';
    noteElements = [];
    $('reset-lengths').disabled = true;
  }
}
function drawRoll() {
  const roll = $('note-roll');
  roll.style.minWidth = `${Math.max(500, parsed.beats * 64)}px`;
  const rowGap = parsed.stringCount === 6 ? 23 : 29;
  roll.style.height = `${45 + parsed.stringCount * rowGap}px`;
  $('bar-labels').replaceChildren(...Array.from({ length: parsed.bars }, (_, i) => {
    const div = document.createElement('div'); div.textContent = String(i + 1).padStart(2, '0'); div.style.height = `${35 + parsed.stringCount * rowGap}px`; return div;
  }));
  $('string-lines').replaceChildren(...parsed.labels.map((label, i) => {
    const line = document.createElement('div'); line.className = 'string-line'; line.style.top = `${43 + i * rowGap}px`;
    const text = document.createElement('span'); text.className = 'string-label'; text.textContent = label; line.append(text); return line;
  }));
  noteElements = parsed.notes.map(note => {
    const el = document.createElement('div'); el.className = 'fret-note';
    el.style.left = `${note.beat / parsed.beats * 100}%`; el.style.top = `${43 + note.string * rowGap}px`;
    const preview = document.createElement('button'); preview.className = 'fret-preview'; preview.textContent = note.muted ? 'x' : note.fret;
    preview.setAttribute('aria-label', `Preview ${noteName(note.midi)}, fret ${note.fret}`);
    preview.addEventListener('click', () => previewNote(note));
    const handle = document.createElement('span'); handle.className = 'fret-resize'; handle.tabIndex = 0;
    handle.setAttribute('role', 'slider'); handle.setAttribute('aria-label', `${noteName(note.midi)} length, string ${parsed.labels[note.string]}, beat ${note.beat + 1}`);
    handle.setAttribute('aria-orientation', 'horizontal');
    handle.title = 'Drag to resize · arrow keys adjust by ¼ beat · Shift adjusts by 1 beat';
    el.append(preview); el.append(handle);
    handle.addEventListener('pointerdown', event => beginLengthDrag(event, note, el, handle));
    handle.addEventListener('pointermove', moveLengthDrag);
    handle.addEventListener('pointerup', event => endLengthDrag(event));
    handle.addEventListener('pointercancel', event => endLengthDrag(event, true));
    handle.addEventListener('lostpointercapture', event => endLengthDrag(event, true));
    handle.addEventListener('keydown', event => {
      if (!['ArrowLeft','ArrowRight','ArrowUp','ArrowDown','Home','End'].includes(event.key)) return;
      event.preventDefault(); event.stopPropagation();
      const resume = running || loadingAudio; pause();
      const maximum = maxNoteLength(note);
      const delta = (['ArrowLeft','ArrowDown'].includes(event.key) ? -1 : 1) * (event.shiftKey ? 1 : .25);
      note.duration = clampNoteLength(note, event.key === 'Home' ? .25 : event.key === 'End' ? maximum : note.duration + delta);
      state.durations[noteKey(note)] = note.duration;
      updateNoteLength(note, el, handle); $('note-length-status').textContent = `${noteName(note.midi)} · ${note.duration} beats`; save();
      if (resume) play();
    });
    updateNoteLength(note, el, handle); return el;
  });
  $('note-layer').replaceChildren(...noteElements); $('playhead').style.display = '';
  $('note-length-status').textContent = 'Drag a note’s right edge to change its length. Click its fret to preview.';
  $('reset-lengths').disabled = !Object.keys(state.durations).length;
}

function maxNoteLength(note) {
  const next = parsed.notes.find(candidate => candidate.string === note.string && candidate.beat > note.beat);
  return Math.max(.25, (next?.beat ?? parsed.beats) - note.beat);
}
function clampNoteLength(note, value) { return Math.min(maxNoteLength(note), Math.max(.25, Math.round(value * 4) / 4)); }
function updateNoteLength(note, element, handle) {
  element.style.width = `max(14px, calc(${note.duration / parsed.beats * 100}% - 2px))`;
  element.title = `${noteName(note.midi)} · ${parsed.labels[note.string]} string · fret ${note.fret} · bar ${note.bar + 1} · ${note.duration} beats`;
  handle.setAttribute('aria-valuemin', '.25'); handle.setAttribute('aria-valuemax', maxNoteLength(note));
  handle.setAttribute('aria-valuenow', note.duration); handle.setAttribute('aria-valuetext', `${note.duration} beats`);
  element.classList.toggle('custom-length', Object.hasOwn(state.durations, noteKey(note)));
  $('reset-lengths').disabled = !Object.keys(state.durations).length;
}
function beginLengthDrag(event, note, element, handle) {
  if (event.button !== 0 || lengthDrag || scrubbing) return;
  event.preventDefault(); event.stopPropagation();
  const resume = running || loadingAudio; pause();
  lengthDrag = { note, element, handle, pointer: event.pointerId, startX: event.clientX, duration: note.duration, resume, moved: false,
    pixelsPerBeat: $('note-roll').getBoundingClientRect().width / parsed.beats };
  handle.setPointerCapture(event.pointerId); handle.focus({ preventScroll: true });
  element.classList.add('resizing');
  $('note-length-status').textContent = `${noteName(note.midi)} · ${note.duration} beats · drag left or right to resize`;
}
function moveLengthDrag(event) {
  if (!lengthDrag || event.pointerId !== lengthDrag.pointer) return;
  const drag = lengthDrag, delta = event.clientX - drag.startX;
  if (!drag.moved && Math.abs(delta) < 3) return;
  drag.moved = true;
  drag.note.duration = clampNoteLength(drag.note, drag.duration + delta / drag.pixelsPerBeat);
  updateNoteLength(drag.note, drag.element, drag.handle);
  $('note-length-status').textContent = `${noteName(drag.note.midi)} · ${drag.note.duration} beats · snaps to ¼ beat`;
}
function endLengthDrag(event, cancel = false) {
  if (!lengthDrag || (event && event.pointerId !== lengthDrag.pointer)) return;
  const drag = lengthDrag; lengthDrag = null; drag.element.classList.remove('resizing');
  if (cancel || !drag.moved) drag.note.duration = drag.duration;
  else { state.durations[noteKey(drag.note)] = drag.note.duration; save(); }
  updateNoteLength(drag.note, drag.element, drag.handle);
  $('note-length-status').textContent = `${noteName(drag.note.midi)} · ${drag.note.duration} beats${cancel ? ' · resize canceled' : ''}`;
  if (drag.handle.hasPointerCapture(drag.pointer)) drag.handle.releasePointerCapture(drag.pointer);
  if (!cancel && drag.resume) play();
}
async function ensureAudio() {
  const Audio = window.AudioContext || window.webkitAudioContext;
  if (!Audio) throw Error('This browser does not support audio playback. Try a recent version of Chrome, Safari, or Firefox.');
  if (!context) context = new Audio();
  if (context.state === 'suspended') await context.resume();
}
function makeBus() { return audioBus(context, state.volume, state.instrument, state.tone); }
function track(source) { sources.add(source); source.onended = () => sources.delete(source); }
function silence() {
  clearInterval(interval); cancelAnimationFrame(animation);
  sources.forEach(source => { try { source.stop(); } catch { /* already ended */ } }); sources.clear();
  if (bus) { bus.gain.gain.cancelScheduledValues(context.currentTime); bus.gain.gain.setValueAtTime(0, context.currentTime); }
}
async function previewNote(note) {
  try {
    await ensureAudio(); const previewBus = makeBus();
    const source = scheduleNote(context, previewBus, note, context.currentTime, secondsPerBeat(), state);
    track(source); source.onended = () => { sources.delete(source); previewBus.gain.disconnect(); };
  } catch (error) { toast(error.message); }
}
function click(when, strong) {
  const source = context.createOscillator(), gain = context.createGain();
  source.type = 'sine'; source.frequency.value = strong ? 1400 : 950;
  gain.gain.setValueAtTime(.16, when); gain.gain.exponentialRampToValueAtTime(.0001, when + .045);
  source.connect(gain); gain.connect(bus.input); source.start(when); source.stop(when + .05); track(source);
}
function schedule() {
  if (!running || !parsed) return;
  const horizon = context.currentTime + .22;
  const spb = secondsPerBeat();
  let safety = 0;
  while (safety++ < 400) {
    if (nextNote >= parsed.notes.length) {
      if (!state.loop) break;
      nextNote = 0; cycle++;
    }
    const note = parsed.notes[nextNote];
    const when = anchor + (note.beat + cycle * parsed.beats) * spb;
    if (when > horizon) break;
    if (when >= context.currentTime - .05) track(scheduleNote(context, bus, note, Math.max(when, context.currentTime), spb, state));
    nextNote++;
  }
  if (state.metronome) {
    while (anchor + nextClick * spb < horizon) {
      if (!state.loop && nextClick >= parsed.beats) break;
      const when = anchor + nextClick * spb;
      if (when >= context.currentTime) click(when, nextClick % parsed.beatsPerBar === 0);
      nextClick++;
    }
  } else nextClick = Math.ceil(getPosition());
}
function updatePlayButton() {
  $('play').innerHTML = running ? '<svg viewBox="0 0 24 24"><path d="M7 5h4v14H7zm7 0h4v14h-4z"/></svg><span>Pause</span><kbd>SPACE</kbd>' : '<svg><use href="#i-play"/></svg><span>Play tab</span><kbd>SPACE</kbd>';
  $('play').setAttribute('aria-label', running ? 'Pause playback' : 'Play tab');
  $('playback-badge').textContent = running ? 'NOW WE’RE RIFFING' : pausedBeat ? 'TAKE YOUR TIME' : 'READY WHEN YOU ARE';
  $('playback-badge').classList.toggle('playing', running);
}
function updatePosition() {
  if (!parsed) return;
  const beat = currentBeat();
  for (const id of ['seek', 'roll-seek']) {
    $(id).value = beat / parsed.beats * 1000; setFill($(id));
    $(id).setAttribute('aria-valuetext', `${time(beat * secondsPerBeat())} of ${time(parsed.beats * secondsPerBeat())}`);
  }
  $('current-time').textContent = time(beat * secondsPerBeat());
  $('position-label').textContent = `BAR ${Math.min(parsed.bars, Math.floor(beat / parsed.beatsPerBar) + 1)} / ${parsed.bars}`;
  $('playhead').style.left = `${beat / parsed.beats * 100}%`;
  noteElements.forEach((el, i) => el.classList.toggle('sounding', running && parsed.notes[i].beat <= beat && beat < parsed.notes[i].beat + parsed.notes[i].duration));
}
function frame() {
  if (!running) return;
  if (!state.loop && getPosition() >= parsed.beats) { stop(); return; }
  updatePosition();
  const scroll = document.querySelector('.roll-scroll');
  const x = currentBeat() / parsed.beats * $('note-roll').clientWidth;
  if (x < scroll.scrollLeft || x > scroll.scrollLeft + scroll.clientWidth - 60) scroll.scrollLeft = Math.max(0, x - 80);
  animation = requestAnimationFrame(frame);
}
async function play() {
  window.dispatchEvent(new Event('tabber-play'));
  if (!parsed || running) return;
  loadingAudio = true;
  const request = ++playbackRequest;
  try {
    await ensureAudio();
    if (!parsed || request !== playbackRequest) return;
    if (pausedBeat >= parsed.beats - .001) pausedBeat = 0;
    bus = makeBus(); anchor = context.currentTime + .06 - pausedBeat * secondsPerBeat();
    nextNote = parsed.notes.findIndex(n => n.beat >= pausedBeat - .001);
    if (nextNote < 0) nextNote = parsed.notes.length;
    cycle = 0; nextClick = Math.ceil(pausedBeat);
    running = true; updatePlayButton(); schedule(); interval = setInterval(schedule, 35); frame();
  } catch (error) { toast(error.message); } finally { if (request === playbackRequest) loadingAudio = false; }
}
function pause() {
  playbackRequest++; loadingAudio = false;
  if (!running) return;
  pausedBeat = currentBeat(); running = false; silence(); updatePlayButton(); updatePosition();
}
function stop() {
  endLengthDrag(null, true);
  playbackRequest++; loadingAudio = false; scrubbing = null; $('note-roll').classList.remove('scrubbing');
  running = false; pausedBeat = 0; silence(); updatePlayButton(); updatePosition();
}
function seek(beat) {
  const wasRunning = running; pause(); pausedBeat = Math.max(0, Math.min(beat, parsed?.beats || 0)); updatePosition(); if (wasRunning) play();
}
function changeSound(action) {
  const wasRunning = running; pause(); action(); syncControls(); save(); if (wasRunning) play();
}

$('play').addEventListener('click', () => running ? pause() : play());
$('stop').addEventListener('click', stop); $('restart').addEventListener('click', () => seek(0));
// Pause once per drag so repeated pointer moves never race audio restarts.
function beginScrub(event) {
  if (!parsed || event.button !== 0 || scrubbing || lengthDrag) return;
  scrubbing = { resume: running || loadingAudio, pointerId: event.pointerId };
  pause(); $('note-roll').classList.add('scrubbing');
}
function endScrub(event) {
  if (!scrubbing || event.pointerId !== scrubbing.pointerId) return;
  const resume = scrubbing.resume; scrubbing = null; $('note-roll').classList.remove('scrubbing');
  if (resume && parsed && pausedBeat < parsed.beats) play();
}
for (const id of ['seek', 'roll-seek']) {
  $(id).addEventListener('pointerdown', beginScrub);
  $(id).addEventListener('input', event => { if (parsed) seek(Number(event.target.value) / 1000 * parsed.beats); });
}
window.addEventListener('pointerup', endScrub);
window.addEventListener('pointercancel', endScrub);
window.addEventListener('blur', () => { endLengthDrag(null, true); scrubbing = null; $('note-roll').classList.remove('scrubbing'); pause(); });
const roll = $('note-roll');
let rollPointer = null;
function scrubRoll(event) {
  if (!parsed) return;
  const bounds = roll.getBoundingClientRect();
  seek((event.clientX - bounds.left) / bounds.width * parsed.beats);
}
roll.addEventListener('pointerdown', event => {
  if (!parsed || event.button !== 0 || event.target.closest('.fret-note, button, input')) return;
  event.preventDefault(); beginScrub(event);
  rollPointer = event.pointerId; roll.setPointerCapture(event.pointerId); scrubRoll(event);
});
roll.addEventListener('pointermove', event => { if (event.pointerId === rollPointer && scrubbing) scrubRoll(event); });
roll.addEventListener('lostpointercapture', event => { rollPointer = null; endScrub(event); });
$('tab-input').addEventListener('input', () => { state.durations = {}; parse(); save(); all('[data-example]').forEach(el => el.classList.remove('active')); });
$('tab-input').addEventListener('scroll', event => { $('line-numbers').scrollTop = event.target.scrollTop; });
$('tab-input').addEventListener('keydown', event => {
  if (event.key === 'Tab') {
    event.preventDefault(); const input = event.target;
    input.setRangeText('    ', input.selectionStart, input.selectionEnd, 'end'); state.durations = {}; parse(); save();
  }
});
$('session-name').addEventListener('input', save);
all('[data-instrument]').forEach(button => button.addEventListener('click', () => changeSound(() => { state.instrument = button.dataset.instrument; })));
$('tone').addEventListener('change', event => changeSound(() => { state.tone = event.target.value; }));
$('capo').addEventListener('change', event => { state.capo = event.target.value; parse(); save(); });
$('tuning').addEventListener('change', event => { state.tuning = event.target.value; parse(); save(); });
function tempo(value) {
  if (!Number.isFinite(value)) return;
  value = Math.max(40, Math.min(220, Math.round(value)));
  changeSound(() => { state.tempo = value; $('total-time').textContent = time((parsed?.beats || 0) * secondsPerBeat()); updatePosition(); });
}
$('tempo').addEventListener('change', event => tempo(Number(event.target.value)));
$('tempo-range').addEventListener('input', event => tempo(Number(event.target.value)));
for (const name of ['loop', 'metronome']) $(name).addEventListener('click', () => changeSound(() => { state[name] = !state[name]; }));
let beforeMute = .7;
function volume(value) {
  state.volume = value; if (bus) bus.gain.gain.setTargetAtTime(value, context.currentTime, .02);
  syncControls(); save();
}
$('volume').addEventListener('input', event => volume(Number(event.target.value) / 100));
$('mute').addEventListener('click', () => { if (state.volume) { beforeMute = state.volume; volume(0); } else volume(beforeMute); });
all('[data-example]').forEach(button => button.addEventListener('click', () => {
  const example = examples[button.dataset.example]; stop();
  $('tab-input').value = example.text; $('session-name').value = example.name;
  state.instrument = example.instrument; state.tone = example.tone; state.tuning = 'standard'; state.capo = 'auto'; state.durations = {};
  parse(); syncControls(); save();
  all('[data-example]').forEach(el => el.classList.toggle('active', el === button));
  toast(`${example.name} is ready to play.`);
}));
$('new-session').addEventListener('click', () => {
  stop(); state.capo = 'auto'; state.durations = {}; syncControls(); $('session-name').value = 'Untitled session';
  $('tab-input').value = 'G|--------------------------------|\nD|--------------------------------|\nA|--------------------------------|\nE|--------------------------------|';
  all('[data-example]').forEach(el => el.classList.remove('active')); parse(); save(); $('tab-input').focus(); toast('A fresh start. Paste a tab or add some notes.');
});
$('studio-link').addEventListener('click', () => window.scrollTo({ top: 0, behavior: 'smooth' }));
$('mobile-new').addEventListener('click', () => $('new-session').click());
$('mobile-example').addEventListener('change', event => document.querySelector(`[data-example="${event.target.value}"]`).click());
$('expand').addEventListener('click', () => {
  const expanded = document.querySelector('.editor-card').classList.toggle('expanded');
  $('expand').setAttribute('aria-label', expanded ? 'Collapse editor' : 'Expand editor');
});
$('import').addEventListener('click', () => $('file-input').click());
$('file-input').addEventListener('change', async event => {
  const file = event.target.files[0]; if (!file) return;
  if (file.size > 250000) { toast('Please use a text tab smaller than 250 KB.'); event.target.value = ''; return; }
  try {
    const text = await file.text();
    if (text.includes('\0')) throw Error('Please import a plain-text .txt or .tab file.');
    stop(); state.durations = {}; $('tab-input').value = text; $('session-name').value = file.name.replace(/\.[^.]+$/, '');
    all('[data-example]').forEach(el => el.classList.remove('active')); parse(); save(); toast(`${file.name} imported.`);
  } catch (error) { toast(error.message); }
  event.target.value = '';
});
$('export').addEventListener('click', async () => {
  if (!parsed) return;
  const Offline = window.OfflineAudioContext || window.webkitOfflineAudioContext;
  if (!Offline) { toast('WAV export is unavailable in this browser.'); return; }
  const duration = parsed.beats * secondsPerBeat() + .5;
  if (duration > 600) { toast('Export a section under 10 minutes to keep rendering smooth.'); return; }
  const button = $('export'); button.disabled = true; button.textContent = 'Rendering…';
  const snapshot = { ...state }, tab = { ...parsed, notes: parsed.notes.map(note => ({ ...note })) }, spb = secondsPerBeat(), name = $('session-name').value;
  try {
    await new Promise(resolve => requestAnimationFrame(() => setTimeout(resolve, 30)));
    const offline = new Offline(1, Math.ceil(duration * 44100), 44100);
    const offlineBus = audioBus(offline, snapshot.volume, snapshot.instrument, snapshot.tone);
    for (const note of tab.notes) scheduleNote(offline, offlineBus, note, note.beat * spb, spb, snapshot);
    const buffer = await offline.startRendering();
    const url = URL.createObjectURL(new Blob([encodeWav(buffer)], { type: 'audio/wav' }));
    const link = document.createElement('a'); link.href = url; link.download = `${name.replace(/[^a-z0-9 _-]/gi, '').trim() || 'tabber-riff'}.wav`;
    document.body.append(link); link.click(); link.remove(); setTimeout(() => URL.revokeObjectURL(url), 60000);
    toast('Your riff is ready. WAV downloaded.');
  } catch { toast('The audio could not be exported. Try a shorter section.'); }
  finally { button.disabled = !parsed; button.innerHTML = '<svg><use href="#i-down"/></svg> Export WAV'; }
});
for (const id of ['help-top', 'help-sidebar']) $(id).addEventListener('click', () => $('help-dialog').showModal());
$('close-help').addEventListener('click', () => $('help-dialog').close());
$('help-dialog').addEventListener('click', event => { if (event.target === $('help-dialog')) { const r = event.target.getBoundingClientRect(); if (event.clientX < r.left || event.clientX > r.right || event.clientY < r.top || event.clientY > r.bottom) event.target.close(); } });
document.addEventListener('keydown', event => {
  if (event.key === 'Escape') {
    stop(); document.querySelector('.editor-card').classList.remove('expanded'); return;
  }
  if (event.code === 'Space' && !$('tab-workspace').hidden && !['INPUT','TEXTAREA','SELECT','BUTTON'].includes(document.activeElement.tagName) && !$('help-dialog').open) {
    event.preventDefault(); running ? pause() : play();
  }
});

$('tab-input').value = BASS_EXAMPLE;
try {
  const saved = JSON.parse(localStorage.getItem('tabber-session-v1') || 'null');
  if (saved && typeof saved.text === 'string' && saved.text.length < 250000) {
    $('tab-input').value = saved.text;
    if (typeof saved.name === 'string') $('session-name').value = saved.name.slice(0,60);
    if (['bass','guitar'].includes(saved.instrument)) state.instrument = saved.instrument;
    if (['warm','bright','drive','clean','acoustic'].includes(saved.tone)) state.tone = saved.tone;
    if (Number.isFinite(saved.tempo)) state.tempo = Math.max(40,Math.min(220,saved.tempo));
    if (Number.isFinite(saved.volume)) state.volume = Math.max(0,Math.min(1,saved.volume));
    if (['standard','drop-d'].includes(saved.tuning)) state.tuning = saved.tuning;
    if (saved.capo === 'auto' || /^(?:[0-9]|1[0-2])$/.test(String(saved.capo))) state.capo = String(saved.capo);
    state.loop = saved.loop === true; state.metronome = saved.metronome === true;
    if (saved.durations && typeof saved.durations === 'object' && !Array.isArray(saved.durations)) {
      state.durations = Object.fromEntries(Object.entries(saved.durations).filter(([key,value]) => /^\d+:\d+(?:\.\d+)?:(?:\d+|x)$/.test(key) && Number.isFinite(value) && value >= .25 && value <= 4096));
    }
    try { previousDetected = parseTab(saved.text).detected; } catch { /* invalid draft is preserved */ }
    all('[data-example]').forEach(el => el.classList.toggle('active', examples[el.dataset.example].text === saved.text));
  }
} catch { /* private browsing may disable device storage */ }
syncControls(); parse(); syncControls();
window.addEventListener('pagehide', stop);

window.addEventListener('writer-activate', stop);
$('reset-lengths').addEventListener('click', () => { state.durations = {}; parse(); save(); toast('Custom length changes cleared.'); });
window.addEventListener('writer-to-tab', event => {
  stop(); state.durations = {}; state.tempo = event.detail.tempo; state.instrument = 'guitar'; state.tone = 'acoustic'; state.tuning = 'standard'; state.capo = '0';
  $('tab-input').value = event.detail.text; $('session-name').value = 'Guitar idea';
  all('[data-example]').forEach(el => el.classList.remove('active'));
  parse(); syncControls(); save(); toast('Your guitar tab is ready, with your chosen fingerings and note lengths.');
});
