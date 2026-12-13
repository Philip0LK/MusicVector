import test from 'node:test';import assert from 'node:assert/strict';
import {putArc,removeArc,setMeterChange,pendingArcDraft} from '../src/lib/arcEditing.js';
import {buildHandoffManifest} from '../src/handoffManifest.js';
import {normalizeMusicDocument} from '../src/lib/musicStructure.js';
import {decodeCompactRows} from '../src/compactNotation.js';
import {convertRows} from '../src/recognitionModel.js';
import {flatten,rhythmOf,playbackPlan} from '../src/training.js';
const fixture=()=>({meter:{beats:4,beatUnit:4},rows:[0,1,2].map(r=>({page:0,line:r,id:'r'+r,notes:[0,1,2,3].map(i=>({id:`n${r}${i}`,degree:i===1?0:3,octave:0,annotation:{durationTicks:12,measureEnd:i===3}}))})),music:{arcs:[]}});
const plan=d=>playbackPlan(flatten(d),rhythmOf(d),0,null,80);
import {defaultNormal,normalOptions,stepNormal} from '../src/lib/notationFeatures.js';
const simpleMeter={beats:4,beatUnit:4},compoundMeter={beats:6,beatUnit:8};
test('连音默认「占几个同类音」都有合法值，候选只含合法比例',()=>{
 for(const [actual,expected] of [[2,2],[3,2],[4,3],[5,4],[6,4],[7,4],[8,4],[9,8]])assert.equal(defaultNormal(actual,simpleMeter),expected,`${actual}连音默认值`);
 assert.equal(defaultNormal(2,compoundMeter),3);
 assert.deepEqual(normalOptions(2,simpleMeter),[2,3]);assert.deepEqual(normalOptions(3,simpleMeter),[2]);
 assert.deepEqual(normalOptions(4,simpleMeter),[3]);assert.deepEqual(normalOptions(9,simpleMeter),[8]);
 assert.equal(normalOptions(1,simpleMeter).length,0);
});
test('2 连音可在两种合法比例间切换，其余连音的推导值不在候选里时不动',()=>{
 assert.equal(stepNormal(2,simpleMeter,2,'up'),3);assert.equal(stepNormal(2,simpleMeter,3,'down'),2);
 assert.equal(stepNormal(3,simpleMeter,2,'up'),2);assert.equal(stepNormal(3,simpleMeter,2,'down'),2);
 assert.equal(stepNormal(8,simpleMeter,4,'up'),4);assert.equal(stepNormal(8,simpleMeter,null,'up'),4);
});
test('用默认值建出的 2–9 连音比例都合法（不再出现空 normal 的坏连音）',()=>{
 const fixture=()=>({meter:{beats:4,beatUnit:4},rows:[{page:0,line:0,id:'r0',notes:Array.from({length:9},(_,i)=>({id:'n'+i,degree:3,octave:0,annotation:{durationTicks:12}}))}],music:{arcs:[]}});
 for(const actual of [2,3,4,5,6,7,8,9]){
  const d=putArc(fixture(),{id:'t'+actual,fromNoteId:'n0',toNoteId:'n'+(actual-1),number:actual,normal:defaultNormal(actual,simpleMeter)});
  const group=d.music.tuplets[0];
  assert.equal(group.invalid,false,`${actual}连音不应无效`);
  assert.equal(group.ratio,`${actual}:${defaultNormal(actual,simpleMeter)}`);
  assert.deepEqual(d.music.diagnostics.filter(x=>x.severity==='error').map(x=>x.code),[],`${actual}连音不应有 error 诊断`);
 }
});
test('numbered connection includes rests, changes duration and never merges same pitches',()=>{let d=putArc(fixture(),{id:'triplet',fromNoteId:'n00',toNoteId:'n02',number:3});assert.equal(d.music.tuplets[0].normal,2);assert.deepEqual(d.music.tuplets[0].memberIds,['n00','n01','n02']);assert.equal(plan(d).steps[0].durationTicks,8);assert.equal(plan(d).steps[2].trigger,true);assert.equal(plan(removeArc(d,'triplet')).steps[0].durationTicks,12);assert.equal(normalizeMusicDocument(d).music.tuplets.length,1);});
test('meter inheritance, one-measure override, removal and serialization',()=>{let d=setMeterChange(fixture(),'n10',{beats:2,beatUnit:4});assert.deepEqual(d.music.measures.map(m=>m.meter.beats),[4,2,2]);d=setMeterChange(d,'n10',{beats:3,beatUnit:4},true);assert.deepEqual(d.music.measures.map(m=>m.meter.beats),[4,3,4]);assert.deepEqual(normalizeMusicDocument(JSON.parse(JSON.stringify(d))).music.measures,d.music.measures);d=setMeterChange(d,'n10',null);assert.deepEqual(d.music.measures.map(m=>m.meter.beats),[4,4,4]);});
const response=()=>({requestId:'x',rows:[{rowId:'r',symbols:'| 3/ 0/ 3/ | 5 6 |',arcs:[[1,2,3]],tuplets:[],lyrics:[],issues:[],meterMarks:[[1,2,4]]}]});
test('new protocol retains pitched-only indexes, maps meters, keeps first-layer notes playable',()=>{const raw=decodeCompactRows(response(),{requestId:'x',rowIds:['r']}).rows;assert.equal(raw[0].arcs[0].end.eventId,'e4');const rows=convertRows(raw,[{id:'r',crop:[0,1]}],{runId:'test',songId:'s',imageId:'p',page:0});assert.equal(rows[0].notes[0].annotation.durationTicks,12);assert.equal(rows[0].recognitionArcs[0].number,3);assert.equal(rows[0].recognitionMeterChanges[0].noteId,rows[0].notes[3].id);assert.equal(rows[0].melody,undefined);assert.equal(rows[0].melodyConfirmed,undefined);const doc=normalizeMusicDocument({meter:{beats:4,beatUnit:4},rows,music:{arcs:rows[0].recognitionArcs,meterChanges:rows[0].recognitionMeterChanges}});assert.equal(doc.rows[0].notes[2].degree,3);const played=plan(doc);assert.equal(played.missingIndexes.length,0);assert.equal(played.diagnostics.some(item=>item.severity==='error'),false);});

