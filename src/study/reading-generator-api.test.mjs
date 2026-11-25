import assert from 'node:assert/strict';
import test from 'node:test';
import { AuthApiError } from '../auth/api.ts';
import { createReadingGeneratorApi } from './experience/reading-generator-api.ts';
const setId='a1111111-1111-4111-8111-111111111111',materialId='b2222222-2222-4222-8222-222222222222',jobId='c3333333-3333-4333-8333-333333333333',readingId='d4444444-4444-4444-8444-444444444444',requestId='e5555555-5555-4555-8555-555555555555',otherId='f6666666-6666-4666-8666-666666666666';
const now='2026-11-26T09:00:00.000Z',quote='主动回忆是先独立尝试从记忆中找出知识，再查看原文检查差异。';
const source={sourceId:'s1',materialId,version:2,title:'真实来源',body:quote,pages:[],pageProvenance:'plain_text'};
const citation={sourceId:'s1',materialId,version:2,quote,start:0,end:quote.length,page:null};
const result={schemaVersion:1,title:'理解主动回忆',sections:[{heading:'尝试与核对',paragraphs:[{text:'独立回忆之后，再对照原文检查差异。',citations:[citation]}]}]};
const config={language:'zh-CN',request:'解释核心步骤',sectionCount:1};
const job={id:jobId,studySetId:setId,kind:'read_article',status:'succeeded',errorCode:null,attemptCount:1,config,result,inputSnapshot:{sources:[source]}};
const build={jobId,studySetId:setId,createdAt:now,savedReadingId:null,job};
const input={clientRequestId:requestId,...config,sources:[{materialId,version:2}]};
const record={id:readingId,studySetId:setId,kind:'reading',title:result.title,data:{body:'## 尝试与核对\n\n独立回忆之后再核对。\n\n> '+quote,position:20},sources:[{materialId,title:source.title,body:quote,version:2}],version:4,createdAt:now,updatedAt:now,archivedAt:null};
const clone=value=>structuredClone(value),invalid=error=>error instanceof AuthApiError&&error.code==='invalid_response';
const root=`/v1/study/sets/${setId}/reading-builds`;

