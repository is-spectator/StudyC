import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { AuthApiError } from '../auth/api.ts';
import { createMiniAppApi, parseMiniAppDocument } from './experience/mini-app-api.ts';
import { miniAppSrcDoc } from './experience/mini-app-frame.ts';

const setId='a1111111-1111-4111-8111-111111111111',appId='b2222222-2222-4222-8222-222222222222',materialId='c3333333-3333-4333-8333-333333333333',jobId='d4444444-4444-4444-8444-444444444444',otherId='e5555555-5555-4555-8555-555555555555',clientRequestId='f6666666-6666-4666-8666-666666666666';
const time='2026-11-25T10:00:00.000Z',quote='两个不同的端点可以确定一条线段。';
const source={sourceId:'S1',materialId,version:2,title:'几何资料',body:quote,bodySha256:'not-used-by-client',sourceFileId:null,pages:[],pageProvenance:'plain_text'};
const citation={sourceId:'S1',materialId,version:2,quote,start:0,end:quote.length,page:null};
const definition={schemaVersion:1,title:'线段复习',theme:'cream',font:'serif',blocks:[{id:'b1',type:'text',heading:'记住两个端点',text:quote,citations:[citation]},{id:'b2',type:'timer',heading:'短暂复习',minutes:2}]};
const version={appId,studySetId:setId,version:2,baseVersion:1,jobId,title:definition.title,createdAt:time,definition,sourceSnapshots:[source]};
const job={id:jobId,studySetId:setId,kind:'mini_app',status:'succeeded',result:definition,errorCode:null,createdAt:time,updatedAt:time,attemptCount:1,attempts:[{number:1,status:'succeeded'}],inputSnapshot:{sources:[source]}};
const build={appId,jobId,baseVersion:1,createdAt:time,savedVersion:null,job};
const input={clientRequestId,request:'做一个带计时的学习应用',language:'zh-CN',theme:'cream',font:'serif',baseVersion:1,sources:[{materialId,version:2}]};
const invalid=error=>error instanceof AuthApiError&&error.code==='invalid_response';
const clone=value=>structuredClone(value);
const frameAssets={origin:'https://study.clyna.ai',runtimeUrl:'/assets/mini-app-runtime-hash.js',styleUrl:'/assets/mini-app-runtime-hash.css'};

test('Mini App accepts only declarative blocks and rejects executable or ambiguous definitions',()=>{
 assert.deepEqual(parseMiniAppDocument(definition,[source]),definition);
 for(const change of [
  value=>{value.html='<script>alert(1)</script>';},
  value=>{value.blocks[0].onClick='fetch("https://untrusted.invalid")';},
  value=>{value.blocks[0].type='iframe';},
  value=>{value.blocks[1].id='b1';},
  value=>{value.blocks=[value.blocks[1]];},
  value=>{value.blocks[0]={id:'b1',type:'mcq',heading:'选择',prompt:'端点？',options:['一样','一样'],answerIndex:0,explanation:'解释',citations:[citation]};},
 ]){const value=clone(definition);change(value);assert.throws(()=>parseMiniAppDocument(value,[source]),invalid);}
});

test('saved definitions must cite the exact version and exact immutable source text',async()=>{
 assert.deepEqual(await createMiniAppApi(async()=>({version}),setId,appId).version(2),version);
 const emojiTitle=clone(version);emojiTitle.sourceSnapshots[0].title='😀'.repeat(120);assert.equal((await createMiniAppApi(async()=>({version:emojiTitle}),setId,appId).version(2)).sourceSnapshots[0].title,emojiTitle.sourceSnapshots[0].title);
 for(const change of [
  value=>{value.definition.blocks[0].citations[0].quote='这段话并不是原始资料中的真实内容。';},
  value=>{value.definition.blocks[0].citations[0].version=3;},
  value=>{value.sourceSnapshots[0].body='已经编辑成别的正文。';},
  value=>{value.sourceSnapshots[0].body=quote+'\n'+quote;},
  value=>{value.definition.blocks[0].citations[0].page=1;},
  value=>{value.definition.blocks[0].citations.push({...citation});},
 ]){const changed=clone(version);change(changed);await assert.rejects(createMiniAppApi(async()=>({version:changed}),setId,appId).version(2),invalid);}
});

