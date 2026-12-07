import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {createI18n} from '../i18n.mjs';
import {catalogs,sourceMap} from '../locales.mjs';
import {createSound} from '../sound.mjs';
import {createReceipts,normalizeName} from '../play-receipts.mjs';
import {createPlayStartHandoff} from '../play-start-handoff.mjs';
const html=fs.readFileSync(new URL('../index.html',import.meta.url),'utf8');
function setup(){
 class Node {constructor(tag){this.tagName=tag;this.children=[];this.events={};this.classList={add(){},remove(){},toggle(){}};this.style={};}append(...c){this.children.push(...c)}get firstChild(){return this.children[0]}removeChild(c){this.children.splice(this.children.indexOf(c),1)}setAttribute(k,v){this[k]=v}addEventListener(k,v){this.events[k]=v}focus(){}scrollTo(){}replaceWith(){}
 querySelector(selector){
   const isClass=selector.startsWith('.');
   for(const child of this.children){
     if (isClass ? String(child.className||'').split(/\s+/).includes(selector.slice(1)) : child.tagName===selector) return child;
     const nested=child.querySelector?.(selector);
     if(nested)return nested;
   }
   return null;
 }
 }
 const ids=new Map(['panel','topbar','srStatus','countdown'].map(k=>[k,new Node('div')]));const mem=new Map();
 const context=vm.createContext({createI18n,catalogs,sourceMap,navigator:{languages:['ja'],language:'ja'},createSound,createReceipts,normalizeName,createPlayStartHandoff,document:{documentElement:{},getElementById:k=>ids.get(k),createElement:k=>new Node(k),querySelector:()=>null,body:new Node('body'),dispatchEvent(){},addEventListener(){}},window:{matchMedia:()=>({matches:false})},localStorage:{getItem:k=>mem.get(k)??null,setItem:(k,v)=>mem.set(k,v),key:i=>[...mem.keys()][i],get length(){return mem.size}},crypto:{randomUUID:()=> '11111111-1111-4111-8111-111111111111'},console,setTimeout,clearTimeout,performance:{now:()=>100},CustomEvent:class{},URL,URLSearchParams});
 const script=[...html.matchAll(/<script type="module">([\s\S]*?)<\/script>/g)].at(-1)[1].replace(/loadData\(\);\s*$/,'').replace(/^import .*?;$/mg,'');vm.runInContext(script,context);
 return {context,ids,mem,run:s=>vm.runInContext(s,context)};
}
test('home permits blank name and freezes guest participation at start',()=>{const s=setup();s.run('startGame=()=>{state="Started"};renderHome()');const p=s.ids.get('panel');const input=p.children.find(n=>n.tagName==='input');input.value='   ';p.children.find(n=>n.tagName==='button'&&n.textContent==='スタート').onclick();assert.equal(s.run('state'),'Started');assert.equal(s.run('player'),'');});
test('IME Enter 229 cannot start play',()=>{const s=setup();s.run('startGame=()=>{state="Started"};renderHome()');const input=s.ids.get('panel').children.find(n=>n.tagName==='input');input.value='Player';input.events.keydown({key:'Enter',keyCode:229,isComposing:false,preventDefault(){}});assert.equal(s.run('state'),'Home');});
test('guest result obtains ranking without writing score',async()=>{const s=setup();s.run('idx=15;player="";state="Result";stats={score:100};globalThis.calls=[];getSupabaseClient=async()=>({rpc:async(n,p)=>{calls.push(n);return {data:[],error:null}}})');await s.run('submitRankingOnce()');assert.deepEqual([...s.run('calls')],['get_best_score_ranking']);});

