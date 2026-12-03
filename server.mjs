import http from 'node:http';
import {readFile, mkdir, writeFile} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
import {createHash, randomBytes} from 'node:crypto';
import {fetchPublicArticle} from './import-url.mjs';
import {speechChunks} from './public/library.js';
import {speechPayload,SPEECH_RATE,lookupQuestion,lookupPayload,lookupResult,TEXT_MODEL} from './supabase/functions/_shared/ai.mjs';

const root = path.dirname(fileURLToPath(import.meta.url));
if (existsSync(path.join(root, '.env'))) process.loadEnvFile(path.join(root, '.env'));
const BASE = 'https://openrouter.ai/api/v1';
const error = (status, message) => Object.assign(new Error(message), {status});
function string(value, name, max) {
  if (typeof value !== 'string' || !value.trim() || value.length > max) throw error(400, `Invalid ${name}.`);
  return value.trim();
}
async function body(req) {
 let size = 0, chunks = [];
 for await (const chunk of req) { size += chunk.length; if (size > 500000) throw error(413,'Request too large.'); chunks.push(chunk); }
 try { return JSON.parse(Buffer.concat(chunks).toString()); } catch { throw error(400,'Invalid JSON.'); }
}
export function validateExplanation(value, language = 'English') {
 if (!value || typeof value !== 'object') throw error(502,'The model returned an invalid explanation. Please retry.');
 const result = {};
 for (const key of ['translation','lemma','grammar','explanation','example']) {
   if (typeof value[key] !== 'string' || !value[key].trim() || value[key].length > 5000) throw error(502,'The model returned an incomplete explanation. Please retry.');
   result[key] = value[key];
 }
 if (language === 'Chinese' && ['translation','grammar','explanation'].some(key=>!/[\u3400-\u9fff]/u.test(result[key]))) {
   throw error(502,'The selected text model did not follow the Chinese explanation setting. Retry or use English. This result was not saved.');
 }
 return result;
}

export function pcmToWav(pcm, sampleRate = 24000) {
 if (!pcm.length || pcm.length % 2) throw error(502,'Invalid 16-bit PCM audio.');
 const header = Buffer.alloc(44);
 header.write('RIFF',0); header.writeUInt32LE(36+pcm.length,4); header.write('WAVE',8);
 header.write('fmt ',12); header.writeUInt32LE(16,16); header.writeUInt16LE(1,20);
 header.writeUInt16LE(1,22); header.writeUInt32LE(sampleRate,24); header.writeUInt32LE(sampleRate*2,28);
 header.writeUInt16LE(2,32); header.writeUInt16LE(16,34); header.write('data',36); header.writeUInt32LE(pcm.length,40);
 return Buffer.concat([header,pcm]);
}