// 从识别响应贯通到编辑、训练和手机曲目包，不预填 normal 或端点 ID。
function recognized(lines,number=3,meter=simpleMeter){
 const input=lines.map((symbols,i)=>({rowId:'r'+i,symbols,groupNumbers:[[1,number]]}));
 const raw=decodeCompactRows({requestId:'q',rows:input},{requestId:'q',rowIds:input.map(r=>r.rowId)}).rows;
 const rows=convertRows(raw,input.map(r=>({id:r.rowId,crop:[0,1]})),{runId:'run',songId:'s',imageId:'p',page:0});
 return normalizeMusicDocument({meter,rows,music:{
  arcs:rows.flatMap(r=>r.recognitionArcs),pendingArcs:rows.flatMap(r=>r.recognitionPendingArcs)
 }});
}

test('不同谱行的同号待确认项：修正或删除一项都不能清除另一项',()=>{
 const doc=recognized(['3/(1) 4/ 5/','0/(1) 4/ 6/']);
 const [first,second]=doc.music.pendingArcs;
 assert.notEqual(first.id,second.id);
 const repaired=putArc(doc,{...second,toNoteId:doc.rows[1].notes[2].id});
 for(const partial of [repaired,removeArc(doc,second.id)]){
  assert.deepEqual(partial.music.pendingArcs,[first]);
  assert.throws(()=>plan(partial),/连音组范围待确认/);
  assert.throws(()=>buildHandoffManifest({document:partial}),/连音组范围待确认/);
 }
 const complete=putArc(repaired,{...first,toNoteId:doc.rows[0].notes[2].id});
 assert.deepEqual(plan(complete).steps.map(s=>s.durationTicks),[8,8,8,8,8,8]);
});

test('识别的休止端点连音组沿用编辑器默认比例，训练与导出时值一致',()=>{
 for(const [number,normal,ticks] of [[2,2,'12'],[3,2,'8'],[4,3,'9'],[5,4,'48/5'],[6,4,'8'],[7,4,'48/7'],[8,4,'6'],[9,8,'32/3']]){
  const symbols=['0/(1)',...Array(number-2).fill('1/'),'0/(1)'].join(' ');
  const doc=recognized([symbols],number);
  assert.equal(doc.music.tuplets[0].normal,normal);
  const played=plan(doc);
  assert.equal(played.hasBlockingDiagnostics,false);
  assert.deepEqual(played.steps.map(s=>s.durationTicksExact),Array(number).fill(ticks));
  assert.deepEqual(buildHandoffManifest({document:doc}).notes.map(n=>n.durationTicks),Array(number).fill(ticks));
 }
 const compound=recognized(['0/(1) 3/(1)'],2,compoundMeter);
 assert.equal(compound.music.tuplets[0].normal,3);
 const custom=putArc(compound,{...compound.music.arcs[0],normal:2});
 assert.equal(custom.music.tuplets[0].normal,2);
});

test('曲末休止符只有一个标记：可以选中前面的音符重设，并保留已知终点',()=>{
 const doc=recognized(['1/ 2/ 0/(1)']);
 const [pending]=doc.music.pendingArcs;
 const [first,,last]=doc.rows[0].notes;
 assert.equal(pendingArcDraft(doc,pending,{row:0,note:2}),null);
 const draft=pendingArcDraft(doc,pending,{row:0,note:0});
 assert.deepEqual([draft.fromNoteId,draft.toNoteId],[first.id,last.id]);
 const repaired=putArc(doc,draft);
 assert.equal(repaired.music.pendingArcs.length,0);
 assert.deepEqual(plan(repaired).steps.map(s=>s.durationTicks),[8,8,8]);
 const leading=recognized(['0/(1) 2/ 3/']);
 const forward=pendingArcDraft(leading,leading.music.pendingArcs[0],{row:0,note:2});
 assert.equal(forward.fromNoteId,leading.rows[0].notes[0].id);
 assert.equal(forward.toNoteId,leading.rows[0].notes[1].id);
});