test('named result uses one immutable receipt UUID and only idempotent RPC after retry',async()=>{const s=setup();s.run("idx=15;player='Old';state='Result';stats={score:100,correct:1,totalAnswerMs:2};activePlay=receipts.start(player);receipts.finish(activePlay,stats);globalThis.calls=[];getSupabaseClient=async()=>({rpc:async(n,p)=>{calls.push([n,p]);return n==='submit_score_once_shared_v1'?{data:[{accepted:true,result_normalized_name:'Old',result_display_name:'Old',result_first_score:100,result_best_score:100,result_play_count:1,is_first_play:true,is_new_best:true,was_duplicate:false}],error:null}:{data:[],error:null}}});player='New'");await s.run('submitRankingOnce()');await s.run('submitRankingOnce()');const calls=s.run('calls');const writes=calls.filter(([n])=>n!=='get_best_score_ranking');assert.equal(writes.length,1);assert.equal(writes[0][0],'submit_score_once_shared_v1');assert.equal(writes[0][1].p_display_name,'Old');assert.equal(writes[0][1].p_submission_id,'11111111-1111-4111-8111-111111111111');});
test('older failing ranking request cannot replace newer successful data',async()=>{const s=setup();s.run("globalThis.waits=[];getSupabaseClient=async()=>({rpc:()=>new Promise((resolve,reject)=>waits.push({resolve,reject}))});state='Result'");const old=s.run('requestRanking()'),fresh=s.run('requestRanking()');await new Promise(r=>setImmediate(r));s.run("waits[1].resolve({data:[{score:42,display_name:'New'}],error:null})");await fresh;s.run("waits[0].reject(Error('old'))");await old;assert.equal(s.run('rankingRows[0].score'),42);assert.notEqual(s.run('rankingMessage'),'ランキングを取得できませんでした。');});
test('ranking preserves server tied ranks 1,1,3',()=>{const s=setup();s.run("rankingRows=[{rank:1,score:100,display_name:'A'},{rank:1,score:100,display_name:'B'},{rank:3,score:90,display_name:'C'}]");const box=s.run('rankingBox()');const list=box.children.find(n=>n.tagName==='ul');assert.deepEqual(list.children.map(n=>n.textContent.split(' ')[0]),['1位','1位','3位']);});
test('ranking read states are independent of upload state',async()=>{const s=setup();s.run("globalThis.done=null;getSupabaseClient=async()=>({rpc:()=>new Promise(r=>done=r)});rankingMessage='upload failed'");const pending=s.run('requestRanking()');assert.equal(s.run('rankingReadState'),'loading');await new Promise(r=>setImmediate(r));s.run("done({data:[],error:null})");await pending;assert.equal(s.run('rankingReadState'),'empty');assert.equal(s.run('rankingMessage'),'upload failed');});
test('untrusted multirow acceptance cannot mark receipt sent',async()=>{const s=setup();s.run("activePlay=receipts.start('Name');receipts.finish(activePlay,{score:100,correct:1,totalAnswerMs:2});getSupabaseClient=async()=>({rpc:async n=>({data:n==='submit_score_once_shared_v1'?[{accepted:true},{accepted:true}]:[],error:null})})");await s.run('submitRankingOnce()');assert.equal(s.run('activePlay.status'),'failed');});
test('home name edits and clearing persist without publishing any previous play',()=>{const s=setup();s.run('renderHome()');const input=s.ids.get('panel').children.find(n=>n.tagName==='input');assert.equal(typeof input.oninput,'function');input.value='Changed';input.oninput();assert.equal(s.mem.get('chameleonjp_toremeshi_player_name'),'Changed');input.value='';input.oninput();assert.equal(s.mem.get('chameleonjp_toremeshi_player_name'),'');});
test('rejection, malformed acceptance and wrong optional receipt ID stay failed',async()=>{for(const response of [null,[],[{accepted:false}],{accepted:true},[{accepted:true,result_normalized_name:'Name',result_display_name:'Name',result_first_score:1,result_best_score:1,result_play_count:1,is_first_play:true,is_new_best:true,was_duplicate:false,submission_id:'wrong'}]]){const s=setup();s.context.response=response;s.run("activePlay=receipts.start('Name');receipts.finish(activePlay,{score:1,correct:1,totalAnswerMs:1});getSupabaseClient=async()=>({rpc:async n=>({data:n==='submit_score_once_shared_v1'?response:[],error:null})})");await s.run('submitRankingOnce()');assert.equal(s.run('activePlay.status'),'failed');}});
test('real 100-question data produces 15-question runs with unchanged perfect scoring in every catalog',async()=>{for(const language of Object.keys(catalogs)){const s=setup();s.context.fetch=async path=>({ok:true,url:path,text:async()=>fs.readFileSync(new URL('../'+path,import.meta.url),'utf8'),json:async()=>JSON.parse(fs.readFileSync(new URL('../'+path,import.meta.url),'utf8'))});s.run(`translator.set(${JSON.stringify(language)});refreshLocaleText();loadThree=()=>{};getSupabaseClient=async()=>({rpc:async()=>({data:[],error:null})})`);await s.run('loadData()');assert.equal(s.run('questions.length'),100);s.run("player='';startGame()");assert.equal(s.run('deck.length'),15);for(let i=0;i<15;i++){s.run(`idx=${i};state='Consulting';answerStartAt=100;answer(deck[idx].choices.find(c=>c.role==='correct'))`);}assert.equal(s.run('stats.score'),22000);s.run('idx=15;renderResult()');assert.equal(s.run('activePlay.status'),'anonymous');assert.equal(s.run('activePlay.result.correct'),15);}});

