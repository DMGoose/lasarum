import test from 'node:test';
import assert from 'node:assert/strict';
import {IDBFactory} from 'fake-indexeddb';
import {AudioCache} from '../public/audio-cache.js';
const data={model:'heygen/heygen-voice-1-turbo',voice:'nadine',text:'stilla',context:'Det är en stilla morgon.'};
function audio(){const bytes=new Uint8Array(48),view=new DataView(bytes.buffer);for(const [at,text] of [[0,'RIFF'],[8,'WAVE'],[36,'data']])for(let i=0;i<text.length;i++)bytes[at+i]=text.charCodeAt(i);view.setUint32(4,40,true);view.setUint32(40,4,true);return new Response(bytes,{headers:{'Content-Type':'audio/wav'}});}

test('requested audio persists across reopening without another service request or prefetch',async t=>{
 const db=new IDBFactory();let calls=0;const first=new AudioCache({indexedDB:db}),fetchAudio=async()=>{calls++;return audio();};
 assert.equal(calls,0);const response=await first.response(data,{account:'owner',fetchAudio}),bytes=await response.arrayBuffer();assert.equal(calls,1);first.close();
 const reopened=new AudioCache({indexedDB:db});t.after(()=>reopened.close());
 const cached=await reopened.response(data,{account:'owner',fetchAudio:()=>{throw new Error('Network unavailable');}});
 assert.equal(cached.headers.get('x-device-audio-cache'),'hit');assert.deepEqual(await cached.arrayBuffer(),bytes);assert.equal(calls,1);
});

test('audio cache isolates accounts, Swedish context, model and voice',async t=>{
 const cache=new AudioCache({indexedDB:new IDBFactory()});t.after(()=>cache.close());let calls=0;const fetchAudio=async()=>{calls++;return audio();};
 for(const [input,account] of [[data,'owner'],[data,'other'],[{...data,voice:'gareth'},'owner'],[{...data,context:'Hon vill stilla sin hunger.'},'owner'],[{...data,model:'other-model'},'owner']])await cache.response(input,{account,fetchAudio});
 assert.equal(calls,5);await cache.response(data,{account:'owner',fetchAudio});assert.equal(calls,5);
});

test('failed, invalid and cancelled audio never populate the cache',async t=>{
 const cache=new AudioCache({indexedDB:new IDBFactory()});t.after(()=>cache.close());
 await assert.rejects(cache.response(data,{fetchAudio:async()=>new Response('error',{status:500})}));
 await assert.rejects(cache.response(data,{fetchAudio:async()=>new Response('not audio')}),/invalid audio/);
 const controller=new AbortController();await assert.rejects(cache.response(data,{signal:controller.signal,fetchAudio:async()=>{controller.abort();return audio();}}));
 assert.equal(await cache.read(await cache.key(data,'local-device')),undefined);
});

test('disk failure keeps playback working with a bounded session cache',async()=>{
 const cache=new AudioCache({indexedDB:null});let calls=0;const fetchAudio=async()=>{calls++;return audio();};
 await cache.response(data,{fetchAudio});await cache.response(data,{fetchAudio});assert.equal(calls,1);
});

test('device cache bounds retained bytes and never generates unrequested audio',async t=>{
 const cache=new AudioCache({indexedDB:new IDBFactory(),maxBytes:48});t.after(()=>cache.close());let calls=0;const fetchAudio=async()=>{calls++;return audio();};
 await cache.response(data,{fetchAudio});await cache.response({...data,text:'morgon'},{fetchAudio});
 assert.equal(calls,2);const db=await cache.open();const count=await new Promise(resolve=>{const request=db.transaction('audio').objectStore('audio').count();request.onsuccess=()=>resolve(request.result);});assert.equal(count,1);
});

