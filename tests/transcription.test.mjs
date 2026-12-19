import { test } from 'node:test';
import assert from 'node:assert/strict';
import { detectPitch, NoteTracker, quantizeNotes, validNotes, spellPitch, scoreMeasures, musicXML, measureBeats } from '../dist/transcription.js';

const signal = (midi, rate, amplitude=.15) => Float32Array.from({length:4096},(_,i) => {
  const phase=2*Math.PI*440*2**((midi-69)/12)*i/rate;
  return amplitude*(Math.sin(phase)+.4*Math.sin(2*phase)+.2*Math.sin(3*phase));
});
test('pitch detection covers the guitar range at microphone sample rates with harmonics and DC offset',()=> {
  for(const rate of [44100,48000]) for(const midi of [40,45,52,59,64,69,76,88]) {
    const samples=signal(midi,rate).map(s=>s+.04);
    const pitch=detectPitch(samples,rate);
    assert.equal(pitch.midi,midi,`${midi} at ${rate} Hz`);
    assert.ok(pitch.confidence>.95);
    assert.ok(Math.abs(pitch.cents)<20);
  }
});
test('silence, gated signal, and nonperiodic noise produce no written pitch',()=> {
  assert.equal(detectPitch(new Float32Array(4096),48000).midi,null);
  assert.equal(detectPitch(signal(64,48000,.001),48000).midi,null);
  let seed=123;
  const noise=Float32Array.from({length:4096},()=>{seed=(seed*1664525+1013904223)>>>0;return seed/2**32*.4-.2;});
  assert.equal(detectPitch(noise,48000).midi,null);
});
test('the tracker rejects transient pitches, separates repeated plucks, and preserves rests',()=> {
  const tracker=new NoteTracker();
  const frames=(midi,from,to,rms=.1)=> { for(let t=from;t<to;t+=.03) tracker.push({midi,rms},t); };
  frames(64,0,.3); frames(65,.3,.34); // a brief unstable observation
  frames(64,.34,.6); frames(null,.6,.9,0);
  frames(64,.9,1.2); frames(67,1.2,1.6); tracker.finish(1.6);
  assert.deepEqual(tracker.notes.map(n=>n.midi),[64,64,67]);
  assert.ok(tracker.notes[1].start-tracker.notes[0].end>.25);
  const repeated=new NoteTracker(); // Strong renewed attacks can separate the same pitch.
  for(let t=0;t<.6;t+=.03) repeated.push({midi:60,rms:t>.29&&t<.32?.15:.04},t);
  repeated.finish(.6); assert.equal(repeated.notes.length,2);
});
test('quantization trims initial waiting time, keeps silence, and resolves notes in one grid cell',()=> {
  const notes=quantizeNotes([{midi:64,start:5,end:5.7},{midi:67,start:5.6,end:5.9},{midi:69,start:6.5,end:7}],120,.5);
  assert.deepEqual(notes.map(n=>[n.beat,n.duration]),[[0,1],[1,.5],[3,1]]);
  assert.ok(validNotes(notes));
  const collision=quantizeNotes([{midi:60,start:0,end:.01},{midi:62,start:.02,end:.5}],120,.5);
  assert.equal(collision.length,1); assert.equal(collision[0].midi,62);
});
test('editable scores reject overlap, duplicate IDs, invalid pitches, and malformed saved data',()=> {
  const n={id:1,midi:60,beat:0,duration:1};
  assert.ok(validNotes([n,{...n,id:2,beat:1}]));
  for(const notes of [[n,{...n,id:2,beat:.5}],[n,{...n,beat:1}],[{...n,midi:39}],[{...n,beat:NaN}],[{...n,duration:.3}],[{...n,beat:256}],[null],[{}],null]) assert.equal(validNotes(notes),false);
});
test('key-aware spelling handles flats, naturals, and octave boundaries',()=> {
  assert.equal(spellPitch(66,'G').name,'F♯4');
  assert.equal(spellPitch(70,'F').name,'B♭4');
  assert.equal(spellPitch(65,'G').accidental,'♮');
  assert.equal(spellPitch(60,'F#').name,'C4');
  assert.equal(spellPitch(59,'Cb').name,'C♭4');
  assert.equal(spellPitch(60,'C#').name,'B♯3');
  assert.equal(spellPitch(59,'C#').name,'B3');
});
test('notation fills rests and ties notes crossing measures in supported meters',()=> {
  for(const meter of ['4/4','3/4','6/8']) {
    const bars=scoreMeasures([{id:1,midi:64,beat:1,duration:5}],meter);
    assert.ok(bars.every(events=>events.reduce((sum,n)=>sum+n.duration,0)===measureBeats(meter)));
    assert.equal(bars[0][0].note,null);
    assert.ok(bars.flat().some(n=>n.tieStart)); assert.ok(bars.flat().some(n=>n.tieStop));
  }
});
test('MusicXML exports written pitches, guitar transposition, meter, tempo, ties, and escaped titles',()=> {
  const output=musicXML([{id:1,midi:70,beat:1,duration:5}],{key:'F',meter:'3/4',tempo:123,title:'A < B & "C"'});
  assert.match(output,/<work-title>A &lt; B &amp; &quot;C&quot;<\/work-title>/);
  assert.match(output,/<fifths>-1<\/fifths>/); assert.match(output,/<beats>3<\/beats>/);
  assert.match(output,/<sound tempo="123"/); assert.match(output,/<octave-change>-1/);
  assert.match(output,/<step>B<\/step><alter>-1<\/alter><octave>5/);
  assert.match(output,/<rest\/>/); assert.match(output,/<tie type="start"/); assert.match(output,/<tie type="stop"/);
});

test('key bias favors in-key pitches at ambiguous boundaries and preserves clearly played accidentals',async()=> {
  const {biasPitchToKey,pitchInKey}=await import('../dist/transcription.js');
  const ambiguous={midi:63,cents:25,rms:.1,confidence:.96};
  assert.equal(biasPitchToKey(ambiguous,'C').midi,64,'D sharp leaning toward E favors the C major scale');
  assert.equal(biasPitchToKey({...ambiguous,cents:-25},'C').midi,62,'the opposite boundary favors D');
  assert.equal(biasPitchToKey({...ambiguous,cents:0},'C').midi,63,'a clear chromatic pitch stays chromatic');
  assert.equal(biasPitchToKey(ambiguous,'Eb').midi,63,'E flat is already in E flat major');
  assert.equal(biasPitchToKey({midi:null,rms:0},'C').midi,null);
  for(const key of ['F#','Gb','Cb','C#']) assert.equal(Array.from({length:12},(_,i)=>pitchInKey(i+60,key)).filter(Boolean).length,7);
  assert.ok(pitchInKey(66,'D')); assert.equal(pitchInKey(65,'D'),false);
});
