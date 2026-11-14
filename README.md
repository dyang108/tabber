# Tabber

A small browser studio that plays ASCII guitar and bass tablature with synthesized plucked-string tones. The starting example is the supplied four-bar bass riff, including its Count row.

## Run locally

Requires Node.js 18 or newer. There are no dependencies to install.

```sh
npm run dev
```

Open http://localhost:5173. `npm test` runs parser and audio checks; `npm run build` checks the JavaScript. The static app is ready to host from `dist/`.

## Features

- Paste or import `.txt` / `.tab` files, with four or five bass strings or six guitar strings.
- Automatic instrument detection, warm / bright / overdrive tones, written tuning or Drop D.
- Play, pause, seek, loop, metronome, tempo and volume controls.
- Click any note in the playback view to preview its pitch.
- Download mono 44.1 kHz PCM WAV audio.
- Automatic draft saving in browser local storage, with three examples.

## Timing and notation

Each bar is four beats. When present, a `Count |1 e & a 2 e & a 3 e & a 4 e & a |` row defines a timing grid. String columns are scaled to the count row and snapped to the nearest count token, so the supplied 32-dash bars align with their count labels. Without a Count row, note spacing determines timing, snapped to sixteenth notes. Keep all `|` bar separators aligned and include every string in each section.

Supports chords, frets 0–24, muted `x` notes, and softer attacks for hammer-ons / pull-offs. Slides play their written pitches separately; bends and vibrato currently play the written fret pitch. Note lengths are inferred from the next note on the same string and capped to the instrument's decay. A completely empty measure is treated as a rest. This is a synthesized instrument, not a recorded guitar or bass sample library.

The tab and generated audio stay in the browser. Google Fonts provides optional display fonts, with system fallbacks. WAV export renders one pass without the practice metronome and supports sections up to ten minutes.