test('build summaries allow omitted results, queued zero attempts, and details require complete evidence',async()=>{
 const summary={...build,job:{...job,inputSnapshot:undefined,result:null}};
 const queued={...build,job:{...job,status:'queued',result:null,attemptCount:0,attempts:[]}};
 const calls=[];
 const api=createMiniAppApi(async(path)=>{calls.push(path);return path.includes('/builds?')?{items:[summary,queued],nextCursor:otherId}:{build};},setId,appId);
 assert.equal((await api.builds(otherId)).items.length,2);
 assert.equal(calls[0],`/v1/study/sets/${setId}/apps/${appId}/builds?cursor=${otherId}`);
 assert.deepEqual(await api.build(jobId),build);
 await assert.rejects(createMiniAppApi(async()=>({build:summary}),setId,appId).build(jobId),invalid);
});

test('every response keeps app, set, version and job identities within the requested scope',async()=>{
 const root=`/v1/study/sets/${setId}/apps/${appId}`;
 const calls=[];const api=createMiniAppApi(async(path,options)=>{calls.push({path,options});return {version};},setId,appId);
 assert.equal((await api.version(2)).version,2);assert.equal(calls[0].path,root+'/versions/2');
 for(const changed of [{...version,appId:otherId},{...version,studySetId:otherId},{...version,version:3},{...version,title:'不一致标题'}])await assert.rejects(createMiniAppApi(async()=>({version:changed}),setId,appId).version(2),invalid);
 await assert.rejects(createMiniAppApi(async()=>({build:{...build,jobId:otherId}}),setId,appId).build(jobId),invalid);
 await assert.rejects(createMiniAppApi(async()=>({items:[{...version,appId:otherId}],nextCursor:null}),setId,appId).versions(),invalid);
 await assert.rejects(createMiniAppApi(async()=>({version:{...version,jobId:otherId},replayed:false}),setId,appId).save(jobId),invalid);
 let requested=false;await assert.rejects(createMiniAppApi(async()=>{requested=true;},setId,appId).builds('bad&setId='+otherId),TypeError);assert.equal(requested,false);
});

test('generate and retry never replace caller idempotency identities or silently retry transport failures',async()=>{
 const calls=[];let fail=true;
 const api=createMiniAppApi(async(path,options)=>{calls.push({path,options:clone({...options,signal:undefined})});if(fail)throw new AuthApiError('connection_lost','timeout');return path.endsWith('/retry')?{job}:{build};},setId,appId);
 await assert.rejects(api.generate(input),/timeout/);assert.equal(calls.length,1);
 fail=false;await api.generate(input);assert.deepEqual(calls[0].options.body,input);assert.deepEqual(calls[1].options.body,input);
 await api.retry(jobId,clientRequestId);assert.equal(calls[2].path,`/v1/study/sets/${setId}/generations/${jobId}/retry`);assert.deepEqual(calls[2].options.body,{clientRequestId});assert.equal(calls[3].path,`/v1/study/sets/${setId}/apps/${appId}/builds/${jobId}`);
});

test('materialization replays the job identity and both reads and writes reject late aborted responses',async()=>{
 const calls=[];const api=createMiniAppApi(async(path,options)=>{calls.push({path,options});return {version,replayed:true};},setId,appId);
 assert.equal((await api.save(jobId)).version,2);assert.deepEqual(calls[0].options.body,{jobId});
 for(const operation of ['read','save']){const controller=new AbortController();const late=createMiniAppApi(async()=>{controller.abort();return operation==='read'?{version}:{version,replayed:true};},setId,appId);await assert.rejects(operation==='read'?late.version(2,controller.signal):late.save(jobId,controller.signal),error=>error.name==='AbortError');}
});

