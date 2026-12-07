import test from 'node:test';
import assert from 'node:assert/strict';
import {localDay,reviewKey,practicePlan,reviewed,reviewedToday,difficultyOf,dailyLimit} from '../public/practice.js';
import {snapshotRecords,recordsSnapshot,emptySnapshot} from '../public/sync-core.js';
const words=Array.from({length:20},(_,i)=>({id:`word-${i}`,text:`ord${i}`}));
test('daily deck prioritizes hard, medium and easy and excludes words already reviewed today',()=>{
 const day='2026-11-26',settings={practiceDailyLimit:5},entries=words.slice(0,4);
 for(const [i,difficulty] of [[0,'easy'],[1,'medium'],[2,'hard'],[3,'hard']])settings[reviewKey(entries[i].id)]={difficulty,lastReviewedAt:`2026-11-2${i}T12:00:00Z`};
 assert.deepEqual(practicePlan(entries,settings,day).ids,['word-2','word-3','word-1','word-0']);
 settings[reviewKey('word-2')].completedDay=day;const plan=practicePlan(entries,settings,day);assert.equal(plan.completed,1);assert.deepEqual(plan.ids,['word-3','word-1','word-0']);
 assert.equal(practicePlan([],settings,day).ids.length,0);assert.equal(practicePlan(words,{practiceDailyLimit:1000},day).limit,1000);
});

test('continuing beyond 100 prioritizes remaining words without erasing today history',()=>{
 const day='2026-12-07',entries=Array.from({length:110},(_,i)=>({id:`item-${i}`,text:`ord${i}`})),settings={practiceDailyLimit:100};
 for(const entry of entries.slice(0,100))settings[reviewKey(entry.id)]=reviewed({},'medium',new Date(2026,11,7,10));
 assert.equal(practicePlan(entries,settings,day).ids.length,0);settings.practiceRound={day,completed:0};
 const plan=practicePlan(entries,settings,day);assert.equal(plan.completed,100);assert.equal(plan.extended,true);assert.equal(plan.ids.length,10);assert.ok(plan.ids.every(id=>!entries.slice(0,100).some(e=>e.id===id)));assert.equal(reviewedToday(entries,settings,day).length,100);
});

test('after all words are reviewed, continued practice rotates again without double counting',()=>{
 const day='2026-12-07',entries=words.slice(0,3),settings={practiceDailyLimit:1,practiceRound:{day,completed:0}};
 for(const [i,entry]of entries.entries())settings[reviewKey(entry.id)]=reviewed({},i===0?'hard':'easy',new Date(2026,11,7,10,i));
 const first=practicePlan(entries,settings,day);assert.equal(first.ids[0],entries[0].id);settings[reviewKey(first.ids[0])]=reviewed(settings[reviewKey(first.ids[0])],'hard',new Date(2026,11,7,11));
 assert.equal(practicePlan(entries,settings,day).ids[0],entries[1].id);assert.equal(practicePlan(entries,settings,day).completed,3);assert.equal(reviewedToday(entries,settings,day).length,3);assert.equal(practicePlan(entries,settings,'2026-12-08').extended,false);
});

test('today history includes legacy records, stays unique, and excludes yesterday and deleted entries',()=>{
 const entries=words.slice(0,4),settings={};settings[reviewKey(entries[0].id)]={completedDay:'2026-12-07',lastReviewedAt:'2026-12-07T10:00:00Z'};settings[reviewKey(entries[1].id)]={completedDay:'2026-12-07',lastReviewedAt:'2026-12-07T11:00:00Z'};settings[reviewKey(entries[2].id)]={completedDay:'2026-12-06',lastReviewedAt:'2026-12-06T11:00:00Z'};
 assert.deepEqual(reviewedToday(entries,settings,'2026-12-07').map(e=>e.id),[entries[1].id,entries[0].id]);assert.equal(reviewedToday(entries.slice(1),settings,'2026-12-07').length,1);assert.equal(dailyLimit({practiceDailyLimit:500}),500);assert.equal(dailyLimit({practiceDailyLimit:Infinity}),10);
 const snapshot=emptySnapshot();snapshot.entries=entries;snapshot.evaluation={...settings,practiceExtendedDay:'2026-12-07'};const restored=recordsSnapshot(snapshotRecords(snapshot));assert.equal(restored.evaluation.practiceExtendedDay,'2026-12-07');assert.equal(reviewedToday(restored.entries,restored.evaluation,'2026-12-07').length,2);
});

