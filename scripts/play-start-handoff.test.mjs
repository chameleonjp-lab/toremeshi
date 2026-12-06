import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
const source=await readFile(new URL('../index.html',import.meta.url),'utf8');
const baseline=process.env.ORIGINAL_PAGE?await readFile(process.env.ORIGINAL_PAGE,'utf8'):null;
const t=Date.parse('2026-12-06T14:59:59Z');
const uuid=n=>'83f1e99b-1546-4a6f-8870-'+String(n).padStart(12,'0');
function methods(html){
 const lo=html.indexOf('async function countdown(n)'),hi=html.indexOf('function renderTop()',lo);
 assert.ok(lo>=0&&hi>lo);
 const method=html.slice(lo,hi)
  .replace(/if \(globalThis\.location[^\n]+import[^\n]+/,'legacyCount();')
  .replace('function sleep(ms){return new Promise(r=>setTimeout(r,ms))}','');
 const calls=[], trace=[], waits=[], cls={classList:{add(){},remove(){}}};
 let originalCalls=0;
 const ctx=vm.createContext({
   state:'Intro', activePlay:{id:uuid(1),eligible:true}, countedStarts:new WeakSet(), idx:0,
   deck:[{questionId:'q-a',questionText:'Question fixture'},{questionId:'q-b'}], panel:cls,
   countStart:{record:id=>{calls.push(id);trace.push('count');}}, setPlaying(){},
   say(){},tr:s=>s,td:s=>s,$:()=>cls,sound:{play(){}},performance:{now:()=>t},
   prefersReducedMotion:false,COUNTDOWN_REDUCED_STEP_MS:900,COUNTDOWN_STEP_MS:1000,
   sleep:ms=>new Promise(ok=>waits.push({ms,ok})),renderGame:()=>trace.push('render'),
   document:{dispatchEvent:()=>trace.push('question')},CustomEvent,legacyCount:()=>originalCalls++,
 });
 new vm.Script(method).runInContext(ctx);
 async function advance(expected) {
  const waiter=waits.shift();
  assert.equal(waiter?.ms,expected);
  waiter.ok();await Promise.resolve();await Promise.resolve();
 }
 return {ctx,calls,trace,advance,originalCalls:()=>originalCalls};
}
test('first answerable question counts once; later questions, cancelled countdown and stale approach do not',async()=>{
 if(baseline){
   const old=methods(baseline);
   await Promise.all([old.ctx.countdown(1),old.advance(1000)]);
   assert.equal(old.ctx.state,'Approaching');
   assert.equal(old.originalCalls(),1,'old version counts before first question');
   for(const label of ['async function submit','async function exitNext','async function loadRanking']){
     const l=baseline.split('\n').find(line=>line.startsWith(label));
     assert.ok(l&&source.includes(l),'existing scoring/progression handler stays unchanged: '+label);
   }
 }
 const a=methods(source);
 const first=a.ctx.countdown(1);
 assert.equal(a.ctx.state,'Countdown');
 assert.deepEqual(a.calls,[]);
 await a.advance(1000);await first;
 assert.equal(a.ctx.state,'Approaching');
 assert.deepEqual(a.calls,[]);
 await a.advance(950);
 assert.equal(a.ctx.state,'Consulting');
 assert.deepEqual(a.trace,['render','render','count','question']);
 assert.deepEqual(a.calls,[uuid(1)]);
 a.ctx.consult();
 a.ctx.idx=1;a.ctx.consult();
 assert.deepEqual(a.calls,[uuid(1)]);
 a.ctx.idx=0;a.ctx.activePlay={id:uuid(2),eligible:false};
 const cancelled=a.ctx.countdown(1);
 a.ctx.state='Home';await a.advance(1000);await cancelled;
 assert.deepEqual(a.calls,[uuid(1)]);
 const rerun=a.ctx.countdown(1);await a.advance(1000);await rerun;
 a.ctx.activePlay={id:uuid(3),eligible:false};
 await a.advance(950);
 assert.deepEqual(a.calls,[uuid(1)],'an old approach must not count for a replacement run');
 const next=a.ctx.countdown(1);await a.advance(1000);await next;await a.advance(950);
 assert.deepEqual(a.calls,[uuid(1),uuid(3)]);
});
const script=source.match(/const countStart = \(\(\) => \{\n([\s\S]*?)return createPlayStartHandoff\(window\);/)?.[1];
assert.ok(script);
function factory(){
 const ctx=vm.createContext({CustomEvent,JSON});
 new vm.Script(script+'\nglobalThis.factory=createPlayStartHandoff;').runInContext(ctx);
 return ctx.factory;
}
function relatedWindows(){
 const data=new Map();
 const storage={
  get length(){return data.size},key:i=>[...data.keys()][i]??null,
  getItem:k=>data.get(k)??null,setItem:(k,v)=>data.set(k,v),removeItem:k=>data.delete(k),
 };
 return {data,window:()=>Object.assign(new EventTarget(),{navigator:{onLine:true},localStorage:storage,
  crypto:{randomUUID:()=>uuid(400)},setTimeout:()=>1,clearTimeout(){}})};
}
test('failed import and one-argument legacy module retain the first-question ID and timestamp',async()=>{
 const {data,window}=relatedWindows();
 let now=t, requests=0, legacyCalls=0;
 const x=factory()(window(),{enabled:true,now:()=>now,load:async attempt=>{
   requests++;
   if(attempt===0)throw new Error('offline');
   return {recordPlayStart(_slug){legacyCalls++;}};
 }});
 x.record(uuid(300));await x.flush();
 assert.equal(requests,1);
 now+=31_000;await x.flush();
 assert.equal(requests,2);
 assert.equal(legacyCalls,0);
 assert.deepEqual([...data.values()].map(JSON.parse),[{startedAt:t,legacyAttempted:false}]);
 const calls=[];
 const recovered=factory()(window(),{enabled:true,now:()=>now,load:async()=>({
   PLAY_START_DURABLE_HANDOFF:1,recordPlayStart(slug,opts){calls.push({slug,...opts});return true;}
 })});
 await recovered.flush();
 assert.deepEqual(calls,[{slug:'toremeshi',mode:'default',id:uuid(300),startedAt:t}]);
 assert.equal(data.size,0);
});
test('a legacy module that accepts the UUID stays on its V1 route across reopen',async()=>{
 const {data,window}=relatedWindows();
 let now=t, calls=[];
 const x=factory()(window(),{enabled:true,now:()=>now,load:async()=>({
   recordPlayStart(slug,opts){calls.push({slug,...opts});}
 })});
 x.record(uuid(101));await x.flush();
 now+=31_000;await x.flush();
 assert.equal(calls.length,1);
 assert.deepEqual([...data.values()].map(JSON.parse),[{startedAt:t,legacyAttempted:true}]);
 const recovered=factory()(window(),{enabled:true,now:()=>now,load:async()=>({
   PLAY_START_DURABLE_HANDOFF:1,recordPlayStart(slug,opts){calls.push({slug,...opts});return true;}
 })});
 await recovered.flush();
 assert.deepEqual(calls,[{slug:'toremeshi',mode:'default',id:uuid(101),startedAt:t},
   {slug:'toremeshi',mode:'default',id:uuid(101),startedAt:t,legacyOwned:true}]);
 assert.equal(data.size,0);
});


test('no real Pages location: handoff initializes inertly and does not touch storage or network',()=>{
 const absent = {
   get localStorage(){throw new Error('must not read storage without the official location');},
   addEventListener(){assert.fail('must not subscribe without the official location');},
 };
 const init = factory();
 for(const win of [undefined,absent,Object.defineProperties({location:{}},Object.getOwnPropertyDescriptors(absent)),
   {location:{origin:'https://chameleonjp-lab.github.io'}},
   {location:{origin:'https://chameleonjp-lab.github.io',pathname:'/another-game/'}},
   {location:{origin:'https://example.org',pathname:'/toremeshi/'}}]) {
   const handoff=init(win);
   assert.doesNotThrow(()=>handoff.record(uuid(17)));
   assert.doesNotThrow(()=>handoff.flush());
 }
});
