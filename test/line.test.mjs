import {test} from 'node:test';
import assert from 'node:assert/strict';
import {lineFrequency,makeLinePlan,makeRectanglePlan,normalizeAnchors} from '../src/line.mjs';
import {makeMask} from '../src/mask.mjs';
import {measureComparison,measurementChecks} from '../src/measure.mjs';
import {createEditor} from '../src/revision.mjs';
import {createRecord} from '../src/record.mjs';

const anchors=[{time:.416,frequency:890},{time:.768,frequency:1068},{time:1.12,frequency:1244},{time:1.52,frequency:1445}];
const keep={start:.55,end:1.05,low:1234.375,high:1265.625};
const binHz=8000/512;
const fakeGrid={rate:8000,length:16000,size:512,hop:128,window:{length:512},
  frames:Array.from({length:126},(_,index)=>({center:index*128,start:index*128-256}))};

test('line interpolates between anchors and holds the ends',()=>{
  assert.equal(lineFrequency(.416,anchors),890);
  assert.equal(lineFrequency(.768,anchors),1068);
  assert.equal(lineFrequency(.592,anchors),979);
  assert.equal(lineFrequency(.3,anchors),null);
  assert.equal(lineFrequency(1.6,anchors),null);
});
test('line anchors sort by time and refuse duplicates or bad values',()=>{
  const sorted=normalizeAnchors([{time:1.52,frequency:1445},{time:.416,frequency:890}],8000,2);
  assert.deepEqual(sorted.map(a=>a.time),[.416,1.52]);
  assert.throws(()=>normalizeAnchors([{time:.5,frequency:1},{time:.5,frequency:2}],8000,2),/share a time/);
  assert.throws(()=>normalizeAnchors([{time:.5,frequency:9000},{time:.8,frequency:9000}],8000,2),/outside/);
  assert.throws(()=>normalizeAnchors([{time:.5,frequency:1},{time:.5,frequency:2},{time:.25,frequency:3}],8000,2),/share a time/);
  assert.throws(()=>normalizeAnchors([{time:.5,frequency:1}],8000,2),/start anchor and an end anchor/);
});
test('line mask follows the interpolated center and half-width per window',()=>{
  const plan=makeLinePlan(fakeGrid,{anchors,halfWidth:55,gain:.09});
  const row=plan.rows.find(row=>row.time===.768);
  assert.equal(row.lineHz,1068);
  assert.ok(row.bandFirst*8000/512>=1068-55-8000/512);
  assert.ok(row.bandLast*8000/512<=1068+55+8000/512);
  assert.ok(row.bandFirst*8000/512<1068&&row.bandLast*8000/512>1068);
  assert.equal(plan.frameBins.get(row.center).length,row.suppressed.length);
});
test('line mask yields colliding bins to the protected band and records them',()=>{
  const plan=makeLinePlan(fakeGrid,{anchors,halfWidth:55,gain:.09,keep});
  assert.deepEqual([plan.keep.first,plan.keep.last],[79,81]);
  assert.ok(plan.collisions.length>0);
  for(const row of plan.collisions){
    assert.ok(row.yielded.every(bin=>bin>=plan.keep.first&&bin<=plan.keep.last));
    assert.ok(row.suppressed.every(bin=>bin<plan.keep.first||bin>plan.keep.last));
    assert.deepEqual([...plan.frameBins.get(row.center)],row.suppressed);
  }
  const last=plan.rows.at(-1);
  assert.ok(last.suppressed.length>0);
});
test('line mask leaves the frames before the first anchor and after the last alone',()=>{
  const plan=makeLinePlan(fakeGrid,{anchors,halfWidth:55,gain:.09});
  assert.equal(plan.frameBins.get(0),undefined);
  assert.equal(plan.frameBins.get(125*128),undefined);
  assert.equal(plan.rows.length,69);
});
test('line mask rejects invalid half-width, gain and keep regions',()=>{
  assert.throws(()=>makeLinePlan(fakeGrid,{anchors,halfWidth:0,gain:.1}),/half-width/);
  assert.throws(()=>makeLinePlan(fakeGrid,{anchors,halfWidth:55,gain:1.4}),/remaining level/);
  assert.throws(()=>makeLinePlan(fakeGrid,{anchors,halfWidth:55,gain:.1,keep:{...keep,end:.5}}),/protected region/);
  assert.throws(()=>makeLinePlan(fakeGrid,{anchors,halfWidth:55,gain:.1,keep:{...keep,low:9000}}),/protected region/);
});
test('line plan without a keep region suppresses the whole band',()=>{
  const plan=makeLinePlan(fakeGrid,{anchors,halfWidth:55,gain:.09});
  assert.equal(plan.yieldedBinCount,0);
  assert.equal(plan.suppressedBinCount,plan.rows.reduce((total,row)=>total+row.suppressed.length,0));
});
test('rectangle plan lists every suppressed bin and no yielded ones',()=>{
  const mask=makeMask(fakeGrid,{start:.416,end:1.52,low:835,high:1500,gain:.09});
  const plan=makeRectanglePlan(fakeGrid,mask);
  assert.equal(plan.rows.length,69);
  assert.equal(plan.rows[0].suppressed.length,43);
  assert.equal(plan.yieldedBinCount,0);
  assert.deepEqual(plan.rows[0].suppressed.slice(0,2),[54,55]);
});
test('comparison measures the same windows against both versions',()=>{
  const grid={...fakeGrid,window:new Float64Array(512).fill(1)};
  const tone=(freq,scale=1)=>grid.frames.map(frame=>{
    const pcm=new Float64Array(grid.length);
    for(let index=frame.start;index<frame.start+512;index++){
      if(index>=0&&index<grid.length) pcm[index]=scale*Math.cos(2*Math.PI*freq*index/grid.rate);
    }
    return pcm;
  });
  const original=new Float64Array(grid.length);
  for(let index=0;index<grid.length;index++) original[index]=Math.cos(2*Math.PI*1000*index/8000);
  const rendered=Float64Array.from(original,sample=>sample*.5);
  const checks=measurementChecks();
  const comparison=measureComparison(grid,original,{line:rendered},checks,anchors);
  assert.equal(comparison.length,3);
  assert.equal(comparison[0].windows,18);
  assert.equal(comparison[2].windows,11);
  assert.ok(Math.abs(comparison[0].versions.line.ratio-.5)<1e-3);
  assert.ok(comparison[0].versions.line.direction==='atMost');
});
test('comparison reports missing versions and empty windows honestly',()=>{
  const grid={...fakeGrid,window:new Float64Array(512).fill(1)};
  const original=new Float64Array(grid.length);
  const checks=measurementChecks();
  const comparison=measureComparison(grid,original,{},checks,anchors);
  for(const check of comparison){
    assert.equal(check.versions.rect,undefined);
    assert.equal(check.original.mean,0);
  }
  const outside=measureComparison(grid,original,{},[{...checks[0],start:3,end:4}],anchors)[0];
  assert.equal(outside.windows,0);
});
test('record names the settings, collisions and both measurements',()=>{
  const plan=makeLinePlan(fakeGrid,{anchors,halfWidth:55,gain:.09,keep});
  const record=createRecord({
    source:{name:'Teaching whistle',rate:8000,length:16000,size:512,hop:128},
    rectangle:makeRectanglePlan(fakeGrid,makeMask(fakeGrid,{start:.416,end:1.52,low:835,high:1500,gain:.09})),
    line:plan,
    measurements:[{key:'whistle-head',label:'Whistle .64–.92',kind:'line',start:.64,end:.92,windows:18,
      method:'line',original:{mean:32},
      versions:{line:{mean:2.9,ratio:.09,threshold:.22,direction:'atMost',pass:true,
        frames:[{time:.64,frequency:1002,original:30,line:2.7}]}}}],
    settings:{rectangle:{start:.416,end:1.52,low:835,high:1500,gain:.09},line:{anchors,halfWidth:55,gain:.09},keep},
  });
  assert.equal(record.plans.line.keep.firstBin,79);
  assert.equal(record.plans.line.yieldedBinCount,plan.yieldedBinCount);
  assert.ok(record.plans.line.collisionWindows.every(window=>window.yieldedHz.length>0));
  assert.ok(record.plans.line.windows.every(window=>window.suppressedBins.every(bin=>Number.isInteger(bin)&&bin>=0)));
  assert.ok(record.plans.line.windows.every(window=>window.suppressedHz.every(hz=>Math.abs(hz-binHz*Math.round(hz/binHz))<1e-5)));
  assert.equal(record.measurements[0].versions.line.ratio,.09);
});
test('revision renders both versions independently and invalidates only the edited one',()=>{
  const editor=createEditor();
  const source=editor.setSource(1);
  assert.equal(editor.publish(1,source,{v:'rect'},'rect'),true);
  const line=editor.begin('line');
  assert.deepEqual(editor.get('rect'),{v:'rect'});
  assert.equal(editor.publish(1,line,{v:'line'},'line'),true);
  editor.begin('line');
  assert.equal(editor.get('line'),null);
  assert.deepEqual(editor.get('rect'),{v:'rect'});
  const next=editor.setSource(2);
  assert.equal(editor.publish(1,next,{v:'stale'},'rect'),false);
  assert.equal(editor.get('rect'),null);
});
