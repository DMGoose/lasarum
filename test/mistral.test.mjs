import test from 'node:test';
import assert from 'node:assert/strict';
import {createApp} from '../server.mjs';
import {TEXT_MODEL,lookupPayload,lookupResult} from '../supabase/functions/_shared/ai.mjs';

test('local and cloud lookup send the same strict Mistral request, including learner questions',async t=>{
 const sent=[];
 const server=createApp({apiKey:'test-only-key',request:async(url,options)=>{
   assert.ok(url.endsWith('/chat/completions'));sent.push(JSON.parse(options.body));
   return Response.json({choices:[{message:{content:JSON.stringify({translation:'asked her for',lemma:'be',grammar:'past tense verb with object and preposition',explanation:'Bad is the past tense of be in be någon om något.',example:'Hon bad mig om hjälp.'})}}]});
 }});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>new Promise(resolve=>server.close(resolve)));
 const base=`http://127.0.0.1:${server.address().port}`,config=await(await fetch(base+'/api/config')).json();assert.equal(config.textModel,TEXT_MODEL);
 for(const question of [undefined,'Why does bad mean asked here? Give two examples.']){
   const data={text:'bad henne om',context:'Gruppens medlemmar bad henne om fler recept.',language:'en',...(question?{question}:{})};
   const response=await fetch(base+'/api/lookup',{method:'POST',headers:{'Content-Type':'application/json','X-App-Token':config.token},body:JSON.stringify(data)});assert.equal(response.status,200);assert.equal((await response.json()).model,TEXT_MODEL);
   assert.deepEqual(sent.at(-1),lookupPayload(data));
 }
 assert.equal(sent.length,2);const payload=sent[0];assert.equal(payload.model,'mistralai/mistral-small-24b-instruct-2501');assert.equal(payload.response_format.type,'json_schema');assert.equal(payload.response_format.json_schema.strict,true);assert.equal(payload.response_format.json_schema.schema.additionalProperties,false);assert.equal(payload.provider.require_parameters,true);assert.equal('reasoning' in payload,false);
});

const sample={text:'kall skinka',context:'Jag äter kall skinka.',language:'zh'};
const english={translation:'cold ham',lemma:'skinka',grammar:'noun phrase',explanation:'Cold ham as food.',example:'Jag äter kall skinka.'};
const chinese={...english,translation:'冷火腿',grammar:'名词短语',explanation:'表示作为食物的冷火腿。'};
const completion=answer=>({choices:[{message:{content:JSON.stringify(answer)}}]});
test('a language-invalid answer is retried once with the original context and question intact',async()=>{
 const sent=[];const data={...sample,question:'给一个例句。'};
 const result=await lookupResult(data,{complete:async payload=>{sent.push(structuredClone(payload));return completion(sent.length===1?english:chinese);}});
 assert.equal(result.attempts,2);assert.equal(result.answer.translation,'冷火腿');assert.equal(sent[1].model,TEXT_MODEL);assert.deepEqual(sent[1].messages.slice(0,-1),sent[0].messages);assert.match(sent[1].messages.at(-1).content,/Simplified Chinese/);
});
test('validation failure stops after the second attempt; upstream failures are never retried automatically',async()=>{
 let calls=0;await assert.rejects(()=>lookupResult(sample,{complete:async()=>{calls++;return completion(english);}}),/Chinese explanation/);assert.equal(calls,2);
 calls=0;await assert.rejects(()=>lookupResult(sample,{complete:async()=>{calls++;throw Object.assign(new Error('Rate limited'),{status:502});}}),/Rate limited/);assert.equal(calls,1);
});
test('well-formed output is returned once without pretending to verify semantic accuracy',async()=>{
 let calls=0;const result=await lookupResult({...sample,language:'en'},{complete:async()=>{calls++;return completion(english);}});assert.equal(calls,1);assert.equal(result.attempts,1);
});
