import {test} from 'node:test';
import assert from 'node:assert/strict';
import {detectPitch} from '../dist/transcription.js';
import {VoiceTracker} from '../dist/midi.js';

const settings={key:'C',smoothing:60,hold:145,correction:70};
function simulate(notes,duration,partials,vibrato=0){
  const tracker=new VoiceTracker(), starts=[];
  // Continuous phase, 100 ms of silence, then legato tones at 48 kHz.
  const input=new Float32Array((100+notes.length*duration)*48);
  let phase=0;
  for(let i=0;i<input.length-4800;i++){
    const midi=notes[Math.floor(i/(duration*48))]+vibrato*Math.sin(2*Math.PI*5*i/48000);
    phase+=2*Math.PI*440*2**((midi-69)/12)/48000;
    input[i+4800]=partials.reduce((sum,amp,j)=>sum+.07*amp*Math.sin(phase*(j+1)),0);
  }
  for(let i=2400;i<=input.length;i+=480){
    const frame=detectPitch(input.subarray(i-2048,i),48000,.008,true);
    const {start}=tracker.push(frame,(i-1024)/48000,settings);
    if(start)starts.push({midi:start.midi,ms:i/48-100});
  }
  return starts;
}

test('quick sung intervals register before the next note with the default hold',()=>{
  const notes=[57,59,60,62,64,65];
  const starts=simulate(notes,160,[1,.6,.3]);
  assert.deepEqual(starts.map(s=>s.midi),notes);
  assert.ok(starts[0].ms<=75);
  starts.forEach((s,i)=>assert.ok(s.ms-i*160<=125));
});
test('a dominant second harmonic does not lift the melody an octave',()=>{
  const notes=[45,48,52,55];
  assert.deepEqual(simulate(notes,400,[.23,1,.12]).map(s=>s.midi),notes);
});
test('vibrato does not split held notes or hide a semitone change',()=>{
  const notes=[57,59,60,62];
  assert.deepEqual(simulate(notes,400,[1,.6,.3],.41).map(s=>s.midi),notes);
});
test('high notes between sampled periods retain the correct octave',()=>{
  for(const rate of [44100,48000,96000]){
    for(const n of [80,84,89,91,94]){
      const data=Float32Array.from({length:rate>60000?4096:2048},(_,i)=>{
        const a=2*Math.PI*440*2**((n-69)/12)*i/rate;
        return .05*(Math.sin(a)+.6*Math.sin(2*a)+.5*Math.sin(3*a));
      });
      assert.equal(detectPitch(data,rate,.008,true).midi,n);
    }
  }
});
