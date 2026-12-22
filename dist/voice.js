import { KEYS, detectPitch, measureBeats, snap } from './transcription.js';
import { noteName } from './engine.js';
import { instruments, isDrum, pitch, velocity, VoiceTracker, recordedNote, appendTake, barsForBeat, regionOf, regionsFor, overdubTarget, midiFile, bendMessage } from './midi.js';

const $=id=>document.getElementById('v'+id);
const listen=(id,fn)=>$(id).addEventListener('click',fn);
const status=message=>$('status').textContent=message;
const colors=['#62dda2','#62b6fc','#c09afa','#ffa364','#f687ae','#5ed5dc'];
const storage='tabber-voice-v1';
function makeTrack(sound='Grand piano') {
  return {sound,name:sound,octave:instruments[sound][5]??0,volume:80,mute:false,solo:false,notes:[]};
}
let project={tracks:[makeTrack()],index:0,tempo:100,key:'C',bars:4,meter:'4/4',grid:.25,
  quantize:70,smoothing:60,correction:70,bends:false,gate:-42,loop:true,click:false,count:true};
try {
  const saved=JSON.parse(localStorage.getItem(storage));
  if(saved?.tracks?.length && saved.tracks.every(t=>Object.hasOwn(instruments,t.sound)&&Array.isArray(t.notes))
    && Number.isSafeInteger(saved.bars)&&saved.bars>0&&['4/4','3/4','6/8'].includes(saved.meter)
    && [.25,.5,1].includes(saved.grid)&&saved.tracks[saved.index]) project=saved;
} catch { /* Start a fresh sketch if storage is inaccessible. */ }
project.hold??=145;project.overdub??=false;
let region=null;
const track=()=>project.tracks[project.index];
const bar=()=>measureBeats(project.meter);
const length=()=>project.bars*bar();
const beatSeconds=()=>60/project.tempo;
let width=64;
const row=25, gutter=54, topPitch=108, bottomPitch=24;
const undo=[],redo=[];
let selected=null,drag=null,ctx,session=null,visible=false,access,port,liveNote;
let positionBeat=0, scrubbing=false;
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
  to.push(project); project=from.pop(); selected=null;region=null; save(); render(true);
});
$('key').replaceChildren(...KEYS.map(([k,label])=>new Option(label,k)));
const fields=['overdub','hold','key','tempo','meter','bars','grid','loop','count','click','quantize','correction','gate','smoothing','bends'];
const checkbox=el=>el.type==='checkbox';
function showValue(id){
  const el=$(id);
  if(el.type==='range'){
    $(id+'Out').textContent=el.value+(id==='gate'?' dB':id==='hold'?' ms':'%');
    el.style.setProperty('--fill',((+el.value-Number(el.min||0))/(Number(el.max||100)-Number(el.min||0))*100)+'%');
  }
}
for(const id of fields){
  const el=$(id);
  el.oninput=()=>showValue(id);
  el.onchange=()=>{
    const value=id==='bars'&&el.value==='more'?project.bars+4:checkbox(el)?el.checked:id==='key'||id==='meter'?el.value:id==='tempo'?Math.max(40,Math.min(220,Math.round(+el.value))):+el.value;
    const limit=(id==='bars'?value:project.bars)*(id==='meter'?measureBeats(value):bar());
    if(project.tracks.some(t=>t.notes.some(n=>n.beat+n.duration>limit+.00001))){
      status('Increase the bar count first so the loop can fit all notes.');render();return;
    }
    if(session && (id==='click'||id==='loop')){
      project[id]=value;
      if(id==='loop'){
        session.repeat=value;
        if(session.zero!=null)session.end=(1+Math.floor(Math.max(0,(ctx.currentTime-session.zero)/beatSeconds())/length()))*length();
      }
      save();return;
    }
    edit(()=>project[id]=value);
    if(id==='overdub')status(value?'Overdub on. Select a region and press R to layer notes into it.':'Overdub off. Each take stays on this track and the playhead advances.');
    if(el.tagName==='SELECT')el.blur();
  };
}
function addTrack(copy=false){
  if(project.tracks.length>=12)return;
  edit(()=>{
    const t=copy?structuredClone(track()):makeTrack(['Grand piano','Synth bass','Strings','Synth lead'][project.tracks.length%4]);
    if(copy)t.name+=' copy';
    t.mute=t.solo=false; project.index=project.tracks.push(t)-1; selected=null;region=null;
  },true);
}
listen('add',()=>addTrack());listen('duplicate',()=>addTrack(true));
listen('delete',()=>edit(()=>{
  project.tracks.splice(project.index,1);
  status('Track deleted. Undo to restore it.');
  if(!project.tracks.length)project.tracks.push(makeTrack());
  project.index=Math.min(project.index,project.tracks.length-1);selected=null;region=null;
},true));
function node(tag,cls,parent,label){
  const el=document.createElement(tag);el.className=cls;if(label!==undefined)el.textContent=label;parent.append(el);return el;
}
function moveRegion(i,r,delta,dest){
  edit(()=>{
    const source=project.tracks[i],target=project.tracks[dest];
    if(i!==dest){
      source.notes=source.notes.filter(n=>regionOf(n)!==r.id);
      const id=crypto.randomUUID();
      for(const n of r.notes)n.region=id;
      target.notes.push(...r.notes);
    }
    for(const n of r.notes)n.beat=Math.max(0,n.beat+delta);
    project.index=dest;region=regionOf(r.notes[0]);selected=null;
  },true);
}
function drawRegions(mini,t,i){
  const regions=regionsFor(t);
  const ends=[];
  for(const r of regions){
    let lane=ends.findIndex(end=>end<=r.start);
    if(lane<0)lane=ends.length;
    r.lane=lane;ends[lane]=r.end;
  }
  const recording=session?.kind==='record'&&project.index===i;
  const target=recording?regions.find(r=>r.id===session.target):null;
  const rows=Math.max(1,ends.length+(recording&&!target?1:0));
  const height=Math.max(40,Math.floor(87/rows));
  mini.parentElement.style.setProperty('--height',Math.max(98,rows*height+11)+'px');
  function stripe(lane){
    const el=node('div','vregion',mini);
    el.style.top=lane*height+'px';el.style.height=height-2+'px';
    el.dataset.name=t.name;
    return el;
  }
  if(recording){
    session.mini=stripe(target?.lane??ends.length);
    session.mini.classList.add('recording');
    session.mini.dataset.name='● Listening…';
    session.mini.style.left=session.offset/length()*100+'%';
    session.mini.style.right='0';
    session.mini.style.clipPath='inset(0 100% 0 0)';
  }
  for(const r of regions){
    const el=stripe(r.lane);
    if(regions.length>1)el.dataset.name=t.name+' · '+(regions.indexOf(r)+1);
    el.style.left=r.start/length()*100+'%';
    el.style.width=(r.end-r.start)/length()*100+'%';
    el.title=t.name+' · Drag to move · Backspace removes this take';
    el.setAttribute('role','button');el.tabIndex=0;
    el.setAttribute('aria-label',t.name+' region at beat '+(r.start+1).toFixed(2));
    el.setAttribute('aria-pressed',String(project.index===i&&region===r.id&&!selected));
    for(const n of r.notes)miniNote(el,n,r.start,r.end-r.start);
    el.onclick=e=>e.stopPropagation();
    el.onkeydown=e=>{
      if(session||e.key!=='Enter')return;
      e.preventDefault();project.index=i;region=r.id;selected=null;save();render(true);
    };
    el.onpointerdown=e=>{
      if(session||drag||e.button!==0)return;
      e.preventDefault();e.stopPropagation();
      el.setPointerCapture(e.pointerId);
      $('arrange').focus({preventScroll:true});
      project.index=i;region=r.id;selected=null;
      $('tracks').querySelector('.chosen').classList.remove('chosen');
      mini.parentElement.classList.add('chosen');
      $('tracks').querySelectorAll('.vregion').forEach(other=>other.setAttribute('aria-pressed',String(other===el)));
      drag={el,id:e.pointerId,x:e.clientX,y:e.clientY,delta:0,dest:i};
    };
    el.onpointermove=e=>{
      if(drag?.el!==el||e.pointerId!==drag.id)return;
      const dx=e.clientX-drag.x,dy=e.clientY-drag.y;
      if(Math.abs(dx)+Math.abs(dy)<4&&!drag.moved)return;
      drag.moved=true;
      const lanes=$('tracks').querySelectorAll('.vmini');
      const dest=Array.from(lanes).findIndex(lane=>{
        const rect=lane.parentElement.getBoundingClientRect();
        return rect.top<=e.clientY&&e.clientY<rect.bottom;
      });
      drag.dest=dest<0?i:dest;
      drag.delta=Math.max(-r.start,Math.min(length()-r.end,snap(dx/width,project.grid)));
      el.classList.add('moving');
      el.style.transform='translate('+drag.delta*width+'px,'+dy+'px)';
      lanes.forEach((lane,j)=>lane.classList.toggle('target',j===drag.dest));
    };
    el.onpointerup=e=>{
      if(drag?.el!==el||e.pointerId!==drag.id)return;
      const {delta,dest}=drag;drag=null;
      if(delta||dest!==i)moveRegion(i,r,delta,dest);
      else {save();render(true);}
      status('Region selected. Drag to move it, or press Backspace to remove this take.');
    };
    el.onlostpointercapture=el.onpointercancel=()=>{if(drag?.el===el){drag=null;render(true);}};
  }
}
function deleteSelection(){
  if(session)return;
  if(selected){$('remove').click();return;}
  if(region===null){$('delete').click();return;}
  edit(()=>{
    track().notes=track().notes.filter(n=>regionOf(n)!==region);
    region=null;
  },true);
  status('Region removed. Undo to restore it.');
}
function renderTracks(){
  $('tracks').replaceChildren();
  $('canvas').style.setProperty('--bar',100/project.bars+'%');
  $('canvas').style.setProperty('--beat',100/length()+'%');
  $('canvas').style.setProperty('--minimum',length()*56+'px');
  $('ruler').replaceChildren();
  for(let i=0;i<project.bars;i++)node('b','',$('ruler'),i+1);
  project.tracks.forEach((t,i)=>{
    const root=node('div','vtrack'+(i===project.index?' chosen':''),$('tracks'));
    root.style.setProperty('--color',colors[i%colors.length]);
    const line=node('div','vrow',root);
    const choose=()=>{
      if(session)return;
      project.index=i;selected=null;region=null;save();render(true);status('Track selected. Backspace deletes this track.');
    };
    const button=node('button','vchoose',line,i+1);button.onclick=choose;
    button.setAttribute('aria-label','Select track '+(i+1));
    line.onclick=e=>{if(e.target===line)choose();};
    button.setAttribute('aria-current',String(i===project.index));
    const name=node('input','',line);name.type='text';name.maxLength=35;name.value=t.name;name.setAttribute('aria-label','Track '+(i+1)+' name');
    name.title='Click to select track · Double-click to rename';
    name.onpointerdown=e=>{
      if(e.detail>1||document.activeElement===name)return;
      if(!e.pointerType||e.pointerType==='mouse'){
        e.preventDefault();
        if(i!==project.index||selected||region!==null)choose();
        else $('arrange').focus({preventScroll:true});
      }
    };
    name.ondblclick=()=>{name.focus();name.select();};
    name.onkeydown=e=>{if(e.key==='Enter')name.blur();};
    name.onchange=()=>edit(()=>t.name=name.value.trim()||t.sound);
    const sound=node('select','',line);sound.setAttribute('aria-label','Instrument '+(i+1));
    for(const label of Object.keys(instruments))sound.add(new Option(label,label));
    sound.value=t.sound;
    sound.onchange=()=>{
      edit(()=>{
        if(t.name===t.sound)t.name=sound.value;
        t.sound=sound.value;t.octave=instruments[t.sound][5]??0;
        project.index=i; selected=null;region=null;
      },true);
      audition(t,t.notes[0]||{midi:isDrum(t)?36:60,velocity:90});
    };
    const oct=node('select','',node('label','vOct',line,'Oct'));
    oct.dataset.fixed=String(isDrum(t));
    for(let j=-2;j<=2;j++)oct.add(new Option(j>0?'+'+j:String(j),String(j)));
    oct.value=t.octave;oct.disabled=isDrum(t);oct.onchange=()=>edit(()=>t.octave=+oct.value);
    for(const key of ['mute','solo']){
      const b=node('button',key,line,key==='mute'?'M':'S');
      b.title=key==='mute'?'Mute (M)':'Solo (S)';
      b.setAttribute('aria-label',key+' track '+(i+1));
      b.setAttribute('aria-pressed',String(t[key]));
      b.onclick=()=>{remember();t[key]=!t[key];save();b.setAttribute('aria-pressed',String(t[key]));syncMix();controls();
        const solo=project.tracks.some(t=>t.solo);
        $('tracks').querySelectorAll('.vmini').forEach((lane,j)=>{
          const part=project.tracks[j];lane.classList.toggle('quiet',part.mute||solo&&!part.solo);
        });};
    }
    const volume=node('input','',node('label','vvol',line,'Vol'));volume.type='range';volume.value=t.volume;
    volume.style.setProperty('--fill',t.volume+'%');
    volume.oninput=()=>{t.volume=+volume.value;volume.style.setProperty('--fill',t.volume+'%');syncMix();save();};
    const mini=node('div','vmini',root);
    mini.onclick=e=>{
      if(session||e.target!==mini)return;
      const beat=snap((e.clientX-mini.getBoundingClientRect().left)/width,project.grid);
      choose();seek(beat);
      status('Press R to record on '+track().name+' from here.');
    };
    if(!t.notes.length&&i===project.index)mini.dataset.hint='R   Record here';
    if(t.mute||(!t.solo&&project.tracks.some(t=>t.solo)))mini.classList.add('quiet');
    drawRegions(mini,t,i);

  });
}
function miniNote(mini,n,start=0,span=length()){
  const el=node('i','',mini);
  el.style.left=(n.beat-start)/span*100+'%';el.style.width=n.duration/span*100+'%';
  const fraction=Math.max(0,Math.min(1,.5+(60-n.midi)/36));
  el.style.top='calc('+fraction*100+'% + '+(20-27*fraction)+'px)';
  return el;
}
function controls(){
  const busy=!!session, recording=session?.kind==='record',live=session?.kind==='live'||session?.kind==='check';
  $('check').disabled=busy&&session.kind!=='check';
  $('check').textContent=session?.kind==='check'?'Stop check':'Check mic';
  $('play').setAttribute('aria-pressed',String(session?.kind==='play'));
  $('record').setAttribute('aria-pressed',String(recording));
  $('record').setAttribute('aria-label',recording?'Finish take':'Record on '+track().name);
  $('home').disabled=recording||live;
  $('stop').disabled=!busy;
  $('record').disabled=live;
  $('live').textContent=session?.kind==='live'?'Stop live':'Sing live';
  $('live').disabled=(!port||busy)&&session?.kind!=='live';
  for(const id of [...fields,'port','connect','delete','note'])$(id).disabled=busy;
  if(session?.kind==='play')$('loop').disabled=$('click').disabled=false;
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
  const bars=[...new Set([2,4,8,16,32,project.bars])].sort((a,b)=>a-b);
  $('bars').replaceChildren(...bars.map(n=>new Option(n+' bars',n)),new Option('+4 bars','more'));
  for(const id of fields){
    const el=$(id);if(checkbox(el))el.checked=project[id];else el.value=id==='grid'?String(project.grid).replace(/^0/,''):project[id];showValue(id);
  }
  renderTracks();width=$('ruler').clientWidth/length()||64;renderRoll(focus);controls();
  paint(positionBeat>=length()?0:positionBeat);
  if(focus&&visible){
    const lane=$('tracks').querySelector('.chosen');
    const view=$('arrange');
    if(lane.offsetTop<view.scrollTop+32)view.scrollTop=lane.offsetTop-32;
    else if(lane.offsetTop+lane.offsetHeight>view.scrollTop+view.clientHeight)view.scrollTop=lane.offsetTop+lane.offsetHeight-view.clientHeight;
  }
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
  node('div','vcursor',root).style.left=gutter+positionBeat*width+'px';
  if(focus){
    const pitches=t.notes.map(n=>n.midi);
    const center=pitches.length?(Math.min(...pitches)+Math.max(...pitches))/2:(isDrum(t)?38:60);
    $('scroll').scrollTop=(topPitch-center+1.5)*row-($('scroll').clientHeight||300)/2;
    $('scroll').scrollLeft=$('arrange').scrollLeft;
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
    e.preventDefault();region=null;selected=n;
    $('tracks').querySelector('.vregion[aria-pressed=true]')?.setAttribute('aria-pressed','false');
    $('roll').querySelector('.picked')?.classList.remove('picked');el.classList.add('picked');
    drag={x:e.clientX,y:e.clientY,id:e.pointerId,el,orig:n,preview:{...n},resize:e.target.tagName==='I'};
    el.setPointerCapture(e.pointerId);$('roll').focus({preventScroll:true});inspector();
  };
  el.onclick=e=>{if(!e.detail&&!session){region=null;selected=n;renderRoll();$('roll').focus({preventScroll:true});audition(track(),n);}};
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
  edit(()=>{selected={region:region??0,midi,beat,duration:Math.min(project.grid,length()-beat),velocity:90};track().notes.push(selected);region=null;});
  $('roll').querySelector('.picked').scrollIntoView({block:'nearest',inline:'nearest'});audition(track(),selected);
}
listen('note',()=>{
  const end=positionBeat>0?Math.min(length()-project.grid,snap(positionBeat,project.grid)):Math.max(0,...track().notes.map(n=>n.beat+n.duration));
  addNote(selected?.midi??(isDrum(track())?36:60),end>=length()?0:end);
});
listen('remove',()=>edit(()=>{track().notes=track().notes.filter(n=>n!==selected);selected=null;region=null;}));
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
  while(s.nextClick<horizon && (s.repeat||s.nextClick<s.end)){
    const when=s.zero+s.nextClick*spb;
    if((s.nextClick<s.offset||project.click)&&when>=ctx.currentTime)click(when,s.nextClick%bar()===0);
    s.nextClick++;
  }
  while(s.queue.length){
    if(s.index===s.queue.length){
      if(!s.repeat&&(s.cycle+1)*length()>=s.end)break;
      s.index=0;s.cycle++;
    }
    const {n,i}=s.queue[s.index],beat=s.cycle*length()+n.beat;
    if(beat>horizon||(!s.repeat&&beat>=s.end))break;
    const skip=Math.max(0,s.offset-beat);
    const when=s.zero+(beat+skip)*spb;
    if(skip<n.duration&&(!skip||!isDrum(project.tracks[i]))&&when>=ctx.currentTime-.04)
      tone(project.tracks[i],n,Math.max(when,ctx.currentTime),(n.duration-skip)*spb,s.mix[i]);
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
  if(event.start&&port&&s.kind!=='check'){
    liveNote=pitch(track(),{midi:mapped(event.start.midi)});
    send([144,liveNote,velocity(event.start.peak)]);
  }
  if(event.cents!=null&&liveNote!=null&&!isDrum(track()))send(bendMessage(0,event.cents));
}
function extendRecording(s,beat){
  const bars=barsForBeat(project.bars,bar(),beat);
  if(bars===project.bars)return;
  project.bars=bars;
  s.end=length();
  s.drawn=-1;
  render();
  s.mini.dataset.name='● '+track().name;
}
function tick(s){
  if(session!==s)return;
  const elapsed=ctx.currentTime-s.zero,beat=elapsed/beatSeconds(),live=s.kind==='live'||s.kind==='check';
  if(ctx.state!=='running'){stop('Audio interrupted.');return;}
  if(!live){
    if(s.kind==='record')extendRecording(s,beat+.25);
    if(!s.repeat&&beat>=s.end){positionBeat=0;stop();return;}
    schedule(s);
    paint(beat<s.offset?s.offset:beat%length(),true);
    if(beat<s.offset&&s.lead)$('clock').textContent='−'+Math.min(s.lead,Math.ceil(s.offset-beat));
  }
  if(!s.analyser||beat<s.offset)return;
  if(!s.started){
    s.started=true;
    if(!live){
      s.mini.dataset.name='● '+track().name;
      status('Recording on '+track().name+'. Press Space to finish.');
    }
  }
  s.analyser.getFloatTimeDomainData(s.samples);
  const frame=detectPitch(s.samples,ctx.sampleRate,10**(project.gate/20),true);

  const time=Math.max(s.offset*beatSeconds(),elapsed-s.samples.length/ctx.sampleRate/2);
  processVoice(s,s.tracker.push(frame,time,project));
  const current=s.tracker.current;
  // Report the uncorrected input separately from the assigned instrument.
  // Limit text changes so a singer can read the tuner between notes.
  if(s.readout==null || elapsed-s.readout>=.08 || current!==s.displayNote){
    s.displayNote=current;
    s.readout=elapsed;
    const db=Math.round(20*Math.log10(Math.max(.0001,frame.rms)));
    $('level').value=Math.max(0,(db+60)/60);
    $('tuning').hidden=false;
    const cents=frame.cents;
    const input=frame.midi!=null ? noteName(frame.midi)+' '+(cents>0?'+':'')+cents+'¢' :
      db<project.gate?'Below gate':'No clear pitch';
    $('tuning').textContent=db+' dB · '+input;
    $('pitch').textContent=current?'→ '+noteName(pitch(track(),{midi:mapped(current.midi)})):'—';
  }
  if(live)return;
  // Grow the recording strip from the punch-in point while keeping note positions absolute.
  const span=length()-s.offset;
  s.mini.style.clipPath='inset(0 '+(length()-beat)/span*100+'% 0 0)';
  if(s.drawn!==s.take.length){
    s.preview?.remove();s.active?.remove();s.preview=s.active=null;
    if(s.drawn<0){
      // The timeline grew or quantization shortened a prior note.
      s.mini.querySelectorAll('i').forEach(el=>el.remove());
      $('roll').querySelectorAll('.vblock').forEach(el=>el.remove());
      track().notes.forEach(n=>block(n));
      s.drawn=0;
    }
    while(s.drawn<s.take.length){
      const note=s.take[s.drawn++];
      miniNote(s.mini,note,s.offset,span);block(note);
    }
  }
  if(current){
    const n=recordedNote({...current,end:time},project,length());n.midi=mapped(n.midi);
    if(!s.active){block(n);s.active=$('roll').lastElementChild;}
    position(s.active,n);
    if(!s.preview)s.preview=miniNote(s.mini,n,s.offset,span);
    else s.preview.style.width=n.duration/span*100+'%';
    const y=(topPitch-n.midi+1)*row;
    if(y<$('scroll').scrollTop+row||y>$('scroll').scrollTop+$('scroll').clientHeight-25)$('scroll').scrollTop=y-$('scroll').clientHeight/2;
  }
}
async function start(kind){
  if(session||drag||scrubbing)return;
  if(kind!=='live'){$('options').hidden=true;$('setup').setAttribute('aria-expanded','false');}
  for(const source of sounds)source.stop();
  const target=kind==='record'&&project.overdub?
    overdubTarget(track(),selected?regionOf(selected):region,positionBeat):null;
  const offset=target&&(positionBeat<target.cue||positionBeat>=target.end)?target.cue:positionBeat;
  const s=session={kind,originalBars:project.bars,target:target?.id,end:length(),offset:kind==='live'||kind==='check'?0:offset,take:[],drawn:0,cycle:0,index:0,repeat:kind==='play'&&project.loop};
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
      // About 43 ms at 48 kHz, enough for two periods of a low sung note.
      s.analyser.fftSize=2**Math.round(Math.log2(ctx.sampleRate*.044));
      // Reduce mic rumble and high-frequency hiss before pitch estimation.
      const low=ctx.createBiquadFilter(),high=ctx.createBiquadFilter();
      low.type='highpass';low.frequency.value=48;
      high.type='lowpass';high.frequency.value=2800;
      s.source.connect(low).connect(high).connect(s.analyser);
      s.samples=new Float32Array(s.analyser.fftSize);s.tracker=new VoiceTracker();
      if(kind==='record'){
        selected=null;region=null;render(true);paint(s.offset,true);
      }
    }
    s.mix=project.tracks.map(()=>{const g=ctx.createGain();g.connect(ctx.destination);return g;});syncMix();
    s.queue=project.tracks.flatMap((t,i)=>t.notes.map(n=>({n,i}))).sort((a,b)=>a.n.beat-b.n.beat);
    const lead=kind==='record'&&project.count?bar():0;
    s.lead=lead;
    s.zero=ctx.currentTime+(kind==='play'||lead ? .06 : 0)+(lead-s.offset)*beatSeconds();s.nextClick=Math.ceil(s.offset)-lead;
    status(kind==='check'?'Sing one note. The arrow shows the MIDI note after correction and instrument settings.':kind==='play'?'Playing your arrangement.':kind==='live'?'Live MIDI on channel 1. Record on the armed track in Logic.':lead?'Count-in · start singing on beat one.':'Sing now · recording one pass.');
    tick(s);s.timer=setInterval(()=>tick(s),s.analyser?10:22);
  }catch(error){
    if(session===s)stop(error.name==='NotAllowedError'?'Microphone access denied. Allow access in browser settings and try again.':error.message);
  }
}
function stop(message){
  const s=session;if(!s)return;
  session=null;clearInterval(s.timer);
  const elapsed=s.zero==null?0:Math.max(0,ctx.currentTime-s.zero);
  const stopBeat=elapsed/beatSeconds();
  if(s.kind==='record')project.bars=barsForBeat(project.bars,bar(),stopBeat);
  if(s.tracker&&s.zero!=null)processVoice(s,s.tracker.finish(elapsed));
  release();s.stream?.getTracks().forEach(t=>t.stop());s.source?.disconnect();
  for(const source of sounds){try{source.stop();}catch{}}
  sounds.clear();s.mix?.forEach(g=>g.disconnect());
  if(s.kind==='record'&&s.mini){
    project.bars=s.originalBars;
    positionBeat=s.offset;
    if(s.take.length){
      remember();
      const overlapping=project.overdub&&s.target==null?
        regionsFor(track()).find(r=>s.take.some(n=>n.beat<r.end&&n.beat+n.duration>r.start)):null;
      region=s.target??overlapping?.id??crypto.randomUUID();
      positionBeat=appendTake(track(),s.take,region,s.offset,stopBeat,project);
      project.bars=barsForBeat(project.bars,bar(),Math.max(stopBeat,positionBeat));
      save();
      status(project.overdub?'Overdub saved. Press R to sing another part from the same start.':
        'Region saved on '+track().name+'. Press R to continue or click an empty spot to record there.');
    }else status('No clear notes captured. Try a lower noise gate or move closer to the mic.');
  }else status('Stopped. Your tracks are ready.');
  if(message)status(message);
  $('pitch').textContent='—';$('level').value=0;$('tuning').hidden=true;
  render(!!s.take.length);
  if(s.take.length)paint(positionBeat,true);
}
listen('record',()=>{
  if(session?.kind==='play')stop();
  if(session)stop();else start('record');
});
listen('play',()=>session?stop():start('play'));
listen('check',()=>session?stop():start('check'));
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