test('continue action persists a bounded round, and failed saves roll back',async()=>{
 const {mountPractice}=await import('../public/practice.js');const settings={practiceDailyLimit:1},entry=words[0],handlers={};settings[reviewKey(entry.id)]=reviewed({},'easy');let ok=false;
 const root={hidden:false,innerHTML:'',addEventListener:(name,fn)=>handlers[name]=fn,querySelectorAll:()=>[],querySelector:()=>({focus(){}})};
 const ui=mountPractice({root,getEntries:()=>[entry],getSettings:()=>settings,save:async()=>ok,speak:()=>{},speakerIcon:'speaker'});ui.render();assert.match(root.innerHTML,/Continue practicing/);
 const click=()=>handlers.click({target:{closest:selector=>selector==='[data-continue-practice]'?{}:null}});await click();assert.equal(settings.practiceRound,undefined);ok=true;await click();assert.deepEqual(settings.practiceRound,{day:localDay(),completed:0});assert.match(root.innerHTML,/practice-front-heading/);
});

test('extra rounds stop after five or ten ratings, survive remount, and preserve today history',async()=>{
 const {mountPractice}=await import('../public/practice.js'),entries=words.slice(0,3),settings={practiceDailyLimit:5,practiceExtendedDay:localDay()};
 for(const entry of entries)settings[reviewKey(entry.id)]=reviewed({},'medium');
 let handlers={},ok=true;
 const root={hidden:false,innerHTML:'',addEventListener:(name,fn)=>handlers[name]=fn,querySelectorAll:()=>[],querySelector:()=>({focus(){}})};
 const mount=()=>mountPractice({root,getEntries:()=>entries,getSettings:()=>settings,save:async()=>ok,speak:()=>{},speakerIcon:'speaker'});
 const click=selector=>handlers.click({target:{closest:s=>s===selector?(selector==='[data-review]'?{dataset:{review:'easy'}}:{}):null}});
 let ui=mount();ui.render();assert.match(root.innerHTML,/Continue practicing/);assert.doesNotMatch(root.innerHTML,/practice-front-heading/);
 await click('[data-continue-practice]');assert.match(root.innerHTML,/0 \/ 5/);
 for(let i=1;i<=5;i++){
   await click('[data-review]');assert.equal(settings.practiceRound.completed,i);
   if(i===2){ui=mount();ui.render();assert.match(root.innerHTML,/2 \/ 5/);}
   assert.equal(root.innerHTML.includes('practice-front-heading'),i<5);
 }
 assert.match(root.innerHTML,/Round complete/);assert.equal(reviewedToday(entries,settings).length,3);
 await click('[data-continue-practice]');await handlers.change({target:{matches:s=>s==='[aria-label="Daily words"]',value:'10'}});
 assert.match(root.innerHTML,/0 \/ 10/);
 for(let i=0;i<9;i++)await click('[data-review]');
 assert.match(root.innerHTML,/9 \/ 10/);const before=JSON.stringify(settings);ok=false;await click('[data-review]');assert.equal(JSON.stringify(settings),before);assert.match(root.innerHTML,/practice-front-heading/);
 ok=true;await click('[data-review]');assert.match(root.innerHTML,/10 \/ 10/);assert.match(root.innerHTML,/Round complete/);assert.doesNotMatch(root.innerHTML,/practice-front-heading/);
 const snapshot=emptySnapshot();snapshot.entries=entries;snapshot.evaluation=settings;const restored=recordsSnapshot(snapshotRecords(snapshot));assert.equal(practicePlan(restored.entries,restored.evaluation).progress,10);assert.equal(practicePlan(restored.entries,restored.evaluation).ids.length,0);
 assert.equal(practicePlan(entries,settings,'2099-01-01').extended,false);
 await click('[data-continue-practice]');assert.match(root.innerHTML,/0 \/ 10/);
});