test('fixed iframe uses external assets compatible with inherited script-src self and keeps model JSON inert',()=>{
 const value=clone(definition);value.title='</template><script>fetch("https://untrusted.invalid")</script>\u2028&';value.blocks[0].text='<img src=x onerror=alert(1)>';
 const html=miniAppSrcDoc(value,frameAssets);
 assert.equal(html.includes(value.title),false);assert.equal(html.includes(value.blocks[0].text),false);
 assert.match(html,/&lt;\/template&gt;/);assert.match(html,/&amp;/);
 const csp=html.match(/http-equiv="Content-Security-Policy" content="([^"]+)"/)?.[1].replaceAll('&#39;',"'");
 assert.match(csp,/default-src 'none'/);assert.match(csp,/connect-src 'none'/);assert.match(csp,/frame-src 'none'/);assert.match(csp,/form-action 'none'/);assert.match(csp,/base-uri 'none'/);
 assert.match(csp,/script-src https:\/\/study\.clyna\.ai\/assets\/mini-app-runtime-hash\.js;/);assert.match(csp,/style-src https:\/\/study\.clyna\.ai\/assets\/mini-app-runtime-hash\.css;/);
 assert.equal(html.includes('unsafe-inline'),false);assert.equal(html.includes('innerHTML'),false);assert.equal(html.includes('eval('),false);
 const encoded=html.match(/<template id="mini-app-data">(.*?)<\/template>/s)?.[1];
 const data=encoded.replace(/&(amp|lt|gt|quot|#39);/g,(_,entity)=>({amp:'&',lt:'<',gt:'>',quot:'"','#39':"'"})[entity]);assert.deepEqual(JSON.parse(data),value);
 assert.equal((html.match(/<script\b/g)||[]).length,1);assert.match(html,/<script defer src="https:\/\/study\.clyna\.ai\/assets\/mini-app-runtime-hash\.js"><\/script>/);assert.equal(html.includes('<style'),false);
 assert.throws(()=>miniAppSrcDoc(value,{...frameAssets,runtimeUrl:'https://untrusted.invalid/renderer.js'}),TypeError);
 assert.throws(()=>miniAppSrcDoc(value,{...frameAssets,runtimeUrl:'/v1/renderer.js'}),TypeError);
 assert.throws(()=>miniAppSrcDoc(value,{...frameAssets,runtimeUrl:'/assets/unrelated-runtime.js'}),TypeError);
 assert.throws(()=>miniAppSrcDoc(value,{...frameAssets,runtimeUrl:'data:application/javascript,alert(1)'}),TypeError);
 assert.doesNotThrow(()=>miniAppSrcDoc(value,{...frameAssets,origin:'http://127.0.0.1:5178',runtimeUrl:'/src/study/experience/mini-app-runtime.js?no-inline&t=123',styleUrl:'/src/study/experience/mini-app-runtime.css?no-inline'}));
});

test('the actual external runtime parses inert data and renders source HTML as text without executing it',()=>{
 const value=clone(definition);value.blocks[0].text='<img src=x onerror=fetch("https://untrusted.invalid")>';
 class Element{constructor(tag){this.tag=tag;this.children=[];this.textContent='';this.dataset={};}append(...nodes){this.children.push(...nodes);}setAttribute(){}set innerHTML(_value){throw new Error('HTML execution sink');}}
 class Template{constructor(){this.content={textContent:JSON.stringify(value)};}}
 const root=new Element('main'),template=new Template(),documentElement=new Element('html');
 const document={documentElement,getElementById:id=>id==='app'?root:template,createElement:tag=>new Element(tag)};
 let timerCount=0;const window={setInterval:()=>++timerCount,addEventListener(){}};
 const runtime=readFileSync(new URL('./experience/mini-app-runtime.js',import.meta.url),'utf8');
 runInNewContext(runtime,{document,window,HTMLTemplateElement:Template});
 assert.equal(root.children[2].children[1].textContent,value.blocks[0].text);assert.equal(documentElement.dataset.theme,'cream');assert.equal(timerCount,1);
 assert.equal(runtime.includes('.innerHTML'),false);assert.equal(runtime.includes('eval('),false);assert.equal(runtime.includes('fetch('),false);
});

test('a compact 64 KiB candidate is rejected when its persisted JSONB separators exceed the storage budget',()=>{
 const longQuote='a'.repeat(699)+'Z';
 const evidence={...citation,quote:longQuote,end:longQuote.length};
 const nearLimit={schemaVersion:1,title:'Storage boundary',theme:'cream',font:'sans',blocks:Array.from({length:12},(_,index)=>({id:'b'+(index+1),type:'mcq',heading:'Recall',prompt:'P'.repeat(1000),options:[0,1,2,3].map(value=>'O'.repeat(499)+value),answerIndex:0,explanation:'E'.repeat(1500),citations:[evidence]}))};
 const compactBytes=Buffer.byteLength(JSON.stringify(nearLimit));
 assert.equal(compactBytes,65514);
 // JSONB adds spaces after colons and between elements; this valid structural
 // candidate must never reach the iframe as a supposedly saveable definition.
 assert.throws(()=>parseMiniAppDocument(nearLimit,[{...source,body:longQuote}]),invalid);
 nearLimit.blocks[0].prompt='P';
 assert.deepEqual(parseMiniAppDocument(nearLimit,[{...source,body:longQuote}]),nearLimit);
});