test('a readable legacy Blob migrates to owned bytes without another AI request',async t=>{
 const cache=new AudioCache({indexedDB:new IDBFactory()});t.after(()=>cache.close());
 const key=await cache.key(data,'owner'),blob=await audio().blob();await cache.save({key,blob,size:blob.size,lastUsed:1});
 const response=await cache.response(data,{account:'owner',fetchAudio:()=>{throw new Error('Legacy audio must be reused');}});
 assert.equal(response.headers.get('x-device-audio-cache'),'hit');assert.deepEqual(await response.arrayBuffer(),await blob.arrayBuffer());
 const item=await cache.read(key);assert.equal('blob' in item,false);assert.ok(item.bytes instanceof ArrayBuffer);assert.equal(item.contentType,'audio/wav');
});

test('Blob loading failed evicts only that recording and retries it once using fresh bytes',async()=>{
 class BrokenBlob extends Blob{arrayBuffer(){return Promise.reject(new TypeError('Blob loading failed'));}}
 const cache=new AudioCache({indexedDB:null}),key=await cache.key(data,'owner');cache.memory.set(key,{key,blob:new BrokenBlob(['lost']),size:4,lastUsed:1});
 let calls=0;const fetchAudio=async()=>{calls++;return audio();};
 const recovered=await cache.response(data,{account:'owner',fetchAudio});assert.equal(recovered.headers.get('x-device-audio-cache'),'miss');assert.equal((await recovered.blob()).size,48);assert.equal(calls,1);
 const cached=await cache.response(data,{account:'owner',fetchAudio});assert.equal(cached.headers.get('x-device-audio-cache'),'hit');assert.equal(calls,1);assert.equal('blob' in await cache.read(key),false);
});

test('corrupt persisted audio is replaced while a different valid cached recording survives',async t=>{
 const cache=new AudioCache({indexedDB:new IDBFactory()});t.after(()=>cache.close());const other={...data,text:'morgon'};
 await cache.response(other,{fetchAudio:async()=>audio()});const key=await cache.key(data,'local-device');await cache.save({key,bytes:new Uint8Array([1,2,3]).buffer,contentType:'audio/wav',size:3,lastUsed:1});
 let calls=0;const result=await cache.response(data,{fetchAudio:async()=>{calls++;return audio();}});assert.equal(result.headers.get('x-device-audio-cache'),'miss');assert.equal(calls,1);
 await cache.response(other,{fetchAudio:()=>{throw new Error('Other cached audio must not be deleted');}});
});

test('failed recovery does not retain bad audio or repeatedly invoke the service',async t=>{
 const cache=new AudioCache({indexedDB:new IDBFactory()});t.after(()=>cache.close());const key=await cache.key(data,'local-device');await cache.save({key,blob:new Blob(['invalid']),size:7,lastUsed:1});
 let calls=0;await assert.rejects(cache.response(data,{fetchAudio:async()=>{calls++;throw new Error('Offline');}}),/Offline/);assert.equal(calls,1);assert.equal(await cache.read(key),undefined);
});

test('cancellation while reading legacy audio neither fetches nor destroys its cache',async()=>{
 const cache=new AudioCache({indexedDB:null}),controller=new AbortController(),key=await cache.key(data,'local-device');
 cache.memory.set(key,{key,blob:{arrayBuffer:async()=>{controller.abort();return audio().arrayBuffer();},type:'audio/wav'},size:48,lastUsed:1});
 let calls=0;await assert.rejects(cache.response(data,{signal:controller.signal,fetchAudio:()=>{calls++;return audio();}}));assert.equal(calls,0);assert.ok(cache.memory.has(key));
});

test('a cached truncated WAV is detected before playback, not reused indefinitely',async t=>{
 const cache=new AudioCache({indexedDB:new IDBFactory()});t.after(()=>cache.close());const bytes=await audio().arrayBuffer();new DataView(bytes).setUint32(40,10000,true);const key=await cache.key(data,'local-device');await cache.save({key,bytes,contentType:'audio/wav',size:48,lastUsed:1});
 let calls=0;const response=await cache.response(data,{fetchAudio:async()=>{calls++;return audio();}});assert.equal(calls,1);assert.equal((await response.arrayBuffer()).byteLength,48);
});
