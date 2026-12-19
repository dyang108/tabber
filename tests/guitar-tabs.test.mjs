import {test} from 'node:test';
import assert from 'node:assert/strict';
import {GUITAR_STRINGS, guitarFingerings, assignGuitarFingerings, guitarTabText} from '../dist/guitar-tabs.js';
import {parseTab, noteKey} from '../dist/engine.js';
import {musicXML} from '../dist/transcription.js';

const melody=[64,67,69,67,64,62,60].map((midi,i)=>({id:i+1,midi,beat:i,duration:i===6?2:1}));
test('all playable guitar fingerings preserve absolute pitch and stay within fret 0–24',()=> {
  for(let midi=40;midi<=88;midi++) {
    const choices=guitarFingerings(midi); assert.ok(choices.length);
    for(const f of choices) { assert.equal(GUITAR_STRINGS[f.string].midi+f.fret,midi); assert.ok(f.fret>=0&&f.fret<=24); }
  }
  assert.equal(guitarFingerings(64).length,6);
  assert.equal(guitarFingerings(39).length,0);
  assert.equal(guitarFingerings(89).length,0);
});
test('position preferences produce alternate guitar fingerings without transposing pitches',()=> {
  const open=assignGuitarFingerings(melody,'open'),high=assignGuitarFingerings(melody,'twelfth');
  assert.deepEqual(open.map(n=>n.midi),high.map(n=>n.midi));
  assert.ok(high.every(n=>n.fret>=12&&n.fret<=16));
  assert.ok(open.reduce((sum,n)=>sum+n.fret,0)<high.reduce((sum,n)=>sum+n.fret,0));
  assert.notDeepEqual(open.map(n=>n.string),high.map(n=>n.string));
});
test('manual string choices stay pinned across position changes and impossible stale choices recover automatically',()=> {
  const notes=melody.map((n,i)=>i===0?{...n,tabString:1}:n);
  for(const preset of ['auto','open','fifth','twelfth']) {
    const chosen=assignGuitarFingerings(notes,preset)[0]; assert.equal(chosen.string,1); assert.equal(chosen.fret,5);
  }
  const recovered=assignGuitarFingerings([{id:1,midi:40,beat:0,duration:1,tabString:0}]);
  assert.equal(recovered[0].string,5); assert.equal(recovered[0].fret,0);
  assert.deepEqual(assignGuitarFingerings([]),[]);
});
test('exported guitar tabs round-trip chosen fingerings, rests, multi-digit frets, and exact lengths in every meter',()=> {
  const notes=[{id:1,midi:64,beat:0,duration:.5,tabString:5},{id:2,midi:60,beat:1.75,duration:2.5},{id:3,midi:76,beat:16,duration:.25}];
  for(const meter of ['4/4','3/4','6/8']) {
    const written=guitarTabText(notes,{meter,position:'twelfth',tempo:123}),parsed=parseTab(written);
    assert.equal(parsed.meter,meter); assert.equal(parsed.notes[0].fret,24);
    assert.deepEqual(parsed.notes.map(n=>[n.midi,n.beat,n.duration]),notes.map(n=>[n.midi,n.beat,n.duration]));
    const fingered=assignGuitarFingerings(notes,'twelfth');
    assert.deepEqual(parsed.notes.map(n=>[n.string,n.fret]),fingered.map(n=>[n.string,n.fret]));
    assert.match(written,/Tempo: 123 BPM/);
  }
});
test('explicit lengths can cross empty bars and clamp to the next note on their own string',()=> {
  const text='G|----------------|----------------|----------------|\nD|----------------|----------------|----------------|\nA|----------------|----------------|----------------|\nE|0---------------|----------------|2---------------|';
  const first=parseTab(text).notes[0],key=noteKey(first);
  assert.equal(parseTab(text).notes[0].duration,2);
  assert.equal(parseTab(text,{durations:{[key]:6}}).notes[0].duration,6);
  assert.equal(parseTab(text,{durations:{[key]:100}}).notes[0].duration,8);
  assert.equal(parseTab(text+'\nLength '+key+' = 5.5').notes[0].duration,5.5);
  assert.equal(parseTab(text+'\nLength '+key+' = 5.5',{durations:{[key]:1}}).notes[0].duration,1);
  for(const value of [NaN,-1,Infinity,'2']) assert.equal(parseTab(text,{durations:{[key]:value}}).notes[0].duration,2);
});
test('MusicXML includes selected guitar string and fret alongside written pitches',()=> {
  const chosen=assignGuitarFingerings([{id:1,midi:64,beat:0,duration:1,tabString:1}]);
  const output=musicXML(chosen);
  assert.match(output,/<technical><string>2<\/string><fret>5<\/fret><\/technical>/);
  assert.match(output,/<step>E<\/step><octave>5<\/octave>/);
});