test('opening a reviewed word shows its details without rating or automatically pronouncing it',async()=>{
 const {mountPractice}=await import('../public/practice.js'),entries=words.slice(0,2).map((w,i)=>({...w,translation:`meaning ${i}`,context:`Source sentence ${i}`,note:`Note ${i}`})),settings={practiceDailyLimit:1};settings[reviewKey(entries[0].id)]=reviewed({},'hard');const initial=JSON.stringify(settings),handlers={},nodes=new Map();let saves=0;const spoken=[];
 const root={hidden:false,innerHTML:'',addEventListener:(name,fn)=>handlers[name]=fn,querySelectorAll:()=>[],querySelector:selector=>{if(!nodes.has(selector))nodes.set(selector,{clientHeight:300,scrollHeight:20,getBoundingClientRect(){return {};},style:{},focus(){}});return nodes.get(selector);}};
 const ui=mountPractice({root,getEntries:()=>entries,getSettings:()=>settings,save:async()=>{saves++;return true;},speak:e=>spoken.push(e.id),speakerIcon:'speaker'});ui.render();
 await handlers.click({target:{closest:s=>s==='[data-open-today]'?{}:null}});assert.match(root.innerHTML,/Search reviewed words/);
 await handlers.click({target:{closest:s=>s==='[data-inspect-word]'?{dataset:{inspectWord:entries[0].id}}:null}});assert.match(root.innerHTML,/>ord0<\/h3>/);assert.equal(root.innerHTML.includes('data-review='),false);assert.match(nodes.get('[data-practice-copy]').textContent,/Source sentence 0/);assert.equal(saves,0);assert.equal(JSON.stringify(settings),initial);assert.equal(spoken.length,0);
 await handlers.click({target:{closest:s=>s==='[data-practice-pronounce]'?{}:null}});assert.deepEqual(spoken,[entries[0].id]);
});
test('three ratings complete today and become eligible tomorrow, preserving difficulty',()=>{
 const date=new Date(2026,10,26,23,59),day=localDay(date);
 for(const difficulty of ['hard','medium','easy']){const review=reviewed({interval:30,dueDay:'2027-01-01'},difficulty,date);assert.equal(review.difficulty,difficulty);assert.equal(review.completedDay,day);assert.equal(review.interval,undefined);assert.equal(review.dueDay,undefined);const settings={[reviewKey(words[0].id)]:review};assert.equal(practicePlan([words[0]],settings,day).ids.length,0);assert.deepEqual(practicePlan([words[0]],settings,'2026-11-27').ids,['word-0']);}
 assert.throws(()=>reviewed({},'invalid'),/Choose/);assert.equal(difficultyOf(undefined),'medium');assert.equal(difficultyOf({interval:0,lastReviewedAt:date.toISOString()}),'hard');
});
test('daily sampling is stable, capped, and rotates older words within each group',()=>{
 const settings={practiceDailyLimit:5},day='2026-11-26',first=practicePlan(words,settings,day);assert.equal(first.ids.length,5);assert.equal(new Set(first.ids).size,5);assert.deepEqual(practicePlan(words,settings,day),first);
 for(const id of first.ids)settings[reviewKey(id)]=reviewed({},'medium',new Date(2026,10,26,12));
 assert.equal(practicePlan(words,settings,day).ids.length,0);assert.equal(practicePlan(words,settings,day).completed,5);assert.ok(practicePlan(words,settings,'2026-11-27').ids.every(id=>!first.ids.includes(id)));
});
test('groups and daily progress round-trip through separate existing sync records',()=>{
 const snapshot=emptySnapshot();snapshot.entries=words;snapshot.evaluation.practiceDailyLimit=5;snapshot.evaluation[reviewKey(words[0].id)]=reviewed({},'hard',new Date(2026,10,26));snapshot.evaluation[reviewKey(words[1].id)]=reviewed({},'easy',new Date(2026,10,26));
 const rows=snapshotRecords(snapshot);assert.ok(rows.has('user_settings/practice:word-0'));assert.ok(rows.has('user_settings/practice:word-1'));const restored=recordsSnapshot(rows);assert.deepEqual(restored.evaluation,snapshot.evaluation);assert.deepEqual(practicePlan(restored.entries,restored.evaluation,'2026-11-27'),practicePlan(words,snapshot.evaluation,'2026-11-27'));
});

