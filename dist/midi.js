import { pitchInKey } from './transcription.js';

// General MIDI program (zero-based), oscillator family, attack, brightness, sustain, octave.
export const instruments = {
  'Grand piano':[0,'triangle',.005,3600,.18,0], 'Electric piano':[4,'sine',.01,2500,.38,0],
  'Organ':[16,'sine',.03,4200,.92,0], 'Electric bass':[33,'triangle',.01,850,.45,-1],
  'Upright bass':[32,'triangle',.018,570,.24,-1], 'Synth bass':[38,'sawtooth',.008,650,.74,-1],
  'Sub bass':[39,'sine',.02,240,.95,-2], 'Violin':[40,'sawtooth',.08,3100,.7,0],
  'Cello':[42,'sawtooth',.1,1150,.8,-1], 'Strings':[48,'sawtooth',.19,1800,.93,0],
  'Acoustic guitar':[25,'triangle',.004,5400,.09,0], 'Clean guitar':[27,'triangle',.008,3000,.3,0],
  'Distorted guitar':[30,'square',.005,2100,.53,0], 'Synth lead':[80,'square',.012,3200,.64,0],
  'Warm pad':[89,'sawtooth',.26,950,.86,0], 'Pluck':[45,'square',.003,2200,.04,0],
  'Flute':[73,'sine',.055,3700,.8,1], 'Saxophone':[65,'sawtooth',.045,1350,.64,0],
  'Trumpet':[56,'sawtooth',.025,2600,.77,0], 'Drum kit':[0,'drum'], 'Electronic drums':[25,'drum']
};
export const isDrum = track => instruments[track.sound][1] === 'drum';
export const channel = i => i >= 9 ? i+1 : i;
export const pitch = (track,n) => Math.max(0,Math.min(127,n.midi+12*track.octave));
export const bendMessage = (ch,cents) => {
  const v=Math.max(0,Math.min(16383,8192+Math.round(cents*40.96)));
  return [224+ch,v&127,v>>7];
};

// Keep one gate open through short gaps, scoops and vibrato. Confirm pitch
// transitions before sending live events, but retain the original onset time.
export class VoiceTracker {
  constructor() { this.current=null; this.candidate=null; this.last=-1; this.level=0; }
  push(frame,time,settings) {
    const p=frame.frequency ? 69+12*Math.log2(frame.frequency/440) : NaN;
    const active=this.current;
    const hold=(settings.hold??145)/1000;
    if(!Number.isFinite(p)||p<32||p>96) {
      this.candidate=null;
      if(active && time-this.last>Math.max(.085,hold)) return this.finish(this.last+.025);
      return {};
    }
    const onset=time-this.last>Math.max(.085,hold) || (frame.rms>this.level*3 && frame.rms>Math.max(.02,(active?.peak??0)*.75));
    this.last=time; this.level=frame.rms;
    let midi=Math.round(p);
    if(settings.correction && !pitchInKey(midi,settings.key)) {
      const near=midi+Math.sign(p-midi);
      if(pitchInKey(near,settings.key) && Math.abs(p-midi)>.5-settings.correction*.0035) midi=near;
    }
    // Hysteresis stabilizes both held notes and pending transitions.
    if(active && !onset && Math.abs(p-active.midi)<.5+settings.smoothing*.004) midi=active.midi;
    else if(this.candidate && Math.abs(p-this.candidate.midi)<.6)midi=this.candidate.midi;
    if(active && midi===active.midi && !(onset && time-active.start>.16)) {
      this.candidate=null;
      active.peak=Math.max(active.peak,frame.rms);
      const cents=Math.round((p-midi)*100);
      if(settings.bends && time-(active.lastBend??active.start)>.035) {
        active.bends.push([time-active.start,cents]); active.lastBend=time;
        return {cents};
      }
      return {};
    }
    if(this.candidate?.midi!==midi) this.candidate={start:time,midi,peak:frame.rms,bends:[]};
    const n=this.candidate;
    n.peak=Math.max(n.peak,frame.rms);
    // Keep a longer guard for ambiguous slides. A clear new pitch can
    // lock sooner without backdating the MIDI signal sent to the port.
    const clear=frame.confidence>=.87 && Math.abs(p-midi)<.38;
    const wait=!active ? (clear ? .018 : .032) :
      clear ? hold*(Math.abs(active.midi-midi)>1 ? .28 : .46) : hold;
    if(active?.midi!==midi && time-n.start<wait) return {};
    const result=this.finish(n.start);
    this.current=n;
    return {...result,start:n};
  }
  finish(time) {
    const n=this.current;
    this.current=this.candidate=null;
    return n ? {end:{...n,end:Math.max(n.start+.025,time)}} : {};
  }
}
export const velocity = rms => Math.min(127, Math.max(20,Math.round(127*Math.sqrt(rms*5))));
export function recordedNote(raw,settings,limit) {
  const rate=settings.tempo/60;
  const snap=t=>t+(Math.round(t/settings.grid)*settings.grid-t)*settings.quantize/100;
  const beat=Math.max(0,Math.min(limit-.0625,snap(raw.start*rate)));
  const duration=Math.min(limit-beat,Math.max(.0625,snap(raw.end*rate)-beat));
  return {midi:raw.midi,beat,duration,velocity:velocity(raw.peak),
    bends:raw.bends.map(([t,c])=>[t*rate,c]).filter(([t])=>t<duration)};
}

