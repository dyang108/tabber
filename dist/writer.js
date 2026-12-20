import { audioBus, scheduleNote } from './engine.js';
import { KEYS, MAX_BEATS, snap, measureBeats, detectPitch, biasPitchToKey, NoteTracker, quantizeNotes, validNotes, spellPitch, scoreMeasures, musicXML } from './transcription.js';
import { GUITAR_STRINGS, FRET_POSITIONS, guitarFingerings, assignGuitarFingerings, guitarTabText } from './guitar-tabs.js';

const $ = id => document.getElementById(id);
const storageKey = 'tabber-writer-v1';
const settings = { key:'C', tempo:96, meter:'4/4', grid:.5, gate:-42, position:'auto', favorKey:true };
let notes = [], selected = null, nextId = 1, active = false, recording = false, pending = false;
let micContext, stream, micSource, analyser, captureTimer, tracker, recordStart, originalNotes, lastRender = 0, request = 0;
let playbackContext, playbackBus, playbackTimer, playbackFrame, playbackAnchor, playIndex = 0, playing = false, playRequest = 0;
const sources = new Set(), undo = [], redo = [];
let drag = null;
const px = 62, rowHeight = 20, left = 52;
let high = 76, low = 40;
const status = (message, error = false) => { $('writer-status').textContent = message; $('writer-status').closest('.capture-panel').classList.toggle('error',error); };
const displayTime = seconds => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2,'0')}`;
const clone = value => value.map(n => ({...n}));
function remember(before = notes) { undo.push(clone(before)); if (undo.length > 50) undo.shift(); redo.length = 0; }
function save() {
  try { localStorage.setItem(storageKey,JSON.stringify({settings,notes})); $('writer-save').textContent = 'Score saved on this device'; }
  catch { $('writer-save').textContent = 'Device storage unavailable · export to keep your score'; }
}
function changeNotes(next, {history = true} = {}) {
  if (!validNotes(next)) { status('Notes need their own space. Choose a free beat or shorten the neighboring note.',true); render(); return false; }
  stopPlayback(); if (history) remember(); notes = clone(next).sort((a,b) => a.beat - b.beat);
  if (!notes.some(n => n.id === selected)) selected = null;
  save(); render(); return true;
}
function setMode(writer, voice = false) {
  window.dispatchEvent(new CustomEvent('voice-mode-change',{detail:voice}));
  $('voice').hidden = !voice;
  $('voice-mode').classList.toggle('active',voice);
  $('voice-mode').setAttribute('aria-pressed',String(voice));
  $('voice-link').classList.toggle('selected',voice);
  if (voice) window.dispatchEvent(new Event('writer-activate'));
  active = writer;
  if (writer) window.dispatchEvent(new Event('writer-activate'));
  else { stopCapture(); stopPlayback(); }
  $('writer-workspace').hidden = !writer; $('tab-workspace').hidden = writer || voice;
  document.querySelector('.transport').hidden = writer || voice;
  document.body.classList.toggle('writer-active',writer || voice);
  for (const [id,on] of [['writer-mode',writer],['tab-mode',!writer && !voice]]) { $(id).classList.toggle('active',on); $(id).setAttribute('aria-pressed',String(on)); }
  $('writer-link').classList.toggle('selected',writer); $('studio-link').classList.toggle('selected',!writer && !voice);
  document.querySelector('.breadcrumb strong').textContent = voice ? 'Voice to MIDI' : writer ? 'Auto writer' : 'Tab studio';
}
for (const id of ['voice-mode','voice-link']) $(id).addEventListener('click',()=>{ setMode(false,true); window.scrollTo({top:0}); });
$('writer-mode').addEventListener('click',() => setMode(true));
$('writer-link').addEventListener('click',() => { setMode(true); window.scrollTo({top:0,behavior:'smooth'}); });
for (const id of ['tab-mode','studio-link','new-session','mobile-new','mobile-example']) $(id).addEventListener('click',() => setMode(false));
document.querySelectorAll('[data-example]').forEach(el => el.addEventListener('click',() => setMode(false)));
window.addEventListener('tabber-play',stopPlayback);

$('writer-key').replaceChildren(...KEYS.map(([value,label]) => new Option(label,value)));
$('writer-position').replaceChildren(...FRET_POSITIONS.map(([value,label]) => new Option(label,value)));
function syncSettings() {
  for (const name of ['key','tempo','meter','grid','gate','position']) $('writer-'+name).value = settings[name];
  $('writer-gate-label').textContent = `${settings.gate} dB`;
  $('writer-key-bias').checked = settings.favorKey;
}
for (const name of ['key','tempo','meter','grid','position']) $('writer-'+name).addEventListener('change',event => {
  stopPlayback();
  const value = event.target.value;
  if (name === 'tempo') settings.tempo = Number.isFinite(Number(value)) && value !== '' ? Math.max(40,Math.min(220,Math.round(Number(value)))) : settings.tempo;
  else if (name === 'grid') settings.grid = Number(value);
  else settings[name] = value;
  syncSettings(); save(); render();
});
$('writer-gate').addEventListener('input',event => { settings.gate = Number(event.target.value); syncSettings(); save(); });
$('writer-key-bias').addEventListener('change',event => { settings.favorKey = event.target.checked; save(); });

function render() {
  renderStaff(); renderGuitarTab(); renderRoll(); inspector(); controls();
}
function controls() {
  const busy = recording || pending;
  $('writer-record').textContent = pending ? 'Cancel microphone request' : recording ? '■ Finish take' : '● Start listening';
  $('writer-record').classList.toggle('listening',busy); $('writer-record').setAttribute('aria-pressed',String(busy));
  for (const id of ['writer-demo','writer-add','writer-key','writer-tempo','writer-meter','writer-grid','writer-position']) $(id).disabled = busy;
  $('writer-undo').disabled = busy || !undo.length; $('writer-redo').disabled = busy || !redo.length;
  $('writer-play').disabled = busy || !notes.length || playing; $('writer-stop').disabled = !playing;
  $('writer-export').disabled = busy || !notes.length;
  for (const id of ['writer-tab-download','writer-tab-studio','writer-auto-fingering']) $(id).disabled = busy || !notes.length;
  $('writer-empty').hidden = !!notes.length;
}
function inspector() {
  const note = notes.find(n => n.id === selected), busy = recording || pending;
  $('writer-selection').textContent = note ? `${spellPitch(note.midi,settings.key).name} · selected` : 'Select a note to fine-tune it.';
  const pitch = $('writer-note-pitch');
  pitch.replaceChildren(...Array.from({length:49},(_,i) => new Option(spellPitch(i+40,settings.key).name,String(i+40))));
  for (const id of ['writer-note-pitch','writer-note-beat','writer-note-length','writer-note-fingering','writer-delete']) $(id).disabled = !note || busy;
  pitch.value = note?.midi ?? 60; $('writer-note-beat').value = note ? note.beat+1 : ''; $('writer-note-length').value = note?.duration ?? '';
  const fingered = assignGuitarFingerings(notes,settings.position).find(n => n.id === selected);
  $('writer-note-fingering').replaceChildren(new Option(fingered ? `Auto · string ${fingered.string+1}, fret ${fingered.fret}` : 'Select a note','auto'), ...guitarFingerings(note?.midi ?? 60).map(f => new Option(`String ${f.string+1} (${GUITAR_STRINGS[f.string].label}) · fret ${f.fret}`,String(f.string))));
  $('writer-note-fingering').value = Number.isInteger(note?.tabString) && guitarFingerings(note.midi).some(f => f.string === note.tabString) ? String(note.tabString) : 'auto';
}
const svgNS = 'http://www.w3.org/2000/svg';
function svg(tag, attributes = {}, text) {
  const el = document.createElementNS(svgNS,tag);
  for (const [name,value] of Object.entries(attributes)) el.setAttribute(name,String(value));
  if (text !== undefined) el.textContent = text;
  return el;
}
function staffY(midi) {
  const p = spellPitch(midi+12,settings.key), step = 'CDEFGAB'.indexOf(p.step) + p.octave*7;
  return 115-(step-30)*5;
}
function renderStaff() {
  const root = $('writer-score'), measures = scoreMeasures(notes,settings.meter), beats = measureBeats(settings.meter);
  const fifths = KEYS.find(k => k[0] === settings.key)[2], prefix = 100+Math.abs(fifths)*12;
  const width = Math.max(650,prefix+measures.length*beats*px+35);
  root.setAttribute('viewBox',`0 0 ${width} 205`); root.style.width = `${width}px`; root.replaceChildren();
  const line = (x1,y1,x2,y2,extra = {}) => root.append(svg('line',{x1,y1,x2,y2,stroke:'#a4ab98','stroke-width':.8,...extra}));
  for (let y = 75; y <= 115; y += 10) line(8,y,width-10,y);
  root.append(svg('text',{x:14,y:112,'font-size':57},'𝄞'),svg('text',{x:29,y:133,'font-size':12},'8'));
  const sharpYs = [70,85,65,80,95,75,90], flatYs = [90,75,95,80,100,85,105];
  for (let i = 0; i < Math.abs(fifths); i++) root.append(svg('text',{x:54+i*12,y:(fifths>0?sharpYs:flatYs)[i]+5,'font-size':22},fifths>0?'♯':'♭'));
  const [num,den] = settings.meter.split('/');
  root.append(svg('text',{x:prefix-30,y:91,'font-size':23,'font-weight':'bold'},num),svg('text',{x:prefix-30,y:112,'font-size':23,'font-weight':'bold'},den));
  root.append(svg('text',{x:10,y:30,'font-size':12,'font-family':'sans-serif',fill:'#7e8872'},`♩ = ${settings.tempo}  ·  ${KEYS.find(k=>k[0]===settings.key)[1]}`));
  measures.forEach((events,index) => {
    const startX = prefix+index*beats*px;
    if (index) line(startX-10,75,startX-10,115,{stroke:'#7e8872'});
    root.append(svg('text',{x:startX,y:57,'font-size':10,fill:'#8e9780','font-family':'sans-serif'},index+1));
    const accidentals = new Map();
    for (const event of events) {
      const x = startX+(event.beat-index*beats)*px+12;
      if (!event.note) {
        // Draw rests as vectors so notation also works without a music font.
        if(event.type==='whole'||event.type==='half') root.append(svg('rect',{x:x-5,y:event.type==='whole'?85:91,width:12,height:4}));
        else if(event.type==='quarter') root.append(svg('path',{d:`M${x+2} 81 l-4 9 6 8 -5 5 q-5 5 1 10 q-11 -5 -5 -12 l3 -4 -6 -8 6 -8 Z`}));
        else {
          root.append(svg('path',{d:`M${x+7} 86 L${x} 108`,fill:'none',stroke:'currentColor','stroke-width':1.8}));
          for(let f=0;f<(event.type==='16th'?2:1);f++) { const y=88+f*7; root.append(svg('circle',{cx:x,cy:y,r:3}),svg('path',{d:`M${x} ${y+2} Q${x+5} ${y+4} ${x+7-f*2} ${y-2}`,fill:'none',stroke:'currentColor','stroke-width':1.2})); }
        }
        if(event.dot) root.append(svg('circle',{cx:x+15,cy:93,r:1.6})); continue;
      }
      const note = event.note, p = spellPitch(note.midi+12,settings.key), y = staffY(note.midi);
      const group = svg('g',{'data-id':note.id,class:`score-note${note.id===selected?' selected':''}`});
      group.append(svg('title',{},`${spellPitch(note.midi,settings.key).name} · beat ${note.beat+1} · ${note.duration} beats`));
      for (let ledger = 125; ledger <= y; ledger += 10) group.append(svg('line',{x1:x-10,x2:x+10,y1:ledger,y2:ledger,stroke:'currentColor','stroke-width':1}));
      for (let ledger = 65; ledger >= y; ledger -= 10) group.append(svg('line',{x1:x-10,x2:x+10,y1:ledger,y2:ledger,stroke:'currentColor','stroke-width':1}));
      const signatureAlter = p.accidental ? (p.accidental === '♮' ? (fifths>0?1:-1) : 0) : p.alter;
      const previous = accidentals.get(p.step+p.octave) ?? signatureAlter;
      if (previous !== p.alter) group.append(svg('text',{x:x-21,y:y+5,'font-size':20},p.alter===0?'♮':p.alter>0?'♯':'♭'));
      accidentals.set(p.step+p.octave,p.alter);
      group.append(svg('ellipse',{cx:x,cy:y,rx:event.type==='whole'?8:6.5,ry:4.5,transform:`rotate(-18 ${x} ${y})`,fill:['whole','half'].includes(event.type)?'var(--white)':'currentColor',stroke:'currentColor','stroke-width':1.4}));
      const down = y<95, stemX = x+(down?-6:6), endY = y+(down?30:-30);
      if (event.type !== 'whole') group.append(svg('line',{x1:stemX,x2:stemX,y1:y,y2:endY,stroke:'currentColor','stroke-width':1.3}));
      const flags = event.type==='16th'?2:event.type==='eighth'?1:0;
      for(let f=0;f<flags;f++) { const y0=endY+(down?-f*7:f*7), s=down?-1:1; group.append(svg('path',{d:`M${stemX} ${y0} q${s*14} ${s*7} ${s*5} ${s*19} q${s*5} ${-s*12} ${-s*5} ${-s*13}`,fill:'currentColor'})); }
      if (event.dot) group.append(svg('circle',{cx:x+13,cy:y-2,r:1.8}));
      if (event.tieStart) group.append(svg('path',{d:`M${x+5} ${y+12} Q${x+event.duration*px/2} ${y+25} ${x+event.duration*px-6} ${y+12}`,fill:'none',stroke:'currentColor','stroke-width':1}));
      root.append(group);
    }
  });
  line(width-13,75,width-13,115,{stroke:'#6f7964','stroke-width':2});
}
$('writer-score').addEventListener('click',event => { const el=event.target.closest('[data-id]'); if(el && !recording && !pending) { selected=Number(el.dataset.id); render(); } });

function renderGuitarTab() {
  const root = $('writer-tab-roll'), beats = measureBeats(settings.meter);
  const end = Math.max(beats*2,Math.ceil(Math.max(0,...notes.map(n=>n.beat+n.duration))/beats)*beats);
  root.style.width = `${left+end*px+25}px`; root.replaceChildren();
  GUITAR_STRINGS.forEach((string,i) => {
    const row=document.createElement('div'); row.className='writer-tab-string'; row.style.top=`${48+i*28}px`;
    const label=document.createElement('span'); label.textContent=string.label; row.append(label); root.append(row);
  });
  for(let beat=0;beat<=end;beat+=settings.grid) {
    const line=document.createElement('div'); line.className='writer-tab-grid'+(Math.abs(beat%beats)<.001?' bar':''); line.style.left=`${left+beat*px}px`;
    if(Math.abs(beat%beats)<.001) { const label=document.createElement('span'); label.textContent=`${Math.round(beat/beats)+1}`; line.append(label); }
    root.append(line);
  }
  const fingered=assignGuitarFingerings(notes,settings.position);
  for(const note of fingered) {
    const el=document.createElement('div'); el.className='writer-tab-note'+(selected===note.id?' selected':''); el.dataset.noteId=note.id;
    el.style.left=`${left+note.beat*px}px`; el.style.top=`${38+note.string*28}px`; el.style.width=`${Math.max(14,note.duration*px-2)}px`;
    const label=document.createElement('button'); label.textContent=String(note.fret); label.setAttribute('aria-label',`${spellPitch(note.midi,settings.key).name}, string ${note.string+1}, fret ${note.fret}, ${note.duration} beats`);
    const handle=document.createElement('span'); handle.className='tab-note-resize'; handle.title='Drag to resize the note';
    el.title=`${spellPitch(note.midi,settings.key).name} · string ${note.string+1}, fret ${note.fret} · ${note.duration} beats${Number.isInteger(note.tabString)?' · chosen fingering':''}`;
    el.append(label,handle); root.append(el);
  }
  const playhead=document.createElement('div'); playhead.className='writer-tab-playhead'; playhead.hidden=!playing; root.append(playhead);
  $('writer-tab-summary').textContent=notes.length ? `${notes.length} notes · ${fingered.filter(n=>Number.isInteger(n.tabString)).length} chosen fingerings · drag vertically to try another string, horizontally to move, or drag the right edge to resize.` : 'Your recording becomes guitar tab here. Choose a fretboard position, then select any note to pick its string and fret.';
}
const tabRoll=$('writer-tab-roll');
tabRoll.addEventListener('pointerdown',event=> {
  const el=event.target.closest('.writer-tab-note'); if(!el||recording||pending||event.button!==0) return;
  event.preventDefault(); stopPlayback(); selected=Number(el.dataset.noteId);
  const note=notes.find(n=>n.id===selected), fingering=assignGuitarFingerings(notes,settings.position).find(n=>n.id===selected);
  drag={id:selected,pointer:event.pointerId,x:event.clientX,y:event.clientY,before:clone(notes),note:{...note},string:fingering.string,resize:event.target.classList.contains('tab-note-resize'),el,moved:false,source:'tab'};
  el.classList.add('selected'); inspector(); tabRoll.setPointerCapture(event.pointerId); tabRoll.focus({preventScroll:true});
});
tabRoll.addEventListener('pointermove',event=> {
  if(!drag||drag.source!=='tab'||event.pointerId!==drag.pointer) return;
  const dx=event.clientX-drag.x,dy=event.clientY-drag.y; if(Math.abs(dx)+Math.abs(dy)<4&&!drag.moved) return;
  drag.moved=true; const note=notes.find(n=>n.id===drag.id);
  if(drag.resize) note.duration=Math.max(settings.grid,snap(drag.note.duration+dx/px,settings.grid));
  else {
    note.beat=Math.max(0,snap(drag.note.beat+dx/px,settings.grid));
    if(Math.abs(dy)>=14) {
      const string=Math.max(0,Math.min(5,drag.string+Math.round(dy/28)));
      if(guitarFingerings(note.midi).some(f=>f.string===string)) note.tabString=string;
    }
  }
  const fingered=assignGuitarFingerings(notes,settings.position).find(n=>n.id===drag.id);
  drag.el.style.left=`${left+note.beat*px}px`; drag.el.style.top=`${38+fingered.string*28}px`; drag.el.style.width=`${Math.max(14,note.duration*px-2)}px`;
  drag.el.querySelector('button').textContent=String(fingered.fret); inspector();
});
tabRoll.addEventListener('pointerup',()=>endDrag());
tabRoll.addEventListener('pointercancel',()=>endDrag(true));
tabRoll.addEventListener('lostpointercapture',()=>endDrag(true));
tabRoll.addEventListener('keydown',event=> {
  if(recording||pending) return;
  const el=event.target.closest('.writer-tab-note'); if(el) selected=Number(el.dataset.noteId);
  const note=notes.find(n=>n.id===selected); if(!note) return;
  if(['Delete','Backspace'].includes(event.key)) { event.preventDefault(); $('writer-delete').click(); }
  else if(['ArrowUp','ArrowDown'].includes(event.key)) {
    event.preventDefault(); const choices=guitarFingerings(note.midi), current=assignGuitarFingerings(notes,settings.position).find(n=>n.id===selected);
    const index=choices.findIndex(f=>f.string===current.string), next=choices[Math.max(0,Math.min(choices.length-1,index+(event.key==='ArrowUp'?-1:1)))];
    editSelected({tabString:next.string}); tabRoll.focus({preventScroll:true});
  } else if(['ArrowLeft','ArrowRight'].includes(event.key)) {
    event.preventDefault(); const delta=(event.key==='ArrowRight'?1:-1)*settings.grid;
    editSelected(event.shiftKey?{duration:note.duration+delta}:{beat:note.beat+delta}); tabRoll.focus({preventScroll:true});
  }
});

function renderRoll() {
  const root = $('writer-roll'), beats = measureBeats(settings.meter);
  high = Math.min(88,Math.max(76,...notes.map(n=>n.midi+2))); low = Math.max(40,Math.min(52,...notes.map(n=>n.midi-2)));
  const end = Math.max(beats*2,Math.ceil(Math.max(0,...notes.map(n=>n.beat+n.duration))/beats)*beats+beats);
  root.style.width = `${left+end*px+20}px`; root.style.height = `${24+(high-low+1)*rowHeight}px`; root.replaceChildren();
  for(let midi=high;midi>=low;midi--) {
    const row=document.createElement('div'); row.className='piano-row'+([1,3,6,8,10].includes(midi%12)?' black':''); row.style.top=`${24+(high-midi)*rowHeight}px`;
    const label=document.createElement('span'); label.textContent=spellPitch(midi,settings.key).name; row.append(label); root.append(row);
  }
  for(let beat=0;beat<=end;beat+=settings.grid) {
    const line=document.createElement('div'); line.className='piano-grid'+(Math.abs(beat%beats)<.001?' bar':''); line.style.left=`${left+beat*px}px`;
    if(Math.abs(beat%beats)<.001) { const label=document.createElement('span'); label.textContent=`${Math.round(beat/beats)+1}`; line.append(label); }
    root.append(line);
  }
  for(const note of notes) {
    const el=document.createElement('button'); el.className='piano-note'+(selected===note.id?' selected':''); el.dataset.id=note.id;
    el.style.left=`${left+note.beat*px}px`; el.style.top=`${25+(high-note.midi)*rowHeight}px`; el.style.width=`${Math.max(12,note.duration*px-2)}px`;
    el.textContent=spellPitch(note.midi,settings.key).name; el.setAttribute('aria-label',`${el.textContent}, beat ${note.beat+1}, ${note.duration} beats. Arrow keys move; Shift and left or right resize.`); el.setAttribute('aria-pressed',String(selected===note.id));
    const handle=document.createElement('span'); handle.className='note-resize'; handle.title='Drag to change note length'; el.append(handle); root.append(el);
  }
  const playhead=document.createElement('div'); playhead.className='writer-roll-playhead'; playhead.hidden=!playing; root.append(playhead);
}
$('writer-roll').addEventListener('pointerdown',event => {
  const el=event.target.closest('.piano-note'); if(!el || recording || pending || event.button!==0) return;
  event.preventDefault(); stopPlayback(); selected=Number(el.dataset.id); const note=notes.find(n=>n.id===selected);
  drag={id:selected,pointer:event.pointerId,x:event.clientX,y:event.clientY,before:clone(notes),note:{...note},resize:event.target.classList.contains('note-resize'),el,moved:false};
  el.classList.add('selected'); inspector(); $('writer-roll').setPointerCapture(event.pointerId); $('writer-roll').focus({preventScroll:true});
});
$('writer-roll').addEventListener('pointermove',event => {
  if(!drag || drag.source==='tab' || event.pointerId!==drag.pointer) return;
  const dx=event.clientX-drag.x,dy=event.clientY-drag.y; if(Math.abs(dx)+Math.abs(dy)<4 && !drag.moved) return;
  drag.moved=true;
  const note=notes.find(n=>n.id===drag.id);
  if(drag.resize) note.duration=Math.max(settings.grid,snap(drag.note.duration+dx/px,settings.grid));
  else { note.beat=Math.max(0,snap(drag.note.beat+dx/px,settings.grid)); note.midi=Math.max(40,Math.min(88,drag.note.midi-Math.round(dy/rowHeight))); }
  drag.el.style.left=`${left+note.beat*px}px`; drag.el.style.top=`${25+(high-note.midi)*rowHeight}px`; drag.el.style.width=`${Math.max(12,note.duration*px-2)}px`; inspector();
});
function endDrag(cancel = false) {
  if(!drag) return;
  const action=drag; drag=null;
  if(cancel || !validNotes(notes)) { notes=action.before; if(!cancel) status('That move overlaps another note or exceeds 256 beats. Try a free space.',true); }
  else if(action.moved) { remember(action.before); notes.sort((a,b)=>a.beat-b.beat); save(); }
  render();
}
$('writer-roll').addEventListener('pointerup',()=>endDrag());
$('writer-roll').addEventListener('pointercancel',()=>endDrag(true));
$('writer-roll').addEventListener('lostpointercapture',()=>endDrag(true));
function editSelected(patch) { if(recording||pending) return; changeNotes(notes.map(n=> {
  if(n.id!==selected) return n;
  const next={...n,...patch};
  if(Number.isInteger(next.tabString)&&!guitarFingerings(next.midi).some(f=>f.string===next.tabString)) delete next.tabString;
  return next;
})); }
$('writer-note-fingering').addEventListener('change',event=>editSelected({tabString:event.target.value==='auto'?null:Number(event.target.value)}));
$('writer-auto-fingering').addEventListener('click',()=>changeNotes(notes.map(note=>({...note,tabString:null}))));
$('writer-note-pitch').addEventListener('change',event=>editSelected({midi:Number(event.target.value)}));
$('writer-note-beat').addEventListener('change',event=>editSelected({beat:snap(Number(event.target.value)-1,.25)}));
$('writer-note-length').addEventListener('change',event=>editSelected({duration:snap(Number(event.target.value),.25)}));
$('writer-delete').addEventListener('click',()=> { if(!recording&&!pending) changeNotes(notes.filter(n=>n.id!==selected)); });
$('writer-roll').addEventListener('keydown',event=> {
  if(recording||pending) return;
  const el=event.target.closest('.piano-note'); if(el) selected=Number(el.dataset.id);
  const note=notes.find(n=>n.id===selected); if(!note) return;
  if(['Delete','Backspace'].includes(event.key)) { event.preventDefault(); $('writer-delete').click(); }
  else if(['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(event.key)) {
    event.preventDefault();
    if(event.key==='ArrowUp'||event.key==='ArrowDown') editSelected({midi:note.midi+(event.key==='ArrowUp'?1:-1)});
    else { const delta=(event.key==='ArrowRight'?1:-1)*settings.grid; editSelected(event.shiftKey?{duration:note.duration+delta}:{beat:note.beat+delta}); }
    $('writer-roll').focus({preventScroll:true});
  }
});
$('writer-add').addEventListener('click',()=> {
  if(notes.length>=512) { status('This score is full. Export it and start another take.',true); return; }
  const beat=Math.ceil(Math.max(0,...notes.map(n=>n.beat+n.duration))/settings.grid)*settings.grid, note={id:nextId++,midi:60,beat,duration:settings.grid};
  selected=note.id; if(changeNotes([...notes,note])) $('writer-roll').querySelector(`[data-id="${note.id}"]`)?.scrollIntoView({block:'nearest',inline:'nearest'});
});
for(const [id,from,to] of [['writer-undo',undo,redo],['writer-redo',redo,undo]]) $(id).addEventListener('click',()=> {
  if(!from.length||recording||pending) return; stopPlayback(); to.push(clone(notes)); notes=from.pop(); selected=null; save(); render();
});
$('writer-demo').addEventListener('click',()=> {
  changeNotes([64,67,69,67,64,62,60].map((midi,i)=>({id:nextId++,midi,beat:i,duration:i===6?2:1})));
  status('A melody to make your own. Select a note above or drag one in the editor.');
});

async function startCapture() {
  if(!navigator.mediaDevices?.getUserMedia) { status('Microphone access is unavailable. Open Tabber on localhost or HTTPS in a browser with microphone support.',true); return; }
  const Audio=window.AudioContext||window.webkitAudioContext;
  if(!Audio) { status('This browser does not support audio capture. Try a recent Chrome, Firefox, or Safari.',true); return; }
  stopPlayback(); window.dispatchEvent(new Event('writer-activate')); endDrag(true);
  const token=++request; pending=true; controls(); status('Allow microphone access in your browser. You can cancel while waiting.');
  let acquired, audio;
  try {
    audio=new Audio(); micContext=audio;
    // Resume in the click gesture; do not wait for the permission dialog first.
    const resume=audio.resume().then(()=>null,error=>error);
    acquired=await navigator.mediaDevices.getUserMedia({audio:{echoCancellation:false,noiseSuppression:false,autoGainControl:false,channelCount:1}});
    if(token!==request) { acquired.getTracks().forEach(t=>t.stop()); return; }
    stream=acquired; const resumeError=await resume; if(resumeError) throw resumeError;
    if(token!==request) return;
    analyser=audio.createAnalyser(); analyser.fftSize=4096;
    micSource=audio.createMediaStreamSource(stream); micSource.connect(analyser);
    // No connection to speakers: the live guitar is never monitored back into the mic.
    originalNotes=clone(notes); tracker=new NoteTracker(); selected=null; recordStart=audio.currentTime; lastRender=0;
    recording=true; pending=false; controls(); inspector();
    acquired.getTracks().forEach(t=>t.addEventListener('ended',()=>{ if(recording) stopCapture('Microphone disconnected. Your captured notes are kept.'); }));
    status('Listening… Play separate notes at your chosen tempo. The first detected note starts the score.');
    const samples=new Float32Array(analyser.fftSize);
    captureTimer=setInterval(()=> {
      if(!recording) return;
      if(audio.state!=='running') { stopCapture('Audio was interrupted. Your captured notes are kept; start another take when ready.'); return; }
      analyser.getFloatTimeDomainData(samples);
      const elapsed=audio.currentTime-recordStart, detected=detectPitch(samples,audio.sampleRate,10**(settings.gate/20));
      const pitch=settings.favorKey ? biasPitchToKey(detected,settings.key) : detected;
      tracker.push(pitch,Math.max(0,elapsed-samples.length/audio.sampleRate/2));
      const level=Math.min(100,Math.max(0,(20*Math.log10(Math.max(pitch.rms,.00001))+60)/60*100));
      $('writer-level').style.width=`${level}%`; $('writer-level').parentElement.setAttribute('aria-valuenow',Math.round(level));
      $('writer-pitch').textContent=pitch.midi===null?'—':spellPitch(pitch.midi,settings.key).name;
      $('writer-cents').textContent=pitch.midi===null?'Waiting for a clear note':pitch.keyBiased?'Favored by your key':`${pitch.cents>0?'+':''}${pitch.cents} cents`;
      $('writer-clock').textContent=`${displayTime(elapsed)} / 2:00`;
      if(elapsed-lastRender>.18) {
        const raw=[...tracker.notes,...(tracker.active?[{...tracker.active,end:elapsed}]:[])];
        if(raw.length) { notes=quantizeNotes(raw,settings.tempo,settings.grid); nextId=Math.max(nextId,...notes.map(n=>n.id+1)); render(); }
        lastRender=elapsed;
      }
      if(elapsed>=120||tracker.notes.length>=500) stopCapture('Take complete. Review the score and adjust any notes below.');
    },30);
  } catch(error) {
    if(token!==request) return;
    const messages={NotAllowedError:'Microphone permission was denied. Allow microphone access in your browser settings, then try again.',NotFoundError:'No microphone found. Connect a microphone or audio interface and try again.',NotReadableError:'The microphone could not be opened. Check your audio device or close other apps using it.'};
    stopCapture(messages[error.name]||'Could not start the microphone. Check your browser and audio input, then try again.',true);
  } finally {
    if(token!==request) { acquired?.getTracks().forEach(t=>t.stop()); if(audio?.state!=='closed') audio?.close().catch(()=>{}); }
  }
}
function stopCapture(message, error=false) {
  const wasRecording=recording;
  request++; pending=false; recording=false; clearInterval(captureTimer);
  if(wasRecording) {
    tracker.finish(Math.min(tracker.lastVoiced+.03,micContext.currentTime-recordStart));
    const result=quantizeNotes(tracker.notes,settings.tempo,settings.grid);
    if(result.length) { remember(originalNotes); notes=result; nextId=Math.max(nextId,...notes.map(n=>n.id+1)); save(); }
    else notes=originalNotes;
    status(message||(result.length?`${result.length} notes captured. Drag notes to correct pitch or timing; use the inspector for precise changes.`:'No clear notes detected. Your previous score is kept. Move closer, lower the noise gate, and play one note at a time.'),error);
  } else if(message) status(message,error);
  stream?.getTracks().forEach(t=>t.stop()); stream=null; micSource?.disconnect(); micSource=null; analyser=null;
  const old=micContext; micContext=null; if(old && old.state!=='closed') old.close().catch(()=>{});
  $('writer-level').style.width='0%'; $('writer-level').parentElement.setAttribute('aria-valuenow','0'); $('writer-pitch').textContent='—'; $('writer-cents').textContent='Microphone off';
  render();
}
$('writer-record').addEventListener('click',()=> { if(recording||pending) { const waiting=pending; stopCapture(waiting?'Microphone request canceled. No audio is being captured.':undefined); } else startCapture(); });

function stopPlayback() {
  playRequest++; playing=false; clearInterval(playbackTimer); cancelAnimationFrame(playbackFrame);
  for(const source of sources) { try{ source.stop(); }catch{} } sources.clear();
  if(playbackBus) { playbackBus.gain.disconnect(); playbackBus=null; }
  $('writer-play-position').textContent='';
  document.querySelectorAll('.piano-note.playing').forEach(el=>el.classList.remove('playing'));
  const playhead=$('writer-roll').querySelector('.writer-roll-playhead'); if(playhead) playhead.hidden=true;
  const tabHead=$('writer-tab-roll').querySelector('.writer-tab-playhead'); if(tabHead) tabHead.hidden=true;
  document.querySelectorAll('.writer-tab-note.playing').forEach(el=>el.classList.remove('playing'));
  controls();
}
async function playScore() {
  if(recording||pending||!notes.length||playing) return;
  const token=++playRequest;
  window.dispatchEvent(new Event('writer-activate'));
  try {
    const Audio=window.AudioContext||window.webkitAudioContext;
    if(!Audio) throw Error('Audio playback is unavailable in this browser.');
    if(!playbackContext) playbackContext=new Audio(); await playbackContext.resume();
    if(token!==playRequest||!active) return;
    playing=true; playbackAnchor=playbackContext.currentTime+.06; playIndex=0;
    playbackBus=audioBus(playbackContext,.65,'guitar','acoustic'); controls();
    const spb=60/settings.tempo,end=Math.max(...notes.map(n=>n.beat+n.duration));
    const schedule=()=> {
      while(playIndex<notes.length && playbackAnchor+notes[playIndex].beat*spb<playbackContext.currentTime+.18) {
        const note=notes[playIndex++];
        if(playbackAnchor+note.beat*spb<playbackContext.currentTime-.05) continue;
        const source=scheduleNote(playbackContext,playbackBus,{...note,technique:'pluck'},Math.max(playbackContext.currentTime,playbackAnchor+note.beat*spb),spb,{instrument:'guitar',tone:'acoustic'});
        sources.add(source); source.onended=()=>sources.delete(source);
      }
    };
    schedule(); playbackTimer=setInterval(schedule,35);
    const frame=()=> {
      if(!playing) return;
      const beat=Math.max(0,(playbackContext.currentTime-playbackAnchor)/spb);
      if(beat>=end+.15/spb) { stopPlayback(); return; }
      const playhead=$('writer-roll').querySelector('.writer-roll-playhead'); playhead.hidden=false; playhead.style.left=`${left+beat*px}px`;
      const tabHead=$('writer-tab-roll').querySelector('.writer-tab-playhead'); tabHead.hidden=false; tabHead.style.left=`${left+beat*px}px`;
      $('writer-play-position').textContent=`Bar ${Math.floor(beat/measureBeats(settings.meter))+1} · ${displayTime(beat*spb)}`;
      $('writer-roll').querySelectorAll('.piano-note').forEach(el=> { const note=notes.find(n=>n.id===Number(el.dataset.id)); el.classList.toggle('playing',beat>=note.beat && beat<note.beat+note.duration); });
      $('writer-tab-roll').querySelectorAll('.writer-tab-note').forEach(el=> { const note=notes.find(n=>n.id===Number(el.dataset.noteId)); el.classList.toggle('playing',beat>=note.beat && beat<note.beat+note.duration); });
      const scroll=document.querySelector('.piano-scroll'),x=left+beat*px;
      if(x>scroll.scrollLeft+scroll.clientWidth-35||x<scroll.scrollLeft) scroll.scrollLeft=Math.max(0,x-80);
      const tabScroll=document.querySelector('.writer-tab-scroll');
      if(x>tabScroll.scrollLeft+tabScroll.clientWidth-35||x<tabScroll.scrollLeft) tabScroll.scrollLeft=Math.max(0,x-80);
      playbackFrame=requestAnimationFrame(frame);
    };
    frame();
  } catch(error) { stopPlayback(); status(error.message,true); }
}
$('writer-play').addEventListener('click',playScore); $('writer-stop').addEventListener('click',stopPlayback);
$('writer-export').addEventListener('click',()=> {
  const url=URL.createObjectURL(new Blob([musicXML(assignGuitarFingerings(notes,settings.position),{...settings,title:'Guitar idea'})],{type:'application/vnd.recordare.musicxml+xml'}));
  const link=document.createElement('a'); link.href=url; link.download='tabber-guitar-score.musicxml'; document.body.append(link); link.click(); link.remove(); setTimeout(()=>URL.revokeObjectURL(url),1000);
  status('Score exported. Open the MusicXML file in MuseScore, Dorico, Sibelius, or another notation editor.');
});
$('writer-tab-download').addEventListener('click',()=> {
  const url=URL.createObjectURL(new Blob([guitarTabText(notes,settings)],{type:'text/plain;charset=utf-8'}));
  const link=document.createElement('a'); link.href=url; link.download='tabber-guitar-idea.tab'; document.body.append(link); link.click(); link.remove(); setTimeout(()=>URL.revokeObjectURL(url),1000);
  status('Guitar tab downloaded with your chosen fingerings, tempo, meter, and note lengths.');
});
$('writer-tab-studio').addEventListener('click',()=> {
  window.dispatchEvent(new CustomEvent('writer-to-tab',{detail:{text:guitarTabText(notes,settings),tempo:settings.tempo}}));
  setMode(false); $('playback-title').scrollIntoView({behavior:'smooth',block:'center'});
});
window.addEventListener('keydown',event=> {
  if(!active) return;
  if(event.key==='Escape') { endDrag(true); if(recording||pending) stopCapture(); stopPlayback(); }
  if(event.code==='Space' && !['INPUT','TEXTAREA','SELECT','BUTTON'].includes(document.activeElement.tagName) && !$('help-dialog').open) {
    event.preventDefault(); playing ? stopPlayback() : playScore();
  }
});
window.addEventListener('blur',()=>endDrag(true));
document.addEventListener('visibilitychange',()=> { if(document.hidden) { if(recording||pending) stopCapture('Listening stopped while Tabber was in the background. Your captured notes are kept.'); stopPlayback(); } });
window.addEventListener('pagehide',()=> { if(recording||pending) stopCapture(); stopPlayback(); });
try {
  const saved=JSON.parse(localStorage.getItem(storageKey)||'null');
  if(saved&&validNotes(saved.notes)) {
    notes=[...saved.notes].sort((a,b)=>a.beat-b.beat); nextId=Math.max(1,...notes.map(n=>n.id+1));
    const s=saved.settings||{};
    if(KEYS.some(k=>k[0]===s.key)) settings.key=s.key;
    if(Number.isFinite(s.tempo)) settings.tempo=Math.max(40,Math.min(220,Math.round(s.tempo)));
    if(['4/4','3/4','6/8'].includes(s.meter)) settings.meter=s.meter;
    if([1,.5,.25].includes(s.grid)) settings.grid=s.grid;
    if(Number.isFinite(s.gate)) settings.gate=Math.max(-60,Math.min(-20,s.gate));
    if(FRET_POSITIONS.some(p=>p[0]===s.position)) settings.position=s.position;
    if(typeof s.favorKey==='boolean') settings.favorKey=s.favorKey;
  }
} catch { /* A damaged draft must not prevent a new session. */ }
syncSettings(); render();
