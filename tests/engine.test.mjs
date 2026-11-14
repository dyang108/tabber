import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BASS_EXAMPLE, GUITAR_EXAMPLE, parseTab, makePluck, encodeWav, noteName } from '../dist/engine.js';

test('the supplied Count-row bass tab produces the right notes, pitches and rests', () => {
  const tab = parseTab(BASS_EXAMPLE);
  assert.equal(tab.detected, 'bass'); assert.equal(tab.bars, 4); assert.equal(tab.beats, 16);
  assert.equal(tab.hasCount, true);
  assert.deepEqual(tab.notes.map(n => [n.beat, n.midi]), [[0,35],[1.5,30],[3.5,37],[5.5,39],[7,37],[8,35],[9.5,30],[11.5,37]]);
  assert.equal(noteName(tab.notes[0].midi), 'B1');
  assert.ok(tab.notes.every(n => n.beat + n.duration <= 12), 'the last bar stays silent');
});
test('guitar, chords, two-digit frets, muted notes and articulation parse', () => {
  const guitar = parseTab(GUITAR_EXAMPLE);
  assert.equal(guitar.detected, 'guitar'); assert.equal(guitar.bars, 4);
  const tab = parseTab('e|0---12h14---x---|\nB|0--------------|\nG|---------------|\nD|---------------|\nA|---------------|\nE|---------------|');
  assert.equal(tab.notes.filter(n => n.beat === 0).length, 2);
  assert.equal(tab.notes.find(n => n.fret === 12).midi, 76);
  assert.equal(tab.notes.find(n => n.fret === 14).technique, 'legato');
  assert.equal(tab.notes.filter(n => n.muted).length, 1);
});
test('multiple sections keep their bar offsets', () => {
  const block = 'G|----------------|\nD|----------------|\nA|----------------|\nE|0---------------|';
  const tab = parseTab(block + '\n\nVerse\n' + block);
  assert.deepEqual(tab.notes.map(n => n.beat), [0,4]); assert.equal(tab.bars, 2);
});
test('drop D, written tuning, and five-string bass preserve the low register', () => {
  const block = 'G|----|\nD|----|\nA|----|\nE|0---|';
  assert.equal(parseTab(block, { tuning: 'drop-d' }).notes[0].midi, 26);
  assert.equal(parseTab(block.replace('E|', 'D|')).notes[0].midi, 26);
  assert.equal(parseTab(block.replace('E|0---|', 'E|----|') + '\nB|0---|').notes[0].midi, 23);
  const fiveString = parseTab(block + '\nB|0---|', { tuning: 'drop-d' });
  assert.deepEqual(fiveString.notes.map(n => n.midi), [26,23]);
});
test('invalid input yields actionable validation', () => {
  assert.throws(() => parseTab('not a tab'), /No tab found/);
  assert.throws(() => parseTab('E|0--|'), /complete/);
  assert.throws(() => parseTab('G|--|\nD|--|\nA|--|\nE|--|'), /no notes/);
  assert.throws(() => parseTab('G|--|--|\nD|--|\nA|--|\nE|0-|'), /different numbers/);
  assert.throws(() => parseTab('G|--|\nD|--|\nA|--|\nE|25|'), /Fret 25/);
});
const context = {
  sampleRate: 44100,
  createBuffer(channels, length, sampleRate) { const samples = new Float32Array(length); return { length, sampleRate, getChannelData: () => samples }; }
};
test('plucked-string synthesis produces finite, audible, distinct tones', () => {
  const warm = makePluck(context, 35, .7, 'bass', 'warm').getChannelData(0);
  const bright = makePluck(context, 35, .7, 'bass', 'bright').getChannelData(0);
  assert.ok(warm.every(Number.isFinite)); assert.ok(warm.some(s => Math.abs(s) > .1));
  assert.notDeepEqual(warm, bright);
  const guitar = makePluck(context, 64, 1, 'guitar', 'bright').getChannelData(0);
  // Scan the fundamental in a steady section, allowing small physical-model detuning.
  const magnitude = frequency => {
    let real = 0, imag = 0;
    for (let i = 4410; i < 22050; i++) { const phase = 2 * Math.PI * frequency * i / 44100; real += guitar[i] * Math.cos(phase); imag += guitar[i] * Math.sin(phase); }
    return real * real + imag * imag;
  };
  let peak = 0, peakFrequency = 0;
  for (let f = 300; f <= 360; f += .5) { const mag = magnitude(f); if (mag > peak) { peak = mag; peakFrequency = f; } }
  assert.ok(Math.abs(peakFrequency - 329.63) < 3, `E4 fundamental: ${peakFrequency} Hz`);
});
test('WAV output contains a valid mono PCM header and sample payload', () => {
  const buffer = makePluck(context, 35, .5, 'bass', 'warm');
  const wav = encodeWav(buffer), view = new DataView(wav);
  assert.equal(new TextDecoder().decode(wav.slice(0,4)), 'RIFF');
  assert.equal(new TextDecoder().decode(wav.slice(8,12)), 'WAVE');
  assert.equal(view.getUint32(24, true), 44100); assert.equal(view.getUint16(22, true), 1);
  assert.equal(view.getUint32(40, true), buffer.length * 2);
  assert.equal(wav.byteLength, 44 + buffer.length * 2);
});
