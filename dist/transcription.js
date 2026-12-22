// Pure transcription and notation helpers, shared by the microphone UI and tests.
export const KEYS = [
  ['C','C major / A minor',0],['G','G major / E minor',1],['D','D major / B minor',2],
  ['A','A major / F♯ minor',3],['E','E major / C♯ minor',4],['B','B major / G♯ minor',5],
  ['F#','F♯ major / D♯ minor',6],['C#','C♯ major / A♯ minor',7],
  ['F','F major / D minor',-1],['Bb','B♭ major / G minor',-2],['Eb','E♭ major / C minor',-3],
  ['Ab','A♭ major / F minor',-4],['Db','D♭ major / B♭ minor',-5],['Gb','G♭ major / E♭ minor',-6],['Cb','C♭ major / A♭ minor',-7]
];
export const MAX_BEATS = 256;
export const snap = (value, grid) => Math.round(value / grid) * grid;
export const measureBeats = meter => { const [n,d] = meter.split('/').map(Number); return n * 4 / d; };
export function pitchInKey(midi, key = 'C') {
  const fifths = KEYS.find(k => k[0] === key)?.[2] || 0;
  const tonic = ((fifths * 7) % 12 + 12) % 12;
  return [0,2,4,5,7,9,11].includes(((midi - tonic) % 12 + 12) % 12);
}
export function biasPitchToKey(pitch, key = 'C') {
  if (pitch.midi === null || pitch.midi === undefined || pitchInKey(pitch.midi,key)) return pitch;
  const fractional = Number.isFinite(pitch.frequency) && pitch.frequency > 0 ? 69 + 12 * Math.log2(pitch.frequency / 440) : pitch.midi + (pitch.cents || 0) / 100;
  // A key prior resolves uncertain semitone boundaries without replacing a
  // clearly played accidental. At perfect tuning, the chromatic pitch wins.
  const cost = midi => (midi - fractional) ** 2 + (pitchInKey(midi,key) ? 0 : .7);
  let chosen = pitch.midi;
  for (let candidate = Math.max(40,pitch.midi-1); candidate <= Math.min(88,pitch.midi+1); candidate++) {
    if (cost(candidate) < cost(chosen) - .00001) chosen = candidate;
  }
  return chosen === pitch.midi ? pitch : { ...pitch, midi: chosen, rawMidi: pitch.midi, keyBiased: true, cents: Math.round((fractional-chosen)*100) };
}
export function detectPitch(input, sampleRate, floor = .008, voice = false) {
  // Downsample before YIN's difference function to keep live analysis inexpensive.
  const stride = Math.max(1, Math.floor(sampleRate / 12000));
  const size = Math.floor(input.length / stride), samples = new Float32Array(size);
  let mean = 0;
  for (let i = 0; i < size; i++) { let sum = 0; for (let j = 0; j < stride; j++) sum += input[i * stride + j]; samples[i] = sum / stride; mean += samples[i]; }
  mean /= size;
  let energy = 0;
  for (let i = 0; i < size; i++) { samples[i] -= mean; energy += samples[i] ** 2; }
  const rms = Math.sqrt(energy / size), rate = sampleRate / stride;
  if (rms < floor || size < 64) return { rms, midi: null };
  const maxLag = Math.min(Math.floor(rate / (voice ? 45 : 70)), Math.floor(size / 2) - 1);
  const minLag = Math.max(2, Math.floor(rate / (voice ? 2100 : 1400))), diff = new Float32Array(maxLag + 1);
  const windowSize = size - maxLag;
  let sum = 0; diff[0] = 1;
  for (let lag = 1; lag <= maxLag; lag++) {
    let value = 0;
    for (let i = 0; i < windowSize; i++) value += (samples[i] - samples[i + lag]) ** 2;
    sum += value; diff[lag] = sum ? value * lag / sum : 1;
  }
  let lag = minLag;
  const threshold = voice ? .22 : .16;
  while (lag < maxLag && diff[lag] >= threshold) lag++;
  if (lag === maxLag) return { rms, midi: null };
  while (lag + 1 <= maxLag && diff[lag + 1] < diff[lag]) lag++;
  // Strong upper partials can give YIN an early minimum at half or
  // one third of the vocal period. Require a much cleaner longer match.
  if (voice && rate/lag < 900 && diff[lag] > .025 && lag < maxLag) {
    // Estimate the valley between samples so off-grid high notes are
    // not mistaken for octave errors just because their periods are short.
    const curve=diff[lag-1]+diff[lag+1]-2*diff[lag];
    const residual=curve>0 ? diff[lag]-(diff[lag+1]-diff[lag-1])**2/(8*curve) : diff[lag];
    for (const multiple of [2,3]) {
      const target=lag*multiple;
      if (target+2>maxLag || rate/target<50) break;
      let best=target;
      for(let j=target-2;j<=target+2;j++)if(diff[j]<diff[best])best=j;
      if(residual>.025 && diff[best]<residual*.28){lag=best;break;}
    }
  }
  const left = diff[lag - 1], center = diff[lag], right = diff[Math.min(lag + 1, maxLag)];
  const denominator = 2 * (2 * center - right - left);
  const refined = lag + (denominator ? (right - left) / denominator : 0);
  const frequency = rate / refined, fractional = 69 + 12 * Math.log2(frequency / 440), midi = Math.round(fractional);
  return { rms, frequency, midi: midi >= (voice ? 32 : 40) && midi <= (voice ? 96 : 88) ? midi : null, cents: Math.round((fractional - midi) * 100), confidence: 1 - center };
}

