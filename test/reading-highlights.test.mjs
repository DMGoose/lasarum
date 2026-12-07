import test from 'node:test';
import assert from 'node:assert/strict';
import {ReadingHighlights,paginateSentences} from '../public/reading.js';
import {articleSentences} from '../public/library.js';
import {rangeSelection,addVisible,removeLookup} from '../public/core.js';
const sentences=articleSentences('Det är en stilla morgon. Jag tycker om svenska. '.repeat(60),'book-a');
const pages=paginateSentences(sentences);
const entry=(sentence,start=0,end=start)=>({...rangeSelection([sentence],sentence.id,start,end),translation:'meaning',documentId:'book-a'});
test('next then previous restores word and phrase marks on their original page',()=>{
 const cache=new ReadingHighlights(),word=entry(pages[0][0]),phrase=entry(pages[0][1],1,2),other=entry(pages[1][0]),entries=[word,phrase,other];
 cache.remember('book-a',[word,phrase]);let visible=cache.restore('book-a',entries,sentences);
 assert.deepEqual(visible.filter(item=>pages[1].some(s=>s.id===item.sentenceId)),[]);
 visible=addVisible(visible,other);cache.remember('book-a',visible);visible=cache.restore('book-a',entries,sentences);
 assert.deepEqual(visible.filter(item=>pages[0].some(s=>s.id===item.sentenceId)).map(e=>e.id),[word.id,phrase.id]);assert.equal(visible.length,3);
});
test('first opening rebuilds marks from saved vocabulary; articles and identical text stay isolated',()=>{
 const cache=new ReadingHighlights(),word=entry(sentences[0]);
 assert.equal(cache.restore('book-a',[word],sentences).length,1);
 assert.deepEqual(cache.restore('book-b',[word],articleSentences(sentences[0].text,'book-b')),[]);
 cache.remember('book-a',[word]);cache.remember('book-b',[]);assert.equal(cache.restore('book-a',[word],sentences).length,1);
});
test('clear current page does not erase another page and empty cleared state survives navigation/sync',()=>{
 const cache=new ReadingHighlights(),first=entry(pages[0][0]),second=entry(pages[1][0]),entries=[first,second];
 const pageIds=new Set(pages[0].map(s=>s.id));cache.remember('book-a',entries.filter(e=>!pageIds.has(e.sentenceId)));
 assert.deepEqual(cache.restore('book-a',entries,sentences).map(e=>e.id),[second.id]);
 cache.remember('book-a',[]);assert.deepEqual(cache.restore('book-a',entries,sentences),[]);
});
test('undo/delete and remotely deleted entries cannot resurrect; synced translation updates are used',()=>{
 const cache=new ReadingHighlights(),word=entry(sentences[0]);cache.remember('book-a',[word]);
 assert.deepEqual(cache.restore('book-a',[],sentences),[]);
 const updated={...word,translation:'updated'};assert.equal(cache.restore('book-a',[updated],sentences)[0].translation,'updated');
 const removed=removeLookup([word],[word],word.id);cache.remember('book-a',removed.visible);assert.deepEqual(cache.restore('book-a',removed.entries,sentences),[]);
});
test('changed text, stale offsets, wrong selected text and wrong article IDs are discarded',()=>{
 const cache=new ReadingHighlights(),word=entry(sentences[0]);
 for(const change of [{context:'Changed text.'},{start:999},{text:'other'},{documentId:'book-b'},{id:'invalid'}])assert.deepEqual(cache.restore('book-a',[{...word,...change}],sentences),[]);
 assert.deepEqual(cache.restore('book-a',[word],[{...sentences[0],text:'Completely different.'}]),[]);
});
test('remembered state is copied and account reset clears it',()=>{
 const cache=new ReadingHighlights(),word=entry(sentences[0]),visible=[word];cache.remember('book-a',visible);visible.length=0;
 assert.equal(cache.restore('book-a',[word],sentences).length,1);cache.remember('book-a',[]);cache.clear();assert.equal(cache.restore('book-a',[word],sentences).length,1);
});
