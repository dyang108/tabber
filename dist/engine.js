export const BASS_EXAMPLE = `Count  |1 e & a 2 e & a 3 e & a 4 e & a |1 e & a 2 e & a 3 e & a 4 e & a |1 e & a 2 e & a 3 e & a 4 e & a |1 e & a 2 e & a 3 e & a 4 e & a |
G      |--------------------------------|--------------------------------|--------------------------------|--------------------------------|
D      |--------------------------------|--------------------------------|--------------------------------|--------------------------------|
A      |----------------------------4---|------------6-----------4-------|----------------------------4---|--------------------------------|
E      |7-----------2-------------------|--------------------------------|7-----------2-------------------|--------------------------------|`;
export const GUITAR_EXAMPLE = `Count |1 e & a 2 e & a 3 e & a 4 e & a |1 e & a 2 e & a 3 e & a 4 e & a |1 e & a 2 e & a 3 e & a 4 e & a |1 e & a 2 e & a 3 e & a 4 e & a |
e|--------0---------------0-------|--------0---------------0-------|--------3---------------3-------|--------2---------------2-------|
B|----1-------1-------1-------1---|----1-------1-------1-------1---|----0-------0-------0-------0---|----3-------3-------3-------3---|
G|--2-----------2---2-----------2-|--0-----------0---0-----------0-|--0-----------0---0-----------0-|--2-----------2---2-----------2-|
D|--------------------------------|--------------------------------|--------------------------------|0---------------0---------------|
A|0---------------0---------------|3---------------3---------------|--------------------------------|--------------------------------|
E|--------------------------------|--------------------------------|3---------------3---------------|--------------------------------|`;
const BASES = { guitar: [64, 59, 55, 50, 45, 40], bass: [43, 38, 33, 28] };
const NOTE_CLASS = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
export const noteName = midi => ['C','C♯','D','D♯','E','F','F♯','G','G♯','A','A♯','B'][midi % 12] + (Math.floor(midi / 12) - 1);
export const noteKey = note => `${note.string}:${note.beat}:${note.muted ? 'x' : note.fret}`;