test('home language changes preserve stored name and never change an active run',()=>{const s=setup();s.run('renderHome()');const panel=s.ids.get('panel');const input=panel.children.find(n=>n.tagName==='input');input.value='Keep';input.oninput();const label=panel.children.find(n=>n.children?.some(c=>c.tagName==='select'));const select=label.children.find(n=>n.tagName==='select');select.value='en';select.onchange();assert.equal(s.run('translator.language'),'en');assert.equal(s.ids.get('panel').children.find(n=>n.tagName==='input').value,'Keep');s.run("state='Consulting';stats={score:123};idx=4");select.value='ja';select.onchange();assert.equal(s.run('translator.language'),'en');assert.equal(s.run('idx'),4);assert.equal(s.run('stats.score'),123);});
test('malformed ranking objects and null rows remain errors without losing last valid rows',async()=>{for(const malformed of [{unexpected:true},[null],[{}]]){const s=setup();s.context.malformed=malformed;s.run("rankingRows=[{rank:1,score:100,display_name:'Prior'}];getSupabaseClient=async()=>({rpc:async()=>({data:malformed,error:null})})");await s.run('requestRanking()');assert.equal(s.run('rankingReadState'),'error');assert.equal(s.run('rankingRows[0].display_name'),'Prior');assert.doesNotThrow(()=>s.run('rankingBox()'));}});
test('English nutrient explanations do not join values with Japanese punctuation',()=>{const s=setup();s.run("translator.set('en');refreshLocaleText();itemById={x:{protein_g:'10',fat_g:'3'}};rules={problem_types:{}};");assert.ok(!s.run("makeCorrectReason({problemType:'F01',correctId:'x'})").includes('、'));});
test('translated help labels are never used as deduplication identity',()=>{const s=setup();s.run("TERM_HELP[0].label='Same';TERM_HELP[1].label='Same'");assert.equal(s.run("termHelpFor({choices:[{name:'鮭定食ライト'},{name:'WPI'}]}).length"),3);});
test('existing Japanese plain-language reason wording remains intact',()=>{const s=setup();assert.equal(s.run("userReason('一部は合うが、主条件が足りない。')"),'一部は合うが、大切な条件が足りない。');});
test('repeated start and intro activations cannot create concurrent runs',()=>{const s=setup();s.run("globalThis.starts=0;startGame=()=>{starts++;state='Intro'};renderHome()");const button=s.ids.get('panel').children.find(n=>n.tagName==='button'&&n.textContent==='スタート');button.onclick();button.onclick();assert.equal(s.run('starts'),1);s.run("globalThis.countdowns=0;countdown=()=>{countdowns++;state='Countdown'};renderIntro()");const intro=s.ids.get('panel').children.find(n=>n.className==='primary intro-start');intro.onclick();intro.onclick();assert.equal(s.run('countdowns'),1);});
test('repeated next activation cannot skip a question',async()=>{const s=setup();s.run("state='AnswerFeedback';idx=0;renderGame=()=>{};approach=()=>{};sleep=async()=>{}");await Promise.all([s.run('exitNext()'),s.run('exitNext()')]);assert.equal(s.run('idx'),1);});
test('a storage failure does not erase the in-session name when home is redrawn',()=>{const s=setup();s.run("localStorage.setItem=()=>{throw Error('quota')};localStorage.getItem=()=>{throw Error('denied')};renderHome()");const input=s.ids.get('panel').children.find(n=>n.tagName==='input');input.value='Keep';input.oninput();s.run('renderHome()');assert.equal(s.ids.get('panel').children.find(n=>n.tagName==='input').value,'Keep');});
test('guest participation message never promises a ranking submission',()=>{const s=setup();s.run("loadThree=()=>{};makeDeck=()=>[];renderIntro=()=>{};player='';startGame()");assert.equal(s.run('rankingMessage'),catalogs.ja.ui.ui_167);});


