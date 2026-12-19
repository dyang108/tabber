export const GUITAR_STRINGS = [
  { label: 'e', midi: 64 }, { label: 'B', midi: 59 }, { label: 'G', midi: 55 },
  { label: 'D', midi: 50 }, { label: 'A', midi: 45 }, { label: 'E', midi: 40 }
];
export const FRET_POSITIONS = [
  ['auto', 'Auto · smoothest movement', 0, 24],
  ['open', 'Open position · frets 0–4', 0, 4],
  ['fifth', 'Fifth position · frets 5–9', 5, 9],
  ['twelfth', 'Twelfth position · frets 12–16', 12, 16]
];

export function guitarFingerings(midi) {
  return GUITAR_STRINGS.flatMap((base, string) => {
    const fret = midi - base.midi;
    return Number.isInteger(fret) && fret >= 0 && fret <= 24 ? [{ string, fret }] : [];
  });
}

// Optimize the whole phrase rather than picking each note in isolation. A manual
// string choice pins that note; neighboring notes still get comfortable positions.
export function assignGuitarFingerings(notes, position = 'auto') {
  const ordered = [...notes].sort((a, b) => a.beat - b.beat);
  const [, , minimum, maximum] = FRET_POSITIONS.find(p => p[0] === position) || FRET_POSITIONS[0];
  const layers = [];
  for (const note of ordered) {
    const all = guitarFingerings(note.midi);
    const pinned = all.find(f => f.string === note.tabString);
    const choices = pinned ? [pinned] : all;
    if (!choices.length) throw Error('This pitch is outside the supported guitar range.');
    const previous = layers.at(-1);
    layers.push(choices.map(fingering => {
      const distance = Math.max(0, minimum - fingering.fret, fingering.fret - maximum);
      const preference = position === 'auto' ? fingering.fret * .12 : distance * 8 + Math.abs(fingering.fret - (minimum + maximum) / 2) * .1;
      let cost = preference, from = -1;
      if (previous) {
        cost = Infinity;
        previous.forEach((entry, i) => {
          const movement = Math.abs(entry.fret - fingering.fret) * .65 + Math.abs(entry.string - fingering.string) * .45;
          const candidate = entry.cost + movement + preference;
          if (candidate < cost) { cost = candidate; from = i; }
        });
      }
      return { ...fingering, cost, from };
    }));
  }
  if (!layers.length) return [];
  let choice = layers.at(-1).reduce((best, entry, i, entries) => entry.cost < entries[best].cost ? i : best, 0);
  const result = new Array(ordered.length);
  for (let i = ordered.length - 1; i >= 0; i--) {
    const entry = layers[i][choice];
    result[i] = { ...ordered[i], string: entry.string, fret: entry.fret };
    choice = entry.from;
  }
  return result;
}

export function guitarTabText(notes, { meter = '4/4', tempo = 96, key = 'C', position = 'auto' } = {}) {
  const [numerator, denominator] = meter.split('/').map(Number), beats = numerator * 4 / denominator;
  const fingered = assignGuitarFingerings(notes, position);
  const bars = Math.max(1, Math.ceil(Math.max(0, ...notes.map(n => n.beat + n.duration)) / beats));
  const width = Math.round(beats * 16);
  const output = [`Guitar · standard tuning E A D G B e`, `Key signature: ${key}`, `Tempo: ${tempo} BPM`, `Time signature: ${meter}`, ''];
  for (let section = 0; section < bars; section += 4) {
    const countBars = [], stringBars = GUITAR_STRINGS.map(() => []);
    for (let bar = section; bar < Math.min(bars, section + 4); bar++) {
      const count = Array(width).fill(' ');
      for (let tick = 0; tick < beats * 4; tick++) {
        count[tick * 4] = denominator === 8 ? (tick % 2 === 0 ? String(tick / 2 + 1) : '&') : (tick % 4 === 0 ? String(tick / 4 + 1) : ['','e','&','a'][tick % 4]);
      }
      countBars.push(count.join(''));
      const strings = GUITAR_STRINGS.map(() => Array(width).fill('-'));
      for (const note of fingered) {
        if (note.beat < bar * beats || note.beat >= (bar + 1) * beats) continue;
        const column = Math.round((note.beat - bar * beats) * 16);
        [...String(note.fret)].forEach((char, i) => { strings[note.string][column + i] = char; });
      }
      strings.forEach((row, i) => stringBars[i].push(row.join('')));
    }
    output.push(`Count |${countBars.join('|')}|`);
    GUITAR_STRINGS.forEach((string, i) => output.push(`${string.label}     |${stringBars[i].join('|')}|`));
    output.push('');
  }
  output.push('# Explicit lengths in quarter-note beats (string index 0 = high e).');
  fingered.forEach(note => output.push(`Length ${note.string}:${note.beat}:${note.fret} = ${note.duration}`));
  return output.join('\n');
}