export function createApp({apiKey = process.env.OPENROUTER_API_KEY || '', textModel = process.env.OPENROUTER_TEXT_MODEL || TEXT_MODEL, request = fetch, importPage = fetchPublicArticle, cacheDir = path.join(root,'.cache')} = {}) {
 const token = randomBytes(24).toString('hex'), pending = new Map(), lookupCache = new Map();
 async function upstream(endpoint, payload, authenticated = true) {
   if (authenticated && !apiKey) throw error(503,'OpenRouter key is not configured. Add OPENROUTER_API_KEY to .env and restart the server.');
   let result;
   try { result = await request(`${BASE}${endpoint}`, {method: payload ? 'POST':'GET', headers: {...(authenticated ? {Authorization:`Bearer ${apiKey}`} : {}), ...(payload ? {'Content-Type':'application/json'} : {})}, ...(payload ? {body:JSON.stringify(payload)}:{}), signal:AbortSignal.timeout(90000)}); }
   catch { throw error(502,'OpenRouter could not be reached or the request timed out. Please retry.'); }
   if (!result.ok) {
     await result.body?.cancel();
     const messages = {401:'OpenRouter rejected the API key.',402:'OpenRouter credits are insufficient.',429:'OpenRouter rate limit reached. Wait before retrying.',400:'The provider rejected the model, voice, or request settings. Check the live catalog.'};
     throw error(502,messages[result.status] || `OpenRouter returned HTTP ${result.status}. Please retry or choose another model.`);
   }
   return result;
 }
 function once(key, task) {
   if (pending.has(key)) return pending.get(key);
   const promise = task().finally(()=>pending.delete(key)); pending.set(key,promise); return promise;
 }
 return http.createServer(async (req,res)=>{
   const json = (status,data) => {res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});res.end(JSON.stringify(data));};
   try {
     const host = req.headers.host || '';
     if (!/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(host)) throw error(403,'Local access only.');
     if (req.headers.origin && ![`http://${host}`].includes(req.headers.origin)) throw error(403,'Cross-origin requests are not allowed.');
     const url = new URL(req.url,`http://${host}`);
     res.setHeader('X-Content-Type-Options','nosniff');
     res.setHeader('Referrer-Policy','no-referrer');
     res.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; media-src 'self' blob:; connect-src 'self'; frame-ancestors 'none'");
     if (url.pathname === '/api/config' && req.method === 'GET') return json(200,{configured:!!apiKey,textModel,token});
     if (url.pathname === '/api/models' && req.method === 'GET') {
       const response = await upstream('/audio/speech/models',null,false);
       return json(200,await response.json());
     }
     if (req.method === 'POST' && url.pathname.startsWith('/api/')) {
       if (req.headers['x-app-token'] !== token) throw error(403,'Reload the app before making this request.');
       const data = await body(req);
       if (url.pathname === '/api/import-url') return json(200,await importPage(string(data.url,'webpage URL',4000)));
       if (url.pathname === '/api/lookup') {
         const selected = string(data.text,'selected text',250), context = string(data.context,'context',3000);
         if (!context.includes(selected)) throw error(400,'Selected text must occur in its source sentence.');
         const language = data.language === 'zh' ? 'Chinese':'English', question=lookupQuestion(data.question);
         const key = JSON.stringify([textModel,selected,context,language,question]);
         if (data.refresh !== true && lookupCache.has(key)) return json(200,{...lookupCache.get(key),cached:true});
         const result = await once(key,async()=>{
           const start = performance.now();
           const lookup = await lookupResult(data,{model:textModel,complete:async payload=>(await upstream('/chat/completions',payload)).json()});
           const result = {...lookup.answer,source:'live',model:textModel,elapsedMs:Math.round(performance.now()-start),usage:lookup.usage,cached:false};
           lookupCache.set(key,result); return result;
         });
         return json(200,result);
       }
       if (url.pathname === '/api/speech') {
         const input=string(data.text,'speech text',100000);
         const payload=speechPayload({...data,text:input.slice(0,2800)});
         payload.input=input;
         const digest = createHash('sha256').update(JSON.stringify(payload)).digest('hex');
         const filename = path.join(cacheDir,`${digest}.wav`);
         let cached = true, audio;
         const start = performance.now();
         try { audio = await readFile(filename); } catch {
           cached = false;
           audio = await once(digest,async()=>{
             const audioParts=[];let totalBytes=0;
             for(const part of speechChunks(input,700)){
             const response = await upstream('/audio/speech',speechPayload({...data,text:part}));
             const type = (response.headers.get('content-type') || '').toLowerCase();
             if (!type.includes('audio/pcm') && !type.includes('audio/l16')) {await response.body?.cancel();throw error(502,'The provider returned an unexpected PCM audio format.');}
             const bytes = Buffer.from(await response.arrayBuffer());
             if (!bytes.length || bytes.length > 25*1024*1024) throw error(502,'The provider returned empty or oversized audio.');
             const rate = /rate=(\d+)/i.exec(type)?.[1];
             if (rate && Number(rate)!==SPEECH_RATE) throw error(502,'Unexpected audio sample rate.');
             audioParts.push(bytes);totalBytes+=bytes.length;
             if(totalBytes>100*1024*1024)throw error(413,'This article produces too much audio. Import a shorter section to listen.');
             }
             const wav = pcmToWav(Buffer.concat(audioParts),SPEECH_RATE);
             await mkdir(cacheDir,{recursive:true}); await writeFile(filename,wav); return wav;
           });
         }
         res.writeHead(200,{'Content-Type':'audio/wav','Content-Length':audio.length,'Cache-Control':'no-store','X-Audio-Cache':cached?'hit':'miss','X-Elapsed-Ms':String(Math.round(performance.now()-start))});
         return res.end(audio);
       }
       throw error(404,'API endpoint not found.');
     }
     if (req.method !== 'GET' && req.method !== 'HEAD') throw error(405,'Method not allowed.');
     const files = {'/':'index.html','/app.js':'app.js','/style.css':'style.css','/core.js':'core.js','/sample.js':'sample.js','/library.js':'library.js','/dictionary.js':'dictionary.js','/dictionary-data.json':'dictionary-data.json','/dictionary-meta.json':'dictionary-meta.json','/reading.js':'reading.js','/sync-core.js':'sync-core.js','/sync.js':'sync.js','/local-db.js':'local-db.js','/cloud-runtime.js':'cloud-runtime.js','/cloud-api.js':'cloud-api.js','/project-config.json':'project-config.json'};
     files['/audio-cache.js']='audio-cache.js';
     files['/practice.js']='practice.js';
     files['/tap-lookup.js']='tap-lookup.js';
     const name = files[url.pathname];
     if (!name) throw error(404,'Not found.');
     const bytes = await readFile(path.join(root,'public',name));
     const type = name.endsWith('.css')?'text/css':name.endsWith('.js')?'text/javascript':name.endsWith('.json')?'application/json':'text/html';
     res.writeHead(200,{'Content-Type':`${type}; charset=utf-8`,'Cache-Control':'no-cache'}); res.end(req.method === 'HEAD' ? undefined : bytes);
   } catch (err) {json(err.status || 500,{error:err.status ? err.message:'Unexpected server error. Please retry.'});}
 });
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
 const port = Number(process.env.PORT || 4317);
 createApp().listen(port,'127.0.0.1',()=>console.log(`Läsrum Phase 0: http://127.0.0.1:${port}`));
}