function paint(beat,follow=false){
  positionBeat=beat;
  const unit=project.meter==='6/8'?.5:1;
  $('clock').textContent=(1+Math.floor(beat/bar()))+'.'+(1+Math.floor(beat%bar()/unit));
  const ruler=$('ruler'),x=beat/length()*ruler.clientWidth;
  $('head').style.left=ruler.offsetLeft+x+'px';
  $('head').hidden=x+0.5<$('arrange').scrollLeft;
  $('roll').querySelector('.vcursor').style.left=gutter+beat*width+'px';
  if(follow){
    for(const [view,left,margin] of [[$('arrange'),x,ruler.offsetLeft],[$('scroll'),beat*width,gutter]]){
      if(view.clientWidth&&(left<view.scrollLeft||left>view.scrollLeft+view.clientWidth-margin-4))
        view.scrollLeft=Math.max(0,left-30);
    }
  }
}
function resizeRoll(){
  if(!visible||!$('ruler').clientWidth)return;
  width=$('ruler').clientWidth/length();
  const root=$('roll');
  root.style.width=gutter+length()*width+'px';
  root.style.setProperty('--bar',bar()*width+'px');
  root.style.setProperty('--tick',project.grid*width+'px');
  root.querySelectorAll('.vruler b').forEach((b,i)=>b.style.left=gutter+5+i*bar()*width+'px');
  const notes=session?.kind==='record'?[...track().notes,...session.take]:track().notes;
  root.querySelectorAll('.vblock').forEach((el,i)=>{if(notes[i])position(el,notes[i]);});
  paint(positionBeat);
}
new ResizeObserver(resizeRoll).observe($('ruler'));
for(const [from,to] of [['arrange','scroll'],['scroll','arrange']]){
  $(from).addEventListener('scroll',()=>{
    if(from==='arrange')$('head').hidden=positionBeat/length()*$('ruler').clientWidth+0.5<$('arrange').scrollLeft;
    if(visible&&!$('editor').hidden&&Math.abs($(from).scrollLeft-$(to).scrollLeft)>1)
      $(to).scrollLeft=$(from).scrollLeft;
  });
}
function seek(beat){
  if(session&&session.kind!=='play')return;
  const resume=!!session;
  stop();
  const next=Math.min(length()-project.grid,Math.max(0,beat));
  if(region!==null||selected){
    region=null;selected=null;
    $('tracks').querySelector('.vregion[aria-pressed=true]')?.setAttribute('aria-pressed','false');
    $('roll').querySelector('.picked')?.classList.remove('picked');
    inspector();
  }
  paint(next,true);
  if(resume)start('play');
}
listen('stop',()=>stop());
listen('home',()=>seek(0));
function scrub(e){
  const rect=$('ruler').getBoundingClientRect();
  seek(snap((e.clientX-rect.left)/rect.width*length(),project.grid));
}
$('ruler').onpointerdown=e=>{
  if(e.button!==0||scrubbing||drag||(session&&session.kind!=='play'))return;
  scrubbing={id:e.pointerId,resume:!!session};
  stop();$('ruler').setPointerCapture(e.pointerId);scrub(e);
};
$('ruler').onpointermove=e=>{if(scrubbing.id===e.pointerId)scrub(e);};
$('ruler').onlostpointercapture=()=>{
  const resume=scrubbing.resume;scrubbing=false;
  if(visible&&resume)start('play');
};
for(const [toggle,panel] of [['edit','editor'],['setup','options']])listen(toggle,()=>{
  $(panel).hidden=!$(panel).hidden;
  $(toggle).setAttribute('aria-expanded',String(!$(panel).hidden));
  if(panel==='editor'&&!$(panel).hidden){
    if(!session)renderRoll(true);
    $('scroll').scrollLeft=$('arrange').scrollLeft;
    paint(positionBeat,true);
  }
});
window.addEventListener('voice-mode-change',e=>{
  visible=e.detail;
  document.body.classList.toggle('voice-active',visible);
  if(!visible){drag=null;scrubbing=false;stop();}
  else if(!session)render(true);
});
window.addEventListener('pagehide',()=>stop());
document.addEventListener('visibilitychange',()=>{if(document.hidden)stop();});
let tabFocus=false;
window.addEventListener('pointerdown',()=>{tabFocus=false;});
window.addEventListener('keydown',e=>{
  if(e.key==='Tab')tabFocus=true;
  if(!visible||e.defaultPrevented||e.isComposing||document.querySelector('dialog[open]'))return;
  if(e.key==='Escape'){
    if(drag){drag=null;render();}
    if(!$('options').hidden)$('setup').click();
    stop();return;
  }
  if(drag||scrubbing||e.altKey||e.target.isContentEditable||
    e.target.matches('textarea,select,input:not([type=checkbox],[type=range])'))return;
  const key=e.key.toLowerCase();
  let action;
  if(e.metaKey||e.ctrlKey){
    if(key==='z')action=()=>$(e.shiftKey?'redo':'undo').click();
  }else if(!e.shiftKey){
    if(key==='backspace'||key==='delete')action=deleteSelection;
    const button={o:'overdub',' ':'play',r:'record',c:'loop',k:'click',e:'edit',enter:'home'}[key];
    if(key==='enter'&&e.target.matches('button')&&tabFocus)return;
    if(button)action=()=>$(button).click();
    if(key===','||key==='.')action=()=>seek(positionBeat+(key===','?-bar():bar()));
    if(key==='m'||key==='s')action=()=>$('tracks').querySelector(key==='m'?'.chosen .mute':'.chosen .solo').click();
  }
  if(action){e.preventDefault();if(!e.repeat)action();}
});
