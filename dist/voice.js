import { KEYS, detectPitch, measureBeats, snap } from './transcription.js';
import { noteName } from './engine.js';
import { instruments, isDrum, pitch, velocity, VoiceTracker, recordedNote, midiFile, bendMessage } from './midi.js';

const $=id=>document.getElementById('v'+id);
const listen=(id,fn)=>$(id).addEventListener('click',fn);
const status=message=>$('status').textContent=message;
const colors=['#ad4d30','#456d5a','#46699a','#89608c','#9a6b2c','#39747e'];
const storage='tabber-voice-v1';
function makeTrack(sound='Grand piano') {
  return {sound,name:sound,octave:instruments[sound][5]??0,volume:80,mute:false,solo:false,notes:[]};
}
let project={tracks:[makeTrack()],index:0,tempo:100,key:'C',bars:4,meter:'4/4',grid:.25,
  quantize:70,smoothing:60,correction:70,bends:false,gate:-42,loop:true,click:false,count:true};
try {
  const saved=JSON.parse(localStorage.getItem(storage));
  if(saved?.tracks?.length && saved.tracks.every(t=>Object.hasOwn(instruments,t.sound)&&Array.isArray(t.notes))
    && [2,4,8,16,32].includes(saved.bars)&&['4/4','3/4','6/8'].includes(saved.meter)
    && [.25,.5,1].includes(saved.grid)&&saved.tracks[saved.index]) project=saved;
} catch { /* Start a fresh sketch if storage is inaccessible. */ }
const track=()=>project.tracks[project.index];
const bar=()=>measureBeats(project.meter);
const length=()=>project.bars*bar();
const beatSeconds=()=>60/project.tempo;
const width=88, row=25, gutter=54, topPitch=108, bottomPitch=24;
const undo=[],redo=[];
let selected=null,drag=null,ctx,session=null,visible=false,access,port,liveNote;
const sounds=new Set();
function save(){
  try {localStorage.setItem(storage,JSON.stringify(project));$('save').textContent='Saved on this device · audio stays local';}
  catch {$('save').textContent='Storage unavailable. Export MIDI before leaving.';}
}
function remember(){
  undo.push(structuredClone(project)); if(undo.length>40) undo.shift(); redo.length=0;
}
function edit(fn,focus=false){
  if(session) return;
  remember(); fn(); save(); render(focus);
}
for(const [id,from,to] of [['undo',undo,redo],['redo',redo,undo]]) listen(id,()=>{
  if(!from.length||session)return;
  to.push(project); project=from.pop(); selected=null; save(); render(true);
});
$('key').replaceChildren(...KEYS.map(([k,label])=>new Option(label,k)));
const fields=['key','tempo','meter','bars','grid','loop','count','click','quantize','correction','gate','smoothing','bends'];
const checkbox=el=>el.type==='checkbox';
function showValue(id){
  const el=$(id);
  if(el.type==='range'){
    $(id+'Out').textContent=el.value+(id==='gate'?' dB':'%');
    el.style.setProperty('--fill',((+el.value-Number(el.min||0))/(Number(el.max||100)-Number(el.min||0))*100)+'%');
  }
}
for(const id of fields){
  const el=$(id);
  el.oninput=()=>showValue(id);
  el.onchange=()=>{
    const value=checkbox(el)?el.checked:id==='key'||id==='meter'?el.value:id==='tempo'?Math.max(40,Math.min(220,Math.round(+el.value))):+el.value;
    const limit=(id==='bars'?value:project.bars)*(id==='meter'?measureBeats(value):bar());
    if(project.tracks.some(t=>t.notes.some(n=>n.beat+n.duration>limit+.00001))){
      status('Increase the bar count first so the loop can fit all notes.');render();return;
    }
    edit(()=>project[id]=value);
  };
}
function addTrack(copy=false){
  if(project.tracks.length>=12)return;
  edit(()=>{
    const t=copy?structuredClone(track()):makeTrack(['Grand piano','Synth bass','Strings','Synth lead'][project.tracks.length%4]);
    if(copy)t.name+=' copy';
    t.mute=t.solo=false; project.index=project.tracks.push(t)-1; selected=null;
  },true);
}
listen('add',()=>addTrack());listen('duplicate',()=>addTrack(true));
listen('delete',()=>edit(()=>{
  project.tracks.splice(project.index,1);
  if(!project.tracks.length)project.tracks.push(makeTrack());
  project.index=Math.min(project.index,project.tracks.length-1);selected=null;
},true));
function node(tag,cls,parent,label){
  const el=document.createElement(tag);el.className=cls;if(label!==undefined)el.textContent=label;parent.append(el);return el;
}
function renderTracks(){
  $('tracks').replaceChildren();
  project.tracks.forEach((t,i)=>{
    const root=node('div','vtrack'+(i===project.index?' chosen':''),$('tracks'));
    root.style.setProperty('--color',colors[i%colors.length]);
    const line=node('div','vrow',root);
    const choose=()=>{
      if(session)return;
      project.index=i;selected=null;save();render(true);
    };
    const button=node('button','vchoose',line,'Track '+(i+1));button.onclick=choose;
    button.setAttribute('aria-current',String(i===project.index));
    const name=node('input','',line);name.type='text';name.maxLength=35;name.value=t.name;name.setAttribute('aria-label','Track '+(i+1)+' name');
    name.onchange=()=>edit(()=>t.name=name.value.trim()||t.sound);
    const sound=node('select','',line);sound.setAttribute('aria-label','Instrument '+(i+1));
    for(const label of Object.keys(instruments))sound.add(new Option(label,label));
    sound.value=t.sound;
    sound.onchange=()=>{
      edit(()=>{
        if(t.name===t.sound)t.name=sound.value;
        t.sound=sound.value;t.octave=instruments[t.sound][5]??0;
        project.index=i; selected=null;
      },true);
      audition(t,t.notes[0]||{midi:isDrum(t)?36:60,velocity:90});
    };
    const oct=node('select','',node('label','vOct',line,'Oct'));
    oct.dataset.fixed=String(isDrum(t));
    for(let j=-2;j<=2;j++)oct.add(new Option(j>0?'+'+j:String(j),String(j)));
    oct.value=t.octave;oct.disabled=isDrum(t);oct.onchange=()=>edit(()=>t.octave=+oct.value);
    for(const key of ['mute','solo']){
      const b=node('button','',line,key==='mute'?'Mute':'Solo');
      b.setAttribute('aria-pressed',String(t[key]));
      b.onclick=()=>{remember();t[key]=!t[key];save();b.setAttribute('aria-pressed',String(t[key]));syncMix();controls();};
    }
    const volume=node('input','',node('label','',line,'Vol'));volume.type='range';volume.value=t.volume;
    volume.style.setProperty('--fill',t.volume+'%');
    volume.oninput=()=>{t.volume=+volume.value;volume.style.setProperty('--fill',t.volume+'%');syncMix();save();};
    const mini=node('div','vmini',root);mini.style.setProperty('--bar',100/project.bars+'%');mini.onclick=choose;
    for(const n of t.notes)miniNote(mini,n);
    node('div','vcursor',mini).hidden=true;
  });
}
function miniNote(mini,n){
  const el=node('i','',mini);
  el.style.left=n.beat/length()*100+'%';el.style.width=n.duration/length()*100+'%';
  el.style.top=Math.max(3,Math.min(34,18+(60-n.midi)*.85))+'px';
}
function controls(){
  const busy=!!session, recording=session?.kind==='record',live=session?.kind==='live';
  $('play').textContent=busy?'Stop':'Play';
  $('record').textContent=recording?'Finish take':'● Record layer';
  $('record').disabled=busy&&!recording;
  $('live').textContent=live?'Stop live':'Sing live';
  $('live').disabled=(!port||busy)&&!live;
  for(const id of [...fields,'port','connect','delete','note'])$(id).disabled=busy;
  for(const id of ['add','duplicate'])$(id).disabled=busy||project.tracks.length>=12;
  $('undo').disabled=busy||!undo.length;$('redo').disabled=busy||!redo.length;
  $('export').disabled=busy||!project.tracks.some(t=>t.notes.length);
  $('single').disabled=busy||!track().notes.length;
  $('velocity').disabled=$('remove').disabled=busy||!selected;
  for(const el of $('tracks').querySelectorAll('input,select,button')){
    const mixing=el.type==='range'||el.hasAttribute('aria-pressed');
    el.disabled=el.dataset.fixed==='true'||(busy&&(!mixing||session.kind!=='play'));
  }
}
function render(focus=false){
  for(const id of fields){
    const el=$(id);if(checkbox(el))el.checked=project[id];else el.value=id==='grid'?String(project.grid).replace(/^0/,''):project[id];showValue(id);
  }
  renderTracks();renderRoll(focus);controls();
}
function renderRoll(focus=false){
  const root=$('roll'),t=track();
  $('name').textContent=t.name+' · Piano roll';
  root.replaceChildren();root.style.width=(gutter+length()*width)+'px';
  root.style.setProperty('--bar',bar()*width+'px');root.style.setProperty('--tick',project.grid*width+'px');
  root.style.setProperty('--color',colors[project.index%colors.length]);
  const ruler=node('div','vruler',root);node('span','',ruler,'BAR');
  for(let i=0;i<project.bars;i++)node('b','',ruler,i+1).style.left=gutter+5+i*bar()*width+'px';
  for(let m=topPitch;m>=bottomPitch;m--){
    const lane=node('div','vlane'+([1,3,6,8,10].includes(m%12)?' dark':''),root);
    const key=node('span','',lane,isDrum(t)&&({36:'Kick',38:'Snare',42:'Hat'})[m]||noteName(m));
    key.onclick=()=>audition(t,{midi:m,velocity:96});
    lane.ondblclick=e=>{if(e.target===lane)addNote(m,snap((e.clientX-root.getBoundingClientRect().left-gutter)/width,project.grid));};
  }
  t.notes.forEach(n=>block(n));
  node('div','vcursor',root).hidden=true;
  if(focus){
    const pitches=t.notes.map(n=>n.midi);
    const center=pitches.length?(Math.min(...pitches)+Math.max(...pitches))/2:(isDrum(t)?38:60);
    $('scroll').scrollTop=(topPitch-center+1.5)*row-175;
    $('scroll').scrollLeft=0;
  }
  inspector();
}
function position(el,n){
  el.style.left=gutter+n.beat*width+'px'; el.style.top=(topPitch-n.midi+1)*row+1+'px';
  el.style.width=Math.max(7,n.duration*width-1)+'px';
  el.title=noteName(n.midi)+' · '+n.duration.toFixed(2)+' beats · velocity '+n.velocity;
  el.firstChild.textContent=noteName(n.midi);
}
function block(n){
  const el=node('button','vblock'+(selected===n?' picked':''),$('roll'));
  node('span','',el);node('i','',el);position(el,n);
  el.onpointerdown=e=>{
    if(session||drag||e.button!==0)return;
    e.preventDefault();selected=n;
    $('roll').querySelector('.picked')?.classList.remove('picked');el.classList.add('picked');
    drag={x:e.clientX,y:e.clientY,id:e.pointerId,el,orig:n,preview:{...n},resize:e.target.tagName==='I'};
    el.setPointerCapture(e.pointerId);$('roll').focus({preventScroll:true});inspector();
  };
  el.onclick=e=>{if(!e.detail&&!session){selected=n;renderRoll();$('roll').focus({preventScroll:true});audition(track(),n);}};
  el.onpointermove=e=>{
    if(drag?.id!==e.pointerId)return;
    const dx=e.clientX-drag.x,dy=e.clientY-drag.y;
    if(Math.abs(dx)+Math.abs(dy)<4&&!drag.moved)return;
    drag.moved=true;
    const p=drag.preview;
    if(drag.resize)p.duration=Math.min(length()-n.beat,Math.max(project.grid,snap(n.duration+dx/width,project.grid)));
    else {
      p.beat=Math.max(0,Math.min(length()-n.duration,n.beat+snap(dx/width,project.grid)));
      p.midi=Math.min(topPitch,Math.max(bottomPitch,n.midi-Math.round(dy/row)));
    }
    position(el,p);
  };
  el.onpointerup=e=>{
    if(drag?.id!==e.pointerId)return;
    const d=drag;drag=null;
    if(d.moved)edit(()=>Object.assign(n,d.preview));
    audition(track(),n);
  };
  el.onlostpointercapture=el.onpointercancel=()=>{if(drag?.el===el){drag=null;position(el,n);}};
}
function inspector(){
  $('selected').textContent=selected?noteName(selected.midi)+' · '+selected.duration.toFixed(2)+' beats · '+selected.velocity:'Select a note';
  $('velocity').value=selected?.velocity??90;$('velocity').style.setProperty('--fill',$('velocity').value/127*100+'%');controls();
}
function addNote(midi,beat){
  if(session||beat>=length()||beat<0)return;
  edit(()=>{selected={midi,beat,duration:Math.min(project.grid,length()-beat),velocity:90};track().notes.push(selected);});
  $('roll').querySelector('.picked').scrollIntoView({block:'nearest',inline:'nearest'});audition(track(),selected);
}
listen('note',()=>{
  const end=Math.max(0,...track().notes.map(n=>n.beat+n.duration));
  addNote(selected?.midi??(isDrum(track())?36:60),end>=length()?0:end);
});
listen('remove',()=>edit(()=>{track().notes=track().notes.filter(n=>n!==selected);selected=null;}));
$('velocity').onchange=()=>{if(selected)edit(()=>selected.velocity=+$('velocity').value);};
$('roll').onkeydown=e=>{
  if(session||!selected)return;
  if(['Delete','Backspace'].includes(e.key)){e.preventDefault();$('remove').click();return;}
  if(!e.key.startsWith('Arrow'))return;
  e.preventDefault();const n=selected,d=project.grid*(e.key==='ArrowLeft'?-1:1);
  edit(()=>{
    if(['ArrowUp','ArrowDown'].includes(e.key))n.midi=Math.max(bottomPitch,Math.min(topPitch,n.midi+(e.key==='ArrowUp'?1:-1)));
    else if(e.shiftKey)n.duration=Math.min(length()-n.beat,Math.max(project.grid,n.duration+d));
    else n.beat=Math.max(0,Math.min(length()-n.duration,n.beat+d));
  });
};