const sharedAck=()=>({accepted:true,result_normalized_name:'Alice',result_display_name:'Alice',result_first_score:0,result_best_score:100,result_play_count:1,is_first_play:true,is_new_best:true,was_duplicate:false});
const malformedSharedAcks={
 'wrong normalized name':r=>({...r,result_normalized_name:'Bob'}),
 'wrong display name':r=>({...r,result_display_name:'Bob'}),
 'first above int4':r=>({...r,result_first_score:2147483648}),
 'first below int4':r=>({...r,result_first_score:-2147483649}),
 'best above int4':r=>({...r,result_best_score:2147483648}),
 'count above int4':r=>({...r,result_play_count:2147483648}),
 'best worse than first':r=>({...r,result_first_score:101}),
 'best worse than submitted':r=>({...r,result_best_score:99})
};
for(const [label,mutate] of Object.entries(malformedSharedAcks)) test(`shared receipt ${label} retains retryable result and UUID`,async()=>{
 const s=setup();s.context.response=mutate(sharedAck());
 s.run("activePlay=receipts.start('Alice');receipts.finish(activePlay,{score:100,correct:1,totalAnswerMs:1});globalThis.calls=[];getSupabaseClient=async()=>({rpc:async(n,p)=>{if(n==='submit_score_once_shared_v1'){calls.push(p);return {data:[response],error:null}}return {data:[],error:null}}})");
 await s.run('submitRankingOnce()');assert.equal(s.run('activePlay.status'),'failed');assert.equal(s.run('activePlay.result.score'),100);
 const first=JSON.stringify(s.run('calls[0]'));s.context.response={...sharedAck(),was_duplicate:true};
 await s.run('submitRankingOnce()');assert.equal(s.run('activePlay.status'),'sent');assert.equal(JSON.stringify(s.run('calls[1]')),first);
});
for(const first of [0,-1,-2147483648])test(`shared receipt retains legal historical first score ${first}`,async()=>{
 const s=setup();s.context.response={...sharedAck(),result_first_score:first};
 s.run("activePlay=receipts.start('Alice');receipts.finish(activePlay,{score:100,correct:1,totalAnswerMs:1});getSupabaseClient=async()=>({rpc:async n=>({data:n==='submit_score_once_shared_v1'?[response]:[],error:null})})");
 await s.run('submitRankingOnce()');assert.equal(s.run('activePlay.status'),'sent');
});