const bytes=(value,size)=>Array.from({length:size},(_,i)=>(value>>>(8*(size-i-1)))&255);
function delta(value) {
  const out=[value&127];
  while((value>>>=7)>0) out.unshift(128|(value&127));
  return out;
}
const ascii=s=>Array.from(new TextEncoder().encode(s));
const chunk=(name,data)=>[...ascii(name),...bytes(data.length,4),...data];
const ppq=480;
function midiTrack(name,events,beats) {
  const label=ascii(name), data=[0,255,3,...delta(label.length),...label];
  let last=0;
  for(const [tick,msg] of events.sort((a,b)=>a[0]-b[0])) {
    data.push(...delta(tick-last),...msg); last=tick;
  }
  data.push(...delta(Math.max(0,beats*ppq-last)),255,47,0);
  return chunk('MTrk',data);
}
export function midiFile(tracks,{tempo,meter},beats) {
  const [num,den]=meter.split('/').map(Number);
  const chunks=[chunk('MThd',[0,1,...bytes(tracks.length+1,2),...bytes(ppq,2)]),
    midiTrack('Tempo',[[0,[255,81,3,...bytes(Math.round(60000000/tempo),3)]],
      [0,[255,88,4,num,Math.log2(den),den===8?36:24,8]]],beats)];
  tracks.forEach((track,i)=>{
    const ch=isDrum(track)?9:channel(i);
    const events=[[0,[192+ch,instruments[track.sound][0]]],[0,[176+ch,7,Math.round(track.volume*1.27)]]];
    for(const n of [...track.notes].sort((a,b)=>a.beat-b.beat)) {
      const start=Math.round(n.beat*ppq),end=Math.max(start+1,Math.round((n.beat+n.duration)*ppq));
      const key=pitch(track,n);
      events.push([start,[144+ch,key,n.velocity]]);
      if(!isDrum(track)) for(const [t,c] of n.bends||[]) {
        const tick=start+Math.round(t*ppq);
        if(tick<end) events.push([tick,bendMessage(ch,c)]);
      }
      events.push([end,[128+ch,key,0]]);
      if(n.bends?.length&&!isDrum(track)) events.push([end,bendMessage(ch,0)]);
    }
    chunks.push(midiTrack(track.name,events,beats));
  });
  return new Uint8Array(chunks.flat());
}

// Add space in four-bar increments without moving the musical position.
export function barsForBeat(bars,beatsPerBar,beat){
  if(beat<bars*beatsPerBar)return bars;
  return bars+4*(1+Math.floor((beat-bars*beatsPerBar)/(4*beatsPerBar)));
}

export const regionOf=n=>n.region??0;
export function regionsFor(track){
  const groups=new Map();
  for(const n of track.notes){
    const id=regionOf(n);
    if(!groups.has(id))groups.set(id,{id,start:Infinity,end:0,notes:[]});
    const r=groups.get(id);
    r.notes.push(n);
    if(n.beat<r.start){
      r.start=n.beat;
      r.cue=Math.max(0,n.beat-(n.leadIn??0));
    }
    r.end=Math.max(r.end,n.beat+n.duration);
  }
  return [...groups.values()].sort((a,b)=>a.start-b.start);
}

export function overdubTarget(track,selectedId,beat){
  const regions=regionsFor(track);
  return regions.find(r=>r.id===selectedId)??regions.find(r=>r.cue<=beat&&beat<r.end);
}

// A pass stays separate unless the user is layering onto an existing region.
export function appendTake(track,notes,id,start,stop,{grid,overdub}){
  if(!notes.length)return start;
  let end=stop;
  for(const note of notes){
    track.notes.push({...note,region:id,leadIn:Math.max(0,note.beat-start)});
    end=Math.max(end,note.beat+note.duration);
  }
  return overdub?start:Math.ceil(end/grid)*grid;
}