async function audio(){
  if(!ctx)ctx=new (window.AudioContext||window.webkitAudioContext)({latencyHint:'interactive'});
  await ctx.resume();
}
function syncMix(){
  if(!session?.mix)return;
  const solo=project.tracks.some(t=>t.solo);
  project.tracks.forEach((t,i)=>session.mix[i].gain.setTargetAtTime(t.mute||solo&&!t.solo?0:t.volume/100,ctx.currentTime,.01));
}
function startSource(source,out,when,end){
  source.connect(out);sounds.add(source);source.onended=()=>sounds.delete(source);
  source.start(when);source.stop(end);
}
function tone(t,n,when,duration,out){
  const [,wave,attack,brightness,sustain]=instruments[t.sound];
  const freq=440*2**((pitch(t,n)-69)/12),amp=.16*n.velocity/127;
  const env=ctx.createGain();env.connect(out);
  if(wave==='drum'){
    const kick=n.midi<38,hat=n.midi>=42,decay=hat?.07:kick?.32:.17;
    env.gain.setValueAtTime(amp*2,when);env.gain.exponentialRampToValueAtTime(.0001,when+decay);
    if(kick||!hat){
      const osc=ctx.createOscillator();osc.type=t.sound==='Drum kit'?'sine':'triangle';
      osc.frequency.setValueAtTime(kick?165:250,when);osc.frequency.exponentialRampToValueAtTime(kick?45:155,when+decay*.55);
      startSource(osc,env,when,when+decay);
    }
    if(!kick){
      const noise=ctx.createBufferSource();noise.buffer=ctx.createBuffer(1,Math.ceil(ctx.sampleRate*decay),ctx.sampleRate);
      const data=noise.buffer.getChannelData(0);for(let i=0;i<data.length;i++)data[i]=Math.random()*2-1;
      const filter=ctx.createBiquadFilter();filter.type='highpass';filter.frequency.value=hat?6200:1350;filter.connect(env);
      startSource(noise,filter,when,when+decay);
    }
    return;
  }
  const end=when+duration,peak=when+Math.min(attack,duration*.4);
  env.gain.setValueAtTime(0,when);env.gain.linearRampToValueAtTime(amp,peak);
  env.gain.exponentialRampToValueAtTime(amp*sustain,Math.min(end,peak+.4));env.gain.linearRampToValueAtTime(0,end+.035);
  const filter=ctx.createBiquadFilter();filter.type='lowpass';filter.frequency.value=Math.max(freq,brightness);filter.connect(env);
  for(const harmonic of [1,2]){
    const osc=ctx.createOscillator(),gain=ctx.createGain();
    osc.detune.setValueAtTime(0,when);
    osc.type=harmonic===1?wave:'sine';osc.frequency.value=freq*harmonic;
    gain.gain.value=harmonic===1?1:t.sound==='Organ'?.65:.17;gain.connect(filter);
    for(const [beat,cents] of n.bends||[])if(beat*beatSeconds()<duration)osc.detune.linearRampToValueAtTime(cents,when+beat*beatSeconds());
    startSource(osc,gain,when,end+.04);
  }
}
async function audition(t,n){
  if(session)return;
  try{await audio();if(!session&&visible){const gain=ctx.createGain();gain.gain.value=t.volume/100;gain.connect(ctx.destination);tone(t,n,ctx.currentTime,.38,gain);}}
  catch{status('Audio unavailable. Check your browser’s audio settings.');}
}
function click(when,strong){
  const osc=ctx.createOscillator(),gain=ctx.createGain();osc.frequency.value=strong?1300:850;
  gain.gain.setValueAtTime(.13,when);gain.gain.exponentialRampToValueAtTime(.0001,when+.045);
  gain.connect(ctx.destination);startSource(osc,gain,when,when+.05);
}
function schedule(s){
  const spb=beatSeconds(),horizon=(ctx.currentTime+.13-s.zero)/spb;
  while(s.nextClick<horizon && (s.repeat||s.nextClick<length())){
    const when=s.zero+s.nextClick*spb;
    if((s.nextClick<0||project.click)&&when>=ctx.currentTime)click(when,s.nextClick%bar()===0);
    s.nextClick++;
  }
  while(s.queue.length){
    if(s.index===s.queue.length){
      if(!s.repeat)break;
      s.index=0;s.cycle++;
    }
    const {n,i}=s.queue[s.index],beat=s.cycle*length()+n.beat;
    if(beat>horizon)break;
    const when=s.zero+beat*spb;
    if(when>=ctx.currentTime-.04)tone(project.tracks[i],n,Math.max(when,ctx.currentTime),n.duration*spb,s.mix[i]);
    s.index++;
  }
}
function send(msg){
  try{port?.send(msg);}catch{$('midi').textContent='MIDI output unavailable. Reconnect the port.';}
}
function release(){
  if(liveNote!=null){send([128,liveNote,0]);send(bendMessage(0,0));liveNote=null;}
}
function mapped(midi){
  return isDrum(track())?(midi<55?36:midi<65?38:42):midi;
}
function processVoice(s,event){
  if(event.end){
    release();
    if(s.kind==='record'&&event.end.start<length()*beatSeconds()){
      const n=recordedNote(event.end,project,length());n.midi=mapped(n.midi);
      if(isDrum(track()))n.bends=[];
      const prev=s.take.at(-1);
      if(prev&&prev.beat+prev.duration>n.beat){
        if(n.beat-prev.beat<1/480)s.take.pop();else prev.duration=n.beat-prev.beat;
        s.drawn=-1;
      }
      s.take.push(n);
    }
  }
  if(event.start&&port){
    liveNote=pitch(track(),{midi:mapped(event.start.midi)});
    send([144,liveNote,velocity(event.start.peak)]);
  }
  if(event.cents!=null&&liveNote!=null&&!isDrum(track()))send(bendMessage(0,event.cents));
}
function tick(s){
  if(session!==s)return;
  const elapsed=ctx.currentTime-s.zero,beat=elapsed/beatSeconds(),live=s.kind==='live';
  if(ctx.state!=='running'){stop('Audio interrupted.');return;}
  if(!live){
    if(!s.repeat&&beat>=length()){stop();return;}
    schedule(s);
    const pos=Math.max(0,beat%length());
    $('clock').textContent=beat<0?'−'+Math.ceil(-beat):Math.floor(pos/bar()+1)+'.'+(Math.floor(pos%bar())+1);
    for(const cursor of $('tracks').querySelectorAll('.vcursor')){
      cursor.hidden=beat<0;cursor.style.left=pos/length()*100+'%';
    }
    const cursor=$('roll').querySelector('.vcursor'),x=gutter+pos*width;
    cursor.hidden=beat<0;cursor.style.left=x+'px';
    const scroll=$('scroll');
    if(x>scroll.scrollLeft+scroll.clientWidth-25||x<scroll.scrollLeft+gutter)scroll.scrollLeft=Math.max(0,x-gutter-40);
  }
  if(!s.analyser||elapsed<0)return;
  if(!s.started){
    s.started=true;
    if(!live)status('Sing now · recording one pass. Finish early to keep the take.');
  }
  s.analyser.getFloatTimeDomainData(s.samples);
  const frame=detectPitch(s.samples,ctx.sampleRate,10**(project.gate/20),true);
  $('level').value=Math.min(1,frame.rms*6);
  const time=Math.max(0,elapsed-s.samples.length/ctx.sampleRate/2);
  processVoice(s,s.tracker.push(frame,time,project));
  const current=s.tracker.current;
  $('pitch').textContent=current?noteName(pitch(track(),{midi:mapped(current.midi)})):'—';
  if(live)return;
  if(s.drawn!==s.take.length){
    s.drawn=s.take.length;
    s.mini.querySelectorAll('i').forEach(el=>el.remove());
    s.take.forEach(n=>miniNote(s.mini,n));
    for(const el of $('roll').querySelectorAll('.vblock'))el.remove();
    s.take.forEach(n=>block(n));s.active=null;
  }
  if(current){
    const n=recordedNote({...current,end:time},project,length());n.midi=mapped(n.midi);
    if(!s.active){block(n);s.active=$('roll').lastElementChild;}
    position(s.active,n);
    const y=(topPitch-n.midi+1)*row;
    if(y<$('scroll').scrollTop+row||y>$('scroll').scrollTop+310)$('scroll').scrollTop=y-150;
  }
}
async function start(kind){
  if(session||drag)return;
  for(const source of sounds)source.stop();
  if(kind==='play'&&!project.tracks.some(t=>t.notes.length)){status('Record a layer or add a note to start.');return;}
  if(kind==='record'&&track().notes.length&&project.tracks.length>=12){status('Select an empty track or delete a track to record another layer.');return;}
  const s=session={kind,take:[],drawn:0,cycle:0,index:0,repeat:kind==='play'&&project.loop};
  controls();
  try{
    await audio();if(session!==s)return;
    if(kind!=='play'){
      if(!navigator.mediaDevices?.getUserMedia)throw Error('Open in a browser with microphone access over HTTPS or localhost.');
      status('Allow microphone access to start. Press Stop to cancel.');
      const stream=await navigator.mediaDevices.getUserMedia({audio:{echoCancellation:false,noiseSuppression:false,autoGainControl:false,channelCount:1}});
      if(session!==s){stream.getTracks().forEach(t=>t.stop());return;}
      s.stream=stream;
      stream.getTracks().forEach(t=>t.onended=()=>{if(session===s)stop('Microphone disconnected.');});
      s.source=ctx.createMediaStreamSource(stream);s.analyser=ctx.createAnalyser();
      s.analyser.fftSize=ctx.sampleRate>60000?8192:4096;
      s.source.connect(s.analyser);s.samples=new Float32Array(s.analyser.fftSize);s.tracker=new VoiceTracker();
      if(kind==='record'){
        s.before=structuredClone(project);
        if(track().notes.length){
          const t=makeTrack(track().sound);t.octave=track().octave;
          project.index=project.tracks.push(t)-1;
        }
        selected=null;render(true);s.mini=$('tracks').querySelector('.chosen .vmini');
      }
    }
    s.mix=project.tracks.map(()=>{const g=ctx.createGain();g.connect(ctx.destination);return g;});syncMix();
    s.queue=project.tracks.flatMap((t,i)=>t.notes.map(n=>({n,i}))).sort((a,b)=>a.n.beat-b.n.beat);
    const lead=kind==='record'&&project.count?bar():0;
    s.zero=ctx.currentTime+.06+lead*beatSeconds();s.nextClick=-lead;
    status(kind==='play'?'Playing your arrangement.':kind==='live'?'Live MIDI on channel 1. Record on the armed track in Logic.':lead?'Count-in · start singing on beat one.':'Sing now · recording one pass.');
    tick(s);s.timer=setInterval(()=>tick(s),22);
  }catch(error){
    if(session===s)stop(error.name==='NotAllowedError'?'Microphone access denied. Allow access in browser settings and try again.':error.message);
  }
}
function stop(message){
  const s=session;if(!s)return;
  session=null;clearInterval(s.timer);
  if(s.tracker&&s.zero!=null)processVoice(s,s.tracker.finish(Math.max(0,ctx.currentTime-s.zero)));
  release();s.stream?.getTracks().forEach(t=>t.stop());s.source?.disconnect();
  for(const source of sounds){try{source.stop();}catch{}}
  sounds.clear();s.mix?.forEach(g=>g.disconnect());
  if(s.before){
    project=s.before;
    if(s.take.length){
      remember();
      if(track().notes.length){
        const t=makeTrack(track().sound);t.octave=track().octave;
        project.index=project.tracks.push(t)-1;
      }
      track().notes=s.take;save();
      status(s.take.length+' notes recorded. Sing again for another layer or choose a new instrument.');
    }else status('No clear notes captured. Try a lower noise gate or move closer to the mic.');
  }else status('Stopped. Your tracks are ready.');
  if(message)status(message);
  $('clock').textContent='1.1';$('pitch').textContent='—';$('level').value=0;
  render(!!s.take.length);
}
listen('record',()=>session?stop():start('record'));
listen('play',()=>session?stop():start('play'));
listen('live',()=>session?stop():start('live'));
function ports(){
  const outputs=[...access.outputs.values()].filter(p=>p.state==='connected');
  if(port&&!outputs.includes(port)){stop('MIDI device disconnected.');release();port=null;}
  $('port').replaceChildren(new Option('Live MIDI off',''),...outputs.map(p=>new Option(p.name,p.id)));
  $('port').value=port?.id||'';
  $('midi').textContent=outputs.length?'Choose Logic Pro Virtual In, then arm your Logic instrument and start recording in Logic. Sing live sends on channel 1.':'No outputs found. Enable Logic Pro Virtual In under Settings → MIDI → Inputs, or export a .mid file.';
  controls();
}
listen('connect',async()=>{
  if(!navigator.requestMIDIAccess){$('midi').textContent='Web MIDI unavailable. Try Chrome on Mac or export a .mid file.';return;}
  try{access=await navigator.requestMIDIAccess();access.onstatechange=ports;ports();}
  catch{$('midi').textContent='MIDI access denied. Allow MIDI in browser settings or export a .mid file.';}
});
$('port').onchange=()=>{release();port=access.outputs.get($('port').value);controls();};
for(const id of ['single','export'])listen(id,()=>{
  const tracks=id==='single'?[track()]:project.tracks.filter(t=>t.notes.length);
  const url=URL.createObjectURL(new Blob([midiFile(tracks,project,length())],{type:'audio/midi'}));
  const a=document.createElement('a');a.href=url;a.download=(id==='single'?track().name:'Tabber layers')+'.mid';
  document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),30000);
});
window.addEventListener('voice-mode-change',e=>{
  visible=e.detail;
  if(!visible){drag=null;stop();}
  else if(!session)render(true);
});
window.addEventListener('pagehide',()=>stop());
document.addEventListener('visibilitychange',()=>{if(document.hidden)stop();});
window.addEventListener('keydown',e=>{
  if(!visible)return;
  if(e.key==='Escape'){
    if(drag){drag=null;renderRoll();}
    stop();
  }
  if(e.code==='Space'&&!['INPUT','SELECT','BUTTON','TEXTAREA'].includes(e.target.tagName)&&!document.getElementById('help-dialog').open){
    e.preventDefault();if(!e.repeat)$('play').click();
  }
});