test('practice auto-pronounces each new card once and replay never flips the card',async()=>{
 const {mountPractice}=await import('../public/practice.js');const handlers={},spoken=[],settings={},entries=words.slice(0,2);let ready=false;
 const root={hidden:false,innerHTML:'',addEventListener:(name,fn)=>handlers[name]=fn,querySelectorAll:()=>[],querySelector:()=>({focus(){}})};
 const ui=mountPractice({root,getEntries:()=>entries,getSettings:()=>settings,save:async()=>true,speak:entry=>spoken.push(entry.id),speakerIcon:'speaker',canSpeak:()=>ready});
 ui.render();assert.equal(spoken.length,0);ready=true;ui.render();assert.equal(spoken.length,1);assert.match(root.innerHTML,/practice-front-heading/);ui.render();assert.equal(spoken.length,1);
 await handlers.click({target:{closest:selector=>selector==='[data-flip]'?{}:null}});assert.equal(spoken.length,1);
 await handlers.click({target:{closest:selector=>selector==='[data-practice-pronounce]'?{}:null}});assert.equal(spoken.length,2);assert.equal(spoken[0],spoken[1]);
 await handlers.click({target:{closest:selector=>selector==='[data-review]'?{dataset:{review:'medium'}}:null}});assert.equal(spoken.length,3);assert.notEqual(spoken[1],spoken[2]);
});

test('screen-sized practice pages retain long explanations and Unicode without lost text',async()=>{
 const {practiceTextPages,practiceSections}=await import('../public/practice.js');const text='Åsa läser.\n\n'+('svenska '.repeat(40))+'ö'.repeat(80)+' 😀';const pages=practiceTextPages(text,value=>Array.from(value).length<=45);assert.ok(pages.length>2);assert.equal(pages.join(''),text);assert.ok(pages.every(page=>Array.from(page).length<=45));
 const sections=practiceSections({translation:'quiet',context:'En stilla morgon.',note:'my note',aiExplanation:{question:'Why?',explanation:'A saved answer.'}});assert.ok(sections.find(section=>section.id==='examples').text.includes('En stilla morgon.'));assert.ok(sections.find(section=>section.id==='ai').text.includes('A saved answer.'));assert.equal(sections.find(section=>section.id==='notes').text,'my note');
});

test('category browser keeps unclassified words separate without changing daily scheduling',async()=>{
 const {practiceGroups,practiceCategory}=await import('../public/practice.js');const settings={};settings[reviewKey(words[0].id)]={difficulty:'hard'};settings[reviewKey(words[1].id)]={difficulty:'medium'};settings[reviewKey(words[2].id)]={difficulty:'easy'};
 const groups=practiceGroups(words.slice(0,5),settings);assert.deepEqual(Object.values(groups).map(items=>items.length),[1,1,1,2]);assert.equal(practiceCategory(undefined),'unclassified');assert.equal(difficultyOf(undefined),'medium');assert.equal(practiceCategory({lastReviewedAt:'2026-01-01',interval:0}),'hard');
 settings[reviewKey(words[3].id)]=reviewed({},'easy',new Date(2026,10,26));assert.equal(practiceGroups(words.slice(0,5),settings).unclassified.length,1);assert.equal(practiceGroups(words.slice(0,5),settings).easy.length,2);assert.equal(practiceGroups(words.slice(0,3),settings).easy.length,1);
});