test('an article accepts exact evidence for every paragraph and preserves the original source version',async()=>{
 assert.deepEqual(await createReadingGeneratorApi(async()=>({build}),setId).get(jobId),build);
 const emoji=clone(build);emoji.job.inputSnapshot.sources[0].title='😀'.repeat(120);assert.equal((await createReadingGeneratorApi(async()=>({build:emoji}),setId).get(jobId)).job.inputSnapshot.sources[0].title.length,240);
});
test('missing, invented, duplicated or mislocated paragraph citations never become an article preview',async()=>{
 for(const change of [
  value=>{value.job.result.sections[0].paragraphs[0].citations=[];},
  value=>{value.job.result.sections[0].paragraphs[0].citations[0].version=3;},
  value=>{value.job.result.sections[0].paragraphs[0].citations[0].start=1;},
  value=>{value.job.result.sections[0].paragraphs[0].citations.push({...citation});},
  value=>{value.job.inputSnapshot.sources[0].body=quote+'\n'+quote;},
  value=>{value.job.result.sections[0].paragraphs[0].text='bad\u0000';},
  value=>{value.job.result.html='<script>alert(1)</script>';},
  value=>{value.job.result.title='  带空格的标题  ';},
  value=>{value.job.config.sectionCount=2;},
 ]){const changed=clone(build);change(changed);await assert.rejects(createReadingGeneratorApi(async()=>({build:changed}),setId).get(jobId),invalid);}
});
test('history supports succeeded summaries without results and exposes no fabricated article for failed tasks',async()=>{
 const summary={...build,job:{...job,inputSnapshot:undefined,result:null}},calls=[];
 const api=createReadingGeneratorApi(async(path)=>{calls.push(path);return {items:[summary],nextCursor:otherId};},setId);
 assert.equal((await api.list(otherId)).items[0].job.result,null);assert.equal(calls[0],root+'?cursor='+otherId);
 const failed={...build,job:{...job,status:'failed',errorCode:'provider_rate_limited',result:null}};assert.equal((await createReadingGeneratorApi(async()=>({build:failed}),setId).get(jobId)).job.result,null);
 await assert.rejects(createReadingGeneratorApi(async()=>({build:{...failed,job:{...failed.job,result}}}),setId).get(jobId),invalid);
 await assert.rejects(createReadingGeneratorApi(async()=>({build:summary}),setId).get(jobId),invalid);
});
test('generation retains the full idempotent intent and validates returned config and selected source versions',async()=>{
 const calls=[];let failed=true;const api=createReadingGeneratorApi(async(path,options)=>{calls.push({path,body:clone(options.body)});if(failed)throw new AuthApiError('connection_lost','timeout');return {build,replayed:true};},setId);
 await assert.rejects(api.generate(input),/timeout/);assert.equal(calls.length,1);failed=false;await api.generate(input);assert.deepEqual(calls,[{path:root,body:input},{path:root,body:input}]);
 for(const changed of [{...input,sectionCount:2},{...input,request:'另一个要求'},{...input,sources:[{materialId,version:1}]}])await assert.rejects(createReadingGeneratorApi(async()=>({build,replayed:false}),setId).generate(changed),invalid);
 let transported=false;await assert.rejects(createReadingGeneratorApi(async()=>{transported=true;},setId).generate({...input,request:'\u0000'}),error=>error.status===400);assert.equal(transported,false);
});
test('saving sends no client article and replays a real reading without resetting its later progress version',async()=>{
 const calls=[];const api=createReadingGeneratorApi(async(path,options)=>{calls.push({path,body:options.body});return {record,replayed:true};},setId);
 const saved=await api.save(jobId);assert.equal(saved.version,4);assert.equal(saved.data.position,20);assert.deepEqual(calls,[{path:root+'/'+jobId+'/save',body:{}}]);
 await assert.rejects(createReadingGeneratorApi(async()=>({record:{...record,kind:'reading',studySetId:otherId},replayed:false}),setId).save(jobId),invalid);
});
test('job and set scope cannot cross and late aborted reads, saves and generation responses are rejected',async()=>{
 for(const changed of [{...build,studySetId:otherId},{...build,jobId:otherId},{...build,job:{...job,kind:'study_note'}},{...build,job:{...job,studySetId:otherId}}])await assert.rejects(createReadingGeneratorApi(async()=>({build:changed}),setId).get(jobId),invalid);
 for(const action of ['get','generate','save']){const controller=new AbortController();const api=createReadingGeneratorApi(async()=>{controller.abort();return action==='save'?{record,replayed:false}:{build,replayed:false};},setId);await assert.rejects(action==='get'?api.get(jobId,controller.signal):action==='save'?api.save(jobId,controller.signal):api.generate(input,controller.signal),error=>error.name==='AbortError');}
 let transported=false;await assert.rejects(createReadingGeneratorApi(async()=>{transported=true;},setId).list('bad&setId='+otherId),TypeError);assert.equal(transported,false);
});
test('retry and cancellation target the original real job and re-read its authoritative build state',async()=>{
 const calls=[];const api=createReadingGeneratorApi(async(path,options)=>{calls.push({path,body:options.body});return path.startsWith(root)?{build}:{job};},setId);
 await api.retry(jobId,requestId);assert.deepEqual(calls[0],{path:`/v1/study/sets/${setId}/generations/${jobId}/retry`,body:{clientRequestId:requestId}});assert.equal(calls[1].path,root+'/'+jobId);
 await api.cancel(jobId);assert.deepEqual(calls[2],{path:`/v1/study/sets/${setId}/generations/${jobId}/cancel`,body:{}});assert.equal(calls[3].path,root+'/'+jobId);
});