export class NoteTracker {
  constructor() { this.notes = []; this.active = null; this.candidate = null; this.lastVoiced = 0; this.lastRms = 0; }
  push(pitch, time) {
    const midi = pitch.midi;
    if (midi === null || midi === undefined) {
      this.candidate = null;
      if (this.active && time - this.lastVoiced > .11) this.finish(this.lastVoiced + .03);
    } else {
      this.lastVoiced = time;
      if (this.candidate?.midi !== midi) this.candidate = { midi, start: time, frames: 0 };
      this.candidate.frames++;
      const reattack = this.active?.midi === midi && time - this.active.start > .18 && pitch.rms > Math.max(.018, this.lastRms * 2.4);
      if (reattack || (this.candidate.frames >= 3 && this.active?.midi !== midi)) {
        const start = reattack ? time : this.candidate.start;
        this.finish(start);
        this.active = { midi, start, end: start };
      }
      if (this.active) this.active.end = time;
    }
    this.lastRms = pitch.rms;
  }
  finish(time) {
    if (this.active && time - this.active.start >= .07) this.notes.push({ ...this.active, end: time });
    this.active = null;
  }
}

export function quantizeNotes(raw, tempo, grid) {
  if (!raw.length) return [];
  const origin = raw[0].start, scale = tempo / 60;
  const notes = raw.map((note, i) => ({ id: i + 1, midi: note.midi,
    beat: Math.max(0, snap((note.start - origin) * scale, grid)),
    duration: Math.max(grid, snap((note.end - note.start) * scale, grid)) }));
  // Fast changes can land on the same grid cell; retain the longer observation.
  const result = [];
  for (const note of notes) {
    if (note.beat >= MAX_BEATS) break;
    note.duration = Math.min(note.duration, MAX_BEATS - note.beat);
    const previous = result.at(-1);
    if (previous?.beat === note.beat) { if (note.duration > previous.duration) result[result.length - 1] = note; continue; }
    if (previous) previous.duration = Math.min(previous.duration, note.beat - previous.beat);
    result.push(note);
  }
  return result;
}

export function validNotes(notes) {
  if (!Array.isArray(notes) || notes.length > 512) return false;
  if (notes.some(n => !n || typeof n !== 'object')) return false;
  const ordered = [...notes].sort((a,b) => a.beat - b.beat);
  return ordered.every((n,i) => Number.isInteger(n.id) && Number.isInteger(n.midi) && n.midi >= 40 && n.midi <= 88 &&
    Number.isFinite(n.beat) && n.beat >= 0 && Number.isFinite(n.duration) && n.duration >= .25 &&
    n.beat + n.duration <= MAX_BEATS && Math.abs(n.beat * 4 - Math.round(n.beat * 4)) < .001 &&
    Math.abs(n.duration * 4 - Math.round(n.duration * 4)) < .001 && (!i || ordered[i-1].beat + ordered[i-1].duration <= n.beat + .001)) && new Set(notes.map(n => n.id)).size === notes.length;
}

const natural = { C:0,D:2,E:4,F:5,G:7,A:9,B:11 };
export function spellPitch(midi, key = 'C') {
  const fifths = KEYS.find(k => k[0] === key)?.[2] || 0;
  const signature = Object.fromEntries((fifths >= 0 ? 'FCGDAEB' : 'BEADGCF').slice(0, Math.abs(fifths)).split('').map(s => [s, Math.sign(fifths)]));
  const pc = (midi % 12 + 12) % 12;
  const matches = Object.keys(natural).flatMap(step => [-1,0,1].filter(alter => (natural[step] + alter + 12) % 12 === pc).map(alter => ({step,alter})));
  const chosen = matches.find(n => n.alter === (signature[n.step] || 0)) || matches.find(n => n.alter === 0) || matches.find(n => n.alter === Math.sign(fifths || 1)) || matches[0];
  const octave = (midi - natural[chosen.step] - chosen.alter) / 12 - 1;
  return { ...chosen, octave, accidental: chosen.alter === (signature[chosen.step] || 0) ? '' : chosen.alter === 0 ? '♮' : chosen.alter > 0 ? '♯' : '♭',
    name: chosen.step + (chosen.alter > 0 ? '♯' : chosen.alter < 0 ? '♭' : '') + octave };
}

