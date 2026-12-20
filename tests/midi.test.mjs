import {test} from 'node:test';
import assert from 'node:assert/strict';
import {VoiceTracker,recordedNote,appendTake,regionsFor,barsForBeat,overdubTarget,midiFile,velocity} from '../dist/midi.js';

const settings={tempo:120,meter:'3/4',key:'C',correction:70,grid:.25,quantize:100,smoothing:60,bends:true};
const frame=(midi,rms=.05)=>({frequency:440*2**((midi-69)/12),rms});

test('vibrato stays on one gate, with bend data and an explicit release after silence',()=>{
  const tracker=new VoiceTracker(), events=[];
  for(let i=0;i<40;i++)events.push(tracker.push(frame(60+.57*Math.sin(i*.6)),i*.02,settings));
  const {end}=tracker.push({midi:null},1,settings);
  assert.equal(events.filter(e=>e.start).length,1);
  assert.equal(end.midi,60);
  assert.ok(end.bends.some(([,c])=>c>25));
  assert.equal(tracker.finish(1).end,undefined);
});
test('correction biases ambiguous notes, retains intentional accidentals and responds to a second attack',()=>{
  for(const [midi,correction,expected] of [[61.32,70,62],[61.32,0,61],[61,70,61]]){
    const t=new VoiceTracker();
    for(let i=0;i<10;i++)t.push(frame(midi),i*.02,{...settings,correction});
    const {start,end}=t.push(frame(midi,.2),.21,{...settings,correction});
    assert.equal(end.midi,expected);assert.equal(start.midi,expected);
    assert.ok(velocity(start.peak)>velocity(end.peak));
  }
});
test('overdubs retain leading rest, support loose timing and stop at the loop boundary',()=>{
  const raw={midi:60,start:.37,end:1.7,peak:.04,bends:[[.1,20],[1.3,4]]};
  const n=recordedNote(raw,settings,3);
  assert.equal(n.beat,.75);assert.equal(n.duration,2.25);
  assert.deepEqual(n.bends,[[.2,20]]);
  assert.equal(recordedNote(raw,{...settings,quantize:0},3).beat,.74);
});
test('type 1 export keeps distinct parts, offbeat starts, transposition, velocity and centered bend release',()=>{
  const t={sound:'Strings',name:'Voice',volume:100,octave:-1,notes:[{beat:.5,duration:1,midi:60,velocity:93,bends:[[.25,100]]}]};
  const file=Buffer.from(midiFile([t,{...t,sound:'Drum kit',octave:0}],settings,6));
  assert.equal(file.toString('ascii',0,4),'MThd');
  assert.equal(file.readUInt16BE(8),1);assert.equal(file.readUInt16BE(10),3);assert.equal(file.readUInt16BE(12),480);
  let pos=14;
  for(let i=0;i<3;i++){
    assert.equal(file.toString('ascii',pos,pos+4),'MTrk');
    const end=pos+8+file.readUInt32BE(pos+4),part=file.subarray(pos+8,end);
    assert.ok(part.subarray(-3).equals(Buffer.from([255,47,0])));
    if(i===0)assert.ok(part.includes(Buffer.from([255,88,4,3,2,24,8])));
    if(i===1)assert.ok(part.includes(Buffer.from([129,112,144,48,93,120,224,0,96,130,104,128,48,0,0,224,0,64])));
    if(i===2)assert.ok(part.includes(Buffer.from([153,60,93])));
    pos=end;
  }
  assert.equal(pos,file.length);
});

test('hold bridges a brief dropout and pitch wobble but preserves deliberate change timing',()=>{
  const t=new VoiceTracker(),events=[];
  for(let i=0;i<40;i++){
    const input=i>=10&&i<15?{}:frame(i>=25?64:i>=16&&i<22?62:60);
    events.push(t.push(input,i*.02,settings));
  }
  const starts=events.filter(e=>e.start).map(e=>[e.start.midi,e.start.start]);
  assert.deepEqual(starts,[[60,0],[64,.5]]);
  assert.equal(events.find(e=>e.end).end.end,.5);
});
test('short hold responds to quick runs',()=>{
  const t=new VoiceTracker(),notes=[];
  for(let i=0;i<15;i++){
    const e=t.push(frame(60+2*Math.floor(i/5)),i*.02,{...settings,hold:40});
    if(e.start)notes.push(e.start.midi);
  }
  assert.deepEqual(notes,[60,62,64]);
});

test('successive recordings keep separate regions on the selected track',()=>{
  const track={notes:[]};
  const first=appendTake(track,[{beat:0,duration:1.3,midi:60}],'a',0,1.4,settings);
  assert.equal(first,1.5);
  const next=appendTake(track,[{beat:first,duration:.75,midi:62}],'b',first,2.2,settings);
  assert.equal(next,2.25);
  assert.deepEqual(track.notes.map(n=>[n.region,n.beat]),[['a',0],['b',1.5]]);
  assert.equal(appendTake(track,[], 'empty',next,3,settings),next);
  assert.equal(track.notes.length,2);
});
test('overdub reuses the selected region, cue and original notes',()=>{
  const track={notes:[{beat:4.25,leadIn:.25,duration:1,midi:60,region:'a'},{beat:8,duration:1,midi:65,region:'b'}]};
  const target=overdubTarget(track,'a',8);
  assert.equal(target.cue,4);
  assert.equal(appendTake(track,[{beat:4.5,duration:1,midi:64}],target.id,target.cue,6,{...settings,overdub:true}),4);
  assert.deepEqual(regionsFor(track).map(r=>r.notes.map(n=>n.midi)),[[60,64],[65]]);
  assert.equal(overdubTarget(track,null,4).id,'a');
  assert.equal(overdubTarget(track,null,8).id,'b');
  assert.equal(overdubTarget(track,null,6),undefined);
  assert.equal(overdubTarget({notes:[{beat:0,duration:1}]},null,0).id,0);
});
test('recording continues across the last grid line and grows beyond 32 bars',()=>{
  const track={notes:[]};
  const next=appendTake(track,[{beat:15,duration:1,midi:65}],'last',15,16,settings);
  assert.equal(next,16);
  assert.equal(barsForBeat(4,4,next),8);
  assert.equal(barsForBeat(8,4,31.99),8);
  assert.equal(barsForBeat(32,3,96),36);
  assert.equal(barsForBeat(4,4,160),44);
});
