// Only audio requested by the user is stored. Keep Swedish sentence context in
// the key: an isolated homograph can have a different pronunciation in context.
export class AudioCache{
 constructor({indexedDB=globalThis.indexedDB,maxBytes=200*1024*1024}={}){Object.assign(this,{indexedDB,maxBytes});this.memory=new Map();}
 async open(){
   if(this.db)return this.db;if(!this.indexedDB)throw new Error('IndexedDB unavailable');
   if(!this.opening)this.opening=new Promise((resolve,reject)=>{
     const request=this.indexedDB.open('lasrum.audio.v1',1);
     request.onupgradeneeded=()=>request.result.createObjectStore('audio',{keyPath:'key'}).createIndex('lastUsed','lastUsed');
     request.onsuccess=()=>{this.db=request.result;resolve(this.db);};request.onerror=()=>reject(request.error);
   }).catch(error=>{this.opening=null;throw error;});return this.opening;
 }
 async key(data,account){
   const normalized=value=>String(value||'').normalize('NFC').trim().replace(/\s+/gu,' ');
   const input=JSON.stringify(['swedish-sv-SE-context-v2',account,data.model,data.voice,normalized(data.text),normalized(data.context)]);
   const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(input));
   return Array.from(new Uint8Array(digest),value=>value.toString(16).padStart(2,'0')).join('');
 }
 async read(key){
   const memory=this.memory.get(key);if(memory)return memory;
   try{const db=await this.open();return await new Promise((resolve,reject)=>{const request=db.transaction('audio').objectStore('audio').get(key);request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error);});}catch{return null;}
 }
 async save(item){
   if(item.size>this.maxBytes)return;
   try{
     const db=await this.open();await new Promise((resolve,reject)=>{
       const transaction=db.transaction('audio','readwrite'),store=transaction.objectStore('audio');store.put(item);
       let total=0;const cursor=store.index('lastUsed').openCursor(null,'prev');
       cursor.onsuccess=()=>{if(!cursor.result)return;total+=cursor.result.value.size;if(total>this.maxBytes)cursor.result.delete();cursor.result.continue();};
       transaction.oncomplete=resolve;transaction.onerror=()=>reject(transaction.error);transaction.onabort=()=>reject(transaction.error||new Error('Audio cache save failed'));
     });
   }catch{
     // Private browsing / disk quota must not prevent playback. Retain a bounded
     // session cache if persistent storage is unavailable.
     this.memory.delete(item.key);this.memory.set(item.key,item);let total=0;
     for(const [key,value] of [...this.memory].reverse()){total+=value.size;if(total>this.maxBytes)this.memory.delete(key);}
   }
 }
 async remove(key){
   this.memory.delete(key);
   try{const db=await this.open();await new Promise((resolve,reject)=>{const tx=db.transaction('audio','readwrite');tx.objectStore('audio').delete(key);tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error);tx.onabort=()=>reject(tx.error);});}catch{/* A fresh response can still play if storage is unavailable. */}
 }
 async response(data,{account='local-device',signal,fetchAudio}={}){
   const check=()=>{if(signal?.aborted)throw signal.reason||new DOMException('Cancelled','AbortError');};check();
   const key=await this.key(data,account),cached=await this.read(key);check();
   const record=(bytes,type,source)=>({key,bytes:bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength),contentType:type,source:source||'ai',size:bytes.byteLength,lastUsed:Date.now()});
   if(cached){
     try{
       // Older records contain file-backed Blobs which can become unreadable.
       // Materialize and validate them before returning a response to the player.
       const bytes=cached.bytes?new Uint8Array(cached.bytes):new Uint8Array(await cached.blob.arrayBuffer());check();
       const type=audioType(bytes,cached.contentType||cached.blob?.type||'audio/wav');
       await this.save(record(bytes,type,cached.source));check();
       return new Response(bytes,{headers:{'Content-Type':type,'X-Audio-Source':cached.source||'ai','X-Audio-Cache':'hit','X-Device-Audio-Cache':'hit','X-Elapsed-Ms':'0'}});
     }catch(error){check();await this.remove(key);check();}
   }
   const response=await fetchAudio();check();if(!response.ok)throw new Error('The speech service could not generate audio.');
   const bytes=new Uint8Array(await response.arrayBuffer());check();
   const type=audioType(bytes,response.headers.get('content-type')||'audio/wav');
   // Persist owned bytes, never a Blob reference tied to a browser backing file.
   await this.save(record(bytes,type,response.headers.get('x-audio-source')));check();
   const headers=new Headers(response.headers);headers.set('Content-Type',type);headers.set('X-Device-Audio-Cache','miss');return new Response(bytes,{headers});
 }
 close(){this.db?.close();this.db=null;this.opening=null;}
}
function audioType(bytes,type){
 const decode=value=>new TextDecoder().decode(value),header=bytes.subarray(0,44);
 const wav=bytes.length>44&&decode(header.subarray(0,4))==='RIFF'&&decode(header.subarray(8,12))==='WAVE'&&decode(header.subarray(36,40))==='data'&&new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength).getUint32(40,true)<=bytes.length-44;
 const mp3=type.split(';')[0]==='audio/mpeg'&&bytes.length>3&&(decode(header.subarray(0,3))==='ID3'||header[0]===255&&(header[1]&224)===224);
 if(!wav&&!mp3)throw new Error('The speech service returned invalid audio.');
 return mp3?'audio/mpeg':'audio/wav';
}