const values = [[4,'whole',false],[3,'half',true],[2,'half',false],[1.5,'quarter',true],[1,'quarter',false],[.75,'eighth',true],[.5,'eighth',false],[.25,'16th',false]];
// Fill silence, split at barlines, and tie sustained pitches across notation pieces.
export function scoreMeasures(notes, meter = '4/4') {
  const beats = measureBeats(meter), ordered = [...notes].sort((a,b) => a.beat - b.beat);
  const count = Math.max(1, Math.ceil(Math.max(0, ...ordered.map(n => n.beat + n.duration)) / beats));
  return Array.from({length:count}, (_, index) => {
    const start = index * beats, end = start + beats, events = [];
    let cursor = start;
    const add = (from, to, note) => {
      let position = from;
      while (position < to - .001) {
        const [duration,type,dot] = values.find(v => v[0] <= to - position + .001);
        events.push({ beat:position, duration, type, dot, note,
          tieStop: !!note && position > note.beat + .001,
          tieStart: !!note && position + duration < note.beat + note.duration - .001 });
        position += duration;
      }
    };
    for (const note of ordered) {
      if (note.beat >= end || note.beat + note.duration <= start) continue;
      const from = Math.max(start,note.beat), to = Math.min(end,note.beat + note.duration);
      if (from > cursor) add(cursor,from,null);
      add(from,to,note); cursor = to;
    }
    if (cursor < end) add(cursor,end,null);
    return events;
  });
}
const xml = value => String(value).replace(/[<>&"']/g, c => ({'<':'&lt;','>':'&gt;','&':'&amp;','"':'&quot;',"'":'&apos;'}[c]));
export function musicXML(notes, {key = 'C', meter = '4/4', tempo = 96, title = 'Guitar idea'} = {}) {
  const [beats,beatType] = meter.split('/'), fifths = KEYS.find(k => k[0] === key)?.[2] || 0;
  const measures = scoreMeasures(notes,meter).map((events,i) => `<measure number="${i+1}">${i === 0 ? `<attributes><divisions>4</divisions><key><fifths>${fifths}</fifths></key><time><beats>${beats}</beats><beat-type>${beatType}</beat-type></time><clef><sign>G</sign><line>2</line></clef><transpose><diatonic>0</diatonic><chromatic>0</chromatic><octave-change>-1</octave-change></transpose></attributes><direction placement="above"><direction-type><metronome><beat-unit>quarter</beat-unit><per-minute>${tempo}</per-minute></metronome></direction-type><sound tempo="${tempo}"/></direction>` : ''}${events.map(event => {
    const p = event.note && spellPitch(event.note.midi+12,key);
    const technical = Number.isInteger(event.note?.string) && Number.isInteger(event.note?.fret) ? `<technical><string>${event.note.string+1}</string><fret>${event.note.fret}</fret></technical>` : '';
    return `<note>${p ? `<pitch><step>${p.step}</step>${p.alter ? `<alter>${p.alter}</alter>` : ''}<octave>${p.octave}</octave></pitch>` : '<rest/>'}<duration>${event.duration*4}</duration>${event.tieStop ? '<tie type="stop"/>' : ''}${event.tieStart ? '<tie type="start"/>' : ''}<type>${event.type}</type>${event.dot ? '<dot/>' : ''}${event.tieStop || event.tieStart || technical ? `<notations>${event.tieStop ? '<tied type="stop"/>' : ''}${event.tieStart ? '<tied type="start"/>' : ''}${technical}</notations>` : ''}</note>`;
  }).join('')}</measure>`).join('');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE score-partwise PUBLIC "-//Recordare//DTD MusicXML 4.0 Partwise//EN" "http://www.musicxml.org/dtds/partwise.dtd">\n<score-partwise version="4.0"><work><work-title>${xml(title)}</work-title></work><part-list><score-part id="P1"><part-name>Guitar</part-name><score-instrument id="I1"><instrument-name>Guitar</instrument-name></score-instrument><midi-instrument id="I1"><midi-channel>1</midi-channel><midi-program>25</midi-program></midi-instrument></score-part></part-list><part id="P1">${measures}</part></score-partwise>`;
}
