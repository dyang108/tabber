# Tabber

A small browser studio that plays ASCII guitar and bass tablature with synthesized plucked-string tones, and transcribes single-note guitar playing into an editable score. The starting example is the supplied four-bar bass riff, including its Count row.

## Run locally

Requires Node.js 18 or newer. There are no dependencies to install.

```sh
npm run dev
```

Open http://localhost:5173. `npm test` runs parser and audio checks; `npm run build` checks the JavaScript. The static app is ready to host from `dist/`.

## Features

- Paste or import `.txt` / `.tab` files, with four or five bass strings or six guitar strings.
- Automatic instrument detection, clean electric / acoustic / warm / bright / overdrive tones, written tuning or Drop D.
- Automatic capo detection (for example, `Capo: 2` or `Capo on 2nd fret`), with a manual fret 0–12 override. Frets remain relative to the capo for playback, note previews, and WAV export.
- Play, pause, seek, loop, metronome, tempo and volume controls.
- Drag the slider above the playback strings or between notes to seek; playback resumes when you release. Click a fret to preview it. Drag a note’s right edge to change its length in sixteenth-note steps; arrow keys on a focused edge also resize it. Custom lengths survive reloads, tuning/capo changes, playback, and WAV export. Editing or replacing the source tab clears these overrides.
- Download mono 44.1 kHz PCM WAV audio.
- Automatic draft saving in browser local storage, with three examples.

## Timing and notation

Bars default to 4/4. A `Time signature: 3/4` or `Time signature: 6/8` header sets three quarter-note beats per bar. When present, a `Count |1 e & a 2 e & a 3 e & a 4 e & a |` row defines a timing grid. String columns are scaled to the count row and snapped to the nearest count token, so the supplied 32-dash bars align with their count labels. Without a Count row, note spacing determines timing, snapped to sixteenth notes. Keep all `|` bar separators aligned and include every string in each section.

Supports chords, frets 0–24, muted `x` notes, and softer attacks for hammer-ons / pull-offs. Slides play their written pitches separately; bends and vibrato currently play the written fret pitch. Default note lengths are inferred from the next note on the same string and capped to the instrument's decay. Custom lengths can sustain through empty bars and end before the next attack on the same string or the end of the tab. Exported tabs include `Length <string-index>:<beat>:<fret> = <duration>` annotations to preserve exact lengths when imported (string index 0 is the highest string). A completely empty measure is treated as a rest. This is a synthesized instrument, not a recorded guitar or bass sample library.

The tab and generated audio stay in the browser. Google Fonts provides optional display fonts, with system fallbacks. WAV export renders one pass without the practice metronome and supports sections up to ten minutes.


## Auto writer

Open **Auto writer**, set your tempo, key signature, time signature (4/4, 3/4, or 6/8), and rhythmic grid, then select **Start listening** and allow microphone access. Play one note at a time; **Finish take** stops the microphone. The staff, guitar tab, and piano roll update as you play. The first detected note starts at beat one, pauses become rests, and timing snaps to your grid. Each new take replaces the score; Undo restores the previous take. A take ends automatically after two minutes.

- Drag notes in the piano roll to change pitch and start time; drag their right edges to change length. Select notes on the staff or roll for precise pitch, beat, and duration controls.
- Choose Auto, Open, Fifth, or Twelfth fretboard position for guitar tab generation. The phrase is optimized for smooth fret/string movement, using frets outside the preferred range when needed. Select a note to pin a specific string/fret; pinned choices survive position changes and undo/redo. Drag a tab note vertically to choose another playable string without changing its pitch, horizontally to move it, or drag its right edge to resize it.
- Download `.tab` with the selected fingerings and exact durations, or open the generated tab directly in Tab studio. Transfer preserves tempo, time signature, pitches, and note lengths. MusicXML includes string/fret technical markings.
- **Favor the selected key** is enabled by default. A pitch prior favors nearby scale notes at uncertain semitone boundaries, while clearly played chromatic pitches remain available. Disable it for unbiased pitch detection. Major keys and their relative minors share the same pitch collection. The setting applies to incoming playing; it does not rewrite earlier notes.
- Add and delete notes, undo and redo edits, and play the score with an acoustic guitar voice. The editor keeps notes from overlapping and supports up to 256 quarter-note beats.
- Arrow keys move the selected note; Shift + Left/Right changes its length. Delete removes it; Escape stops listening and playback.
- Key signature changes spelling without transposing the performance. Tempo changes playback speed; set it before recording for accurate timing. The 6/8 tempo is still measured in quarter-note BPM.
- Export MusicXML to continue in a notation app. Export uses written guitar pitches and an octave-down instrument transposition; the in-app staff shows an octave treble clef. Sustains crossing barlines use ties.
- The writer draft and its settings save separately from the tab session. Audio analysis runs locally; microphone audio is neither uploaded nor stored. Switching workspaces or hiding the page stops microphone capture.

Microphone access requires **localhost or HTTPS** and a supported browser. This is a monophonic pitch tracker for standard guitar range **E2–E6**. Clear, separate plucks in a quiet room give the best results. Chords, overlapping strings, bends, background audio, very fast passages, and weak fundamentals can need manual correction. Use the noise gate to exclude room noise or admit softer notes. No microphone is needed to try the sample melody or edit notes manually.

## Voice to MIDI

Choose a sound, tempo, meter and loop length. Use headphones and sing one melody at a time. Record layer captures one pass after an optional one-bar count-in. Recording on a populated track creates a new layer with that instrument. An empty take leaves the arrangement intact. Up to 12 tracks share one timeline, measured in quarter-note beats. Loop repeats playback. Double layer copies a track so you can try another sound or octave in parallel.

Select a track, drag notes or resize their right edges. Double-click a lane to add notes. Arrow keys move a selected note, Shift + Left/Right resizes it, and Delete removes it. Mute and Solo affect monitoring. Undo and redo cover note edits, track changes and takes. The arrangement is saved locally, separately from Tab studio and Auto writer.

The sounds are synthesized previews. Singing volume maps to velocity. Correction favors scale tones, smoothing reduces note changes during vibrato and quantization adjusts timing. The optional bend curve assumes ±2 semitones. Drum recording maps sung pitches below G3 to kick, G3 through E4 to snare and F4 or higher to closed hi-hat. Use separate passes for simultaneous parts.

Export track or Export all MIDI downloads a standard format 1 file with 480 ticks per quarter note, named tracks, program changes, volumes, tempo and meter. Drag the file from Finder into Logic. Instrument patches depend on the destination. Drum tracks share MIDI channel 10.

For direct input, enable Logic Pro Virtual In under Logic Pro > Settings > MIDI > Inputs. In a Web MIDI browser choose Find MIDI outputs, grant access and select Logic Pro Virtual In. Arm a software instrument in Logic, click Sing live and record in Logic. This sends notes on channel 1 using Logic's selected sound. The selected output also receives new vocal notes during Record layer. Keep the tab visible, as hiding it ends capture. Live input incurs pitch-detection latency. Use file export for corrected timing or when MIDI ports are unavailable.