export function parseTab(text, options = {}) {
  const meter = text.match(/^\s*Time signature:\s*(4\/4|3\/4|6\/8)\s*$/im)?.[1] || '4/4';
  const [numerator, denominator] = meter.split('/').map(Number);
  const beatsPerBar = numerator * 4 / denominator;
  const writtenDurations = Object.fromEntries([...text.matchAll(/^\s*Length\s+(\d+:\d+(?:\.\d+)?:(?:\d+|x))\s*=\s*(\d+(?:\.\d+)?)\s*$/gm)].map(match => [match[1], Number(match[2])]));
  // Frets are relative to the capo; tuning still describes the open strings.
  const capoMarking = text.match(/^\s*capo\b\s*(?::|=|-)?\s*(?:(?:on|at)\s+)?(?:fret\s+)?(\d+(?:st|nd|rd|th)?|no(?:ne)?|off)\b/im);
  const writtenCapo = capoMarking && /^\d/.test(capoMarking[1]) ? parseInt(capoMarking[1], 10) : 0;
  const capo = options.capo === undefined || options.capo === 'auto' ? writtenCapo : Number(options.capo);
  if (!Number.isInteger(capo) || capo < 0 || capo > 12) throw Error('Capo must be a fret from 0 to 12.');
  const blocks = [];
  let rows = [], count = null, currentCount = null;
  const flush = () => { if (rows.length) blocks.push({ rows, count: currentCount }); rows = []; currentCount = null; };
  for (const line of text.replace(/\r/g, '').split('\n')) {
    if (/^\s*Count\s*\|/i.test(line)) { flush(); count = line.slice(line.indexOf('|') + 1).split('|'); continue; }
    const match = line.match(/^\s*([eEADGBCF](?:#|b)?)(?:\d)?\s*\|([\d\s\-|:hHpPbBrRxtX~\/\\().]*)$/);
    if (match) {
      if (rows.length >= 4 && rows[0].label === match[1]) flush();
      if (!rows.length) currentCount = count;
      const bars = match[2].split('|');
      if (bars.at(-1).trim() === '') bars.pop();
      rows.push({ label: match[1], bars });
    } else if (rows.length) flush();
  }
  flush();
  if (!blocks.length) throw Error('No tab found. Start each string with its name and a |, like E|--0--2--3--|.');
  const stringCount = blocks[0].rows.length;
  if (![4, 5, 6].includes(stringCount)) throw Error(`Found ${stringCount} strings. Please use a complete 4 or 5-string bass tab, or 6-string guitar tab.`);
  const detected = stringCount === 6 ? 'guitar' : 'bass';
  const bases = stringCount === 5 ? [43, 38, 33, 28, 23] : BASES[detected];
  let offset = 0;
  const notes = [], measures = [];
  let hasCount = false;
  for (const block of blocks) {
    if (block.rows.length !== stringCount) throw Error('Each tab section needs the same number of string lines.');
    const lengths = block.rows.map(r => r.bars.length);
    if (new Set(lengths).size > 1) throw Error('The string lines have different numbers of bars. Align the | separators and try again.');
    for (let bar = 0; bar < lengths[0]; bar++) {
      const width = Math.max(...block.rows.map(r => r.bars[bar].length), 1);
      const countBar = block.count?.[bar] || '';
      const ticks = [...countBar.matchAll(/[1-9e&a]/g)].map(m => m.index);
      if (ticks.length >= 4) hasCount = true;
      measures.push({ index: offset / beatsPerBar, start: offset, width });
      for (let string = 0; string < stringCount; string++) {
        const row = block.rows[string];
        const pc = (NOTE_CLASS[row.label[0].toUpperCase()] + (row.label.includes('#') ? 1 : row.label.includes('b') ? -1 : 0) + 12) % 12;
        let base = bases[string];
        let delta = (pc - base % 12 + 18) % 12 - 6;
        base += delta;
        if (options.tuning === 'drop-d' && string === (detected === 'bass' ? 3 : 5)) base = detected === 'bass' ? 26 : 38;
        for (const match of row.bars[bar].matchAll(/\d{1,2}|[xX]/g)) {
          const fret = /x/i.test(match[0]) ? 0 : Number(match[0]);
          if (fret > 24) throw Error(`Fret ${fret} is outside the supported range (0–24).`);
          let beat = match.index / width * beatsPerBar;
          if (ticks.length >= 4) {
            // Count text and string dashes can use different column widths.
            const position = match.index / width * Math.max(countBar.length, 1);
            const closest = ticks.reduce((best, tick, i) => Math.abs(tick - position) < Math.abs(ticks[best] - position) ? i : best, 0);
            beat = closest / ticks.length * beatsPerBar;
          } else beat = Math.round(beat * 4) / 4;
          const preceding = row.bars[bar][match.index - 1] || '';
          notes.push({ beat: offset + beat, midi: base + capo + fret, fret, string, bar: offset / beatsPerBar, muted: /x/i.test(match[0]), technique: /[hHpP]/.test(preceding) ? 'legato' : /[\/\\]/.test(preceding) ? 'slide' : 'pluck' });
        }
      }
      offset += beatsPerBar;
    }
  }
  if (!notes.length) throw Error('Your tab has no notes yet. Add fret numbers (0–24) to hear it.');
  if (offset > 4096) throw Error('This tab is too long. Try a section of up to 1,024 bars.');
  notes.sort((a,b) => a.beat - b.beat || a.string - b.string);
  const occupiedBars = new Set(notes.map(n => n.bar));
  const nextOnString = new Map();
  for (let i = notes.length - 1; i >= 0; i--) {
    const next = nextOnString.get(notes[i].string);
    notes[i].duration = Math.max(.12, Math.min(next ? next.beat - notes[i].beat : offset - notes[i].beat, detected === 'bass' ? 2 : 4));
    // A completely empty measure is a rest, including the final bar of the supplied riff.
    const followingBar = Math.floor(notes[i].beat / beatsPerBar) + 1;
    if (!occupiedBars.has(followingBar)) notes[i].duration = Math.min(notes[i].duration, followingBar * beatsPerBar - notes[i].beat);
    const writtenLength = options.durations?.[noteKey(notes[i])] ?? writtenDurations[noteKey(notes[i])];
    if (Number.isFinite(writtenLength) && writtenLength >= .25) {
      // A deliberate length may sustain through an otherwise empty bar, but
      // must end before the next attack on this string or the score's end.
      const available = (next?.beat ?? offset) - notes[i].beat;
      if (available > 0) notes[i].duration = Math.min(available, Math.max(.25, Math.round(writtenLength * 4) / 4));
    }
    nextOnString.set(notes[i].string, notes[i]);
  }
  return { notes, beats: offset, bars: offset / beatsPerBar, beatsPerBar, meter, detected, stringCount, labels: blocks[0].rows.map(r => r.label), hasCount, measures, capo };
}

export function makePluck(context, midi, duration, instrument, tone, muted = false) {
  const rate = context.sampleRate;
  const frequency = 440 * 2 ** ((midi - 69) / 12);
  const length = Math.ceil(rate * Math.max(.06, Math.min(duration, 8)));
  const buffer = context.createBuffer(1, length, rate);
  const data = buffer.getChannelData(0);
  const delay = rate / frequency;
  const size = Math.ceil(delay) + 2;
  const ring = new Float32Array(size);
  let seed = midi * 12345 + 42;
  const rand = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296 * 2 - 1; };
  for (let i = 0; i < size; i++) ring[i] = rand();
  const damping = { warm: .992, bright: .998, drive: .997, clean: .996, acoustic: .994 }[tone] ?? .992;
  for (let i = 0; i < length; i++) {
    const pos = i % size;
    const read = ((i - delay) % size + size) % size;
    const lo = Math.floor(read), frac = read - lo;
    const delayed = ring[lo] * (1 - frac) + ring[(lo + 1) % size] * frac;
    const neighbor = ring[(lo + 1) % size];
    const value = i < size ? ring[pos] : (delayed + neighbor) * .5 * damping;
    ring[pos] = value;
    const time = i / rate;
    const body = instrument === 'bass' ? Math.sin(2 * Math.PI * frequency * time) * Math.exp(-time * 2.1) * .35 : 0;
    // A neutral electric fundamental versus a woody, resonant acoustic body.
    const cleanBody = tone === 'clean' ? Math.sin(2 * Math.PI * frequency * time) * Math.exp(-time * 1.8) * .18 : 0;
    const acousticBody = tone === 'acoustic' ? (
      Math.sin(2 * Math.PI * frequency * time) * Math.exp(-time * 2.4) * .22 +
      Math.sin(4 * Math.PI * frequency * time) * Math.exp(-time * 4.5) * .1 +
      Math.sin(2 * Math.PI * 190 * time) * Math.exp(-time * 18) * .06 +
      Math.sin(2 * Math.PI * 370 * time) * Math.exp(-time * 22) * .035
    ) : 0;
    const envelope = Math.min(1, time / .003) * Math.min(1, (length - i) / (rate * .055)) * (muted ? Math.exp(-time * 45) : 1);
    let sample = (value * (tone === 'clean' ? .6 : .8) + body + cleanBody + acousticBody) * envelope;
    if (tone === 'drive') sample = Math.tanh(sample * 3) * .65;
    data[i] = sample;
  }
  return buffer;
}

export function audioBus(context, volume = .65, instrument = 'bass', tone = 'warm') {
  const input = context.createGain(); input.gain.value = .55;
  const body = context.createBiquadFilter(); body.type = 'peaking'; body.frequency.value = instrument === 'bass' ? 140 : 240; body.Q.value = .8; body.gain.value = tone === 'clean' ? 0 : tone === 'acoustic' ? 4 : 3;
  const filter = context.createBiquadFilter(); filter.type = 'lowpass'; filter.frequency.value = ({ warm: 3800, bright: 9500, drive: 5800, clean: 8000, acoustic: 11000 }[tone] ?? 3800);
  const compressor = context.createDynamicsCompressor(); compressor.threshold.value = -12; compressor.ratio.value = 5;
  const gain = context.createGain(); gain.gain.value = volume;
  input.connect(body); body.connect(filter); filter.connect(compressor); compressor.connect(gain); gain.connect(context.destination);
  return { input, gain };
}

export function scheduleNote(context, bus, note, when, secondsPerBeat, settings) {
  const source = context.createBufferSource();
  const duration = note.duration * secondsPerBeat;
  source.buffer = makePluck(context, note.midi, duration, settings.instrument, settings.tone, note.muted);
  const gain = context.createGain(); gain.gain.value = note.technique === 'legato' ? .68 : 1;
  source.connect(gain); gain.connect(bus.input); source.start(when); return source;
}

export function encodeWav(buffer) {
  const samples = buffer.getChannelData(0);
  const bytes = new ArrayBuffer(44 + samples.length * 2);
  const view = new DataView(bytes);
  const str = (at, s) => [...s].forEach((c,i) => view.setUint8(at + i, c.charCodeAt(0)));
  str(0, 'RIFF'); view.setUint32(4, 36 + samples.length * 2, true); str(8, 'WAVE'); str(12, 'fmt ');
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, buffer.sampleRate, true); view.setUint32(28, buffer.sampleRate * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true);
  str(36, 'data'); view.setUint32(40, samples.length * 2, true);
  samples.forEach((s,i) => view.setInt16(44 + i * 2, Math.max(-1, Math.min(1, s)) * 32767, true));
  return bytes;
}
