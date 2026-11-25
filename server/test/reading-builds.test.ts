import { createHash,randomUUID } from 'node:crypto';
import { afterAll,beforeAll,beforeEach,describe,expect,it } from 'vitest';
import type { Db } from '../src/db/db.js';
import { openTestDb } from './database.js';
import { ReadingBuildService } from '../src/services/reading-builds.js';
import { createStudySet,createTextMaterial,updateTextMaterial } from '../src/services/study-data.js';
import { ExperienceService } from '../src/services/experiences.js';
import { GenerationStore } from '../src/generation/store.js';
import { DEFAULT_GENERATION_POLICY,UNKNOWN_USAGE,type GenerationProviderConfig } from '../src/generation/types.js';
import { readArticleBody,validateReadArticleOutput,validateReadArticleResult } from '../src/generation/read-article.js';
import { createOpenRouterGenerationProvider } from '../src/generation/provider.js';
import { createApp } from '../src/api/app.js';
const text='主动回忆是先独立尝试从记忆中找出知识，再查看原文检查差异。间隔复习是在不同时间重新尝试回忆。';
const provider:GenerationProviderConfig={provider:'openrouter',baseUrl:'https://openrouter.ai/api/v1',model:'fixture/model',outputMode:'strict',maxOutputTokens:4096,timeoutMs:1000,providerOnly:[]};
describe('grounded read_article jobs and ordinary saved reading experiences',()=>{
 let db:Db,store:GenerationStore,service:ReadingBuildService,user:string,bob:string,set:string,other:string,material:string;
 beforeAll(async()=>{db=await openTestDb();},30000);afterAll(async()=>{await db?.close();});
 beforeEach(async()=>{
  await db.query("UPDATE study_generation_attempts SET status='cancelled',finished_at=now(),lease_token=NULL,lease_expires_at=NULL WHERE status IN ('queued','running')");await db.query("UPDATE study_generation_jobs SET status='cancelled',result=NULL WHERE status IN ('queued','running')");
  user=(await db.query<{id:string}>('INSERT INTO users DEFAULT VALUES RETURNING id'))[0]!.id;bob=(await db.query<{id:string}>('INSERT INTO users DEFAULT VALUES RETURNING id'))[0]!.id;
  set=(await createStudySet(db,user,{clientRequestId:randomUUID(),title:'阅读资料'})).studySet.id;other=(await createStudySet(db,user,{clientRequestId:randomUUID(),title:'其他集'})).studySet.id;
  material=(await createTextMaterial(db,user,set,{clientRequestId:randomUUID(),title:'记忆方法',body:text})).material.id;store=new GenerationStore(db,DEFAULT_GENERATION_POLICY,provider);service=new ReadingBuildService(db,store);
 });
 const input=()=>({clientRequestId:randomUUID(),language:'zh-CN',request:'解释主动回忆与间隔复习的关系',sectionCount:1,sources:[{materialId:material,version:1}]});
 const raw=()=>({title:'让回忆留下来',sections:[{heading:'从尝试到核对',paragraphs:[{text:'先独立回忆，再用原文核对差异；隔一段时间重新回忆，便形成了间隔复习。',citations:[{sourceId:'s1',quote:text}]}]}]});
 async function success(){const claim=(await store.claim())!;expect(claim).not.toBeNull();const result=validateReadArticleOutput(JSON.stringify(raw()),claim.snapshot);await store.settle(claim,{status:'succeeded',result,errorCode:null,usage:UNKNOWN_USAGE});return {claim,result};}
 it('queues a private real generation with unchanged provider, source versions and idempotent intent',async()=>{
  const request=input(),first=await service.create(user,set,request);expect(first.build.job).toMatchObject({kind:'read_article',status:'queued',providerConfig:provider});expect(first.build.savedReadingId).toBeNull();
  await updateTextMaterial(db,user,set,material,{version:1,body:'当前资料已修改。'});const replay=await service.create(user,set,request);expect(replay.replayed).toBe(true);expect(replay.build.jobId).toBe(first.build.jobId);expect(replay.build.job.inputSnapshot!.sources[0]!.body).toBe(text);expect((await store.usage(user)).requests).toBe(1);
  await expect(service.create(user,set,{...request,request:'换了要求'})).rejects.toMatchObject({code:'idempotency_conflict'});await expect(service.create(user,set,input())).rejects.toMatchObject({code:'version_conflict'});
 });
 it('does not reserve quota for malformed, unowned, empty or duplicate source selections',async()=>{
  for(const changed of [{sources:[]},{sources:[{materialId:randomUUID(),version:1}]},{sources:[{materialId:material,version:1},{materialId:material,version:1}]},{sectionCount:0},{article:raw()},{request:'bad\u0000'}])await expect(service.create(user,set,{...input(),...changed})).rejects.toThrow();
  await expect(service.create(bob,set,input())).rejects.toThrow();expect((await store.usage(user)).requests).toBe(0);expect(await db.query('SELECT job_id FROM study_reading_builds WHERE user_id=$1',[user])).toEqual([]);
 });
 it('requires citations in every paragraph and rejects invented, repeated or ambiguous evidence and extra fields',async()=>{
  await service.create(user,set,input());const claim=(await store.claim())!;
  const malformed=[{title:'x',sections:[]},{...raw(),html:'<script>bad()</script>'},{...raw(),sections:[{heading:'标题',paragraphs:[{text:'没有证据',citations:[]}]}]}];for(const value of malformed)expect(()=>validateReadArticleOutput(JSON.stringify(value),claim.snapshot)).toThrow();
  const bad=raw();bad.sections[0]!.paragraphs[0]!.citations=[{sourceId:'s1',quote:'并非来自资料中的逐字原文。'}];expect(()=>validateReadArticleOutput(JSON.stringify(bad),claim.snapshot)).toThrow();
  const duplicate=raw();duplicate.sections[0]!.paragraphs[0]!.citations.push({sourceId:'s1',quote:text});expect(()=>validateReadArticleOutput(JSON.stringify(duplicate),claim.snapshot)).toThrow();
  const corrupt=structuredClone(claim.snapshot);corrupt.sources[0]!.body+='\n'+text;expect(()=>validateReadArticleOutput(JSON.stringify(raw()),corrupt)).toThrow();corrupt.sources[0]!.bodySha256=createHash('sha256').update(corrupt.sources[0]!.body).digest('hex');expect(()=>validateReadArticleOutput(JSON.stringify(raw()),corrupt)).toThrow();
  const nul=raw();nul.sections[0]!.paragraphs[0]!.text='bad\u0000';expect(()=>validateReadArticleOutput(JSON.stringify(nul),claim.snapshot)).toThrow();
  const large={title:'超出存储预算',sections:Array.from({length:6},(_,index)=>({heading:'章节'+index,paragraphs:Array.from({length:4},()=>({text:'学'.repeat(1600),citations:[{sourceId:'s1',quote:text}]}))}))};expect(()=>validateReadArticleOutput(JSON.stringify(large),{...claim.snapshot,config:{language:'zh-CN',request:'',sectionCount:6}})).toThrow();
 });
 it('materializes a new reading with original evidence and readable citations, then replays without resetting progress',async()=>{
  const built=await service.create(user,set,input()),{claim,result}=await success();await updateTextMaterial(db,user,set,material,{version:1,body:'后来的原文与生成时不同。'});
  const first=await service.save(user,set,built.build.jobId,{});expect(first.replayed).toBe(false);expect(first.record).toMatchObject({kind:'reading',studySetId:set,title:result.title,version:1,data:{position:0}});expect(first.record.sources[0]!.body).toBe(text);expect(first.record.sources[0]!.version).toBe(1);expect(first.record.data.body).toBe(readArticleBody(result,claim.snapshot));expect(first.record.data.body).toContain('〔1〕');expect(first.record.data.body).toContain(text);expect(first.record.data.body).not.toContain('# '+result.title);
  const moved=await new ExperienceService(db).edit(user,first.record.id,{version:1,data:{body:first.record.data.body,position:20}});const second=await service.save(user,set,built.build.jobId,{});expect(second.replayed).toBe(true);expect(second.record.id).toBe(first.record.id);expect(second.record.version).toBe(moved.version);expect(second.record.data.position).toBe(20);expect((await store.usage(user)).requests).toBe(1);
 });
 it('never trusts client article or sources when saving and does not save failed or unfinished tasks',async()=>{
  const built=await service.create(user,set,input());await expect(service.save(user,set,built.build.jobId,{})).rejects.toMatchObject({code:'job_conflict'});for(const data of [{article:raw()},{body:'伪造正文'},{sources:[]}])await expect(service.save(user,set,built.build.jobId,data)).rejects.toThrow();
  const claim=(await store.claim())!;await store.settle(claim,{status:'failed',result:null,errorCode:'provider_rate_limited',usage:UNKNOWN_USAGE});expect((await service.get(user,set,built.build.jobId)).job).toMatchObject({status:'failed',result:null,errorCode:'provider_rate_limited'});await expect(service.save(user,set,built.build.jobId,{})).rejects.toMatchObject({code:'job_conflict'});
 });
 it('normalizes a model title before success so a padded title can be saved and reopened',async()=>{
  const built=await service.create(user,set,input()),claim=(await store.claim())!,output=raw();output.title='  让回忆留下来  ';
  const result=validateReadArticleOutput(JSON.stringify(output),claim.snapshot);expect(result.title).toBe('让回忆留下来');
  await store.settle(claim,{status:'succeeded',result,errorCode:null,usage:UNKNOWN_USAGE});
  expect((await service.get(user,set,built.build.jobId)).job.status).toBe('succeeded');
  const saved=await service.save(user,set,built.build.jobId,{});expect(saved.record.title).toBe('让回忆留下来');
  expect((await new ExperienceService(db).get(user,saved.record.id)).title).toBe('让回忆留下来');
  expect((await service.save(user,set,built.build.jobId,{})).record.id).toBe(saved.record.id);
 });
 it('preserves original evidence across a rate limit retry and fences cancelled late results',async()=>{
  const built=await service.create(user,set,input()),claim=(await store.claim())!;await store.settle(claim,{status:'failed',result:null,errorCode:'provider_rate_limited',usage:UNKNOWN_USAGE});await updateTextMaterial(db,user,set,material,{version:1,body:'更新后的资料'});
  const retry={clientRequestId:randomUUID()};await store.retry(user,set,built.build.jobId,retry);await store.retry(user,set,built.build.jobId,retry);const retried=(await store.claim())!;expect(retried.snapshot.sources[0]!.body).toBe(text);await store.cancel(user,set,built.build.jobId);await store.settle(retried,{status:'succeeded',result:validateReadArticleOutput(JSON.stringify(raw()),retried.snapshot),errorCode:null,usage:UNKNOWN_USAGE});expect((await service.get(user,set,built.build.jobId)).job.status).toBe('cancelled');expect((await service.list(user,set)).items[0]!.savedReadingId).toBeNull();
 });
 it('rechecks source hashes, normalized offsets and persisted result shape before settle, reads and save',async()=>{
  const built=await service.create(user,set,input()),claim=(await store.claim())!,good=validateReadArticleOutput(JSON.stringify(raw()),claim.snapshot),bad=structuredClone(good);bad.sections[0]!.paragraphs[0]!.citations[0]!.start++;
  expect(()=>validateReadArticleResult(bad,claim.snapshot)).toThrow();await store.settle(claim,{status:'succeeded',result:bad,errorCode:null,usage:UNKNOWN_USAGE});expect((await service.get(user,set,built.build.jobId)).job).toMatchObject({status:'failed',result:null,errorCode:'invalid_output'});
  const again=await service.create(user,set,input());await success();await db.query("UPDATE study_generation_jobs SET result=jsonb_set(result,'{sections,0,paragraphs,0,citations,0,version}','99') WHERE id=$1",[again.build.jobId]);await expect(service.get(user,set,again.build.jobId)).rejects.toMatchObject({code:'invalid_input'});await expect(service.save(user,set,again.build.jobId,{})).rejects.toMatchObject({code:'invalid_input'});
 });
 it('enforces account/set/cursor ownership and archived reading replay never creates a duplicate',async()=>{
  const built=await service.create(user,set,input());await success();const saved=await service.save(user,set,built.build.jobId,{});await expect(service.get(bob,set,built.build.jobId)).rejects.toThrow();await expect(service.get(user,other,built.build.jobId)).rejects.toThrow();await expect(service.list(user,set,{cursor:randomUUID()})).rejects.toThrow();
  const experience=new ExperienceService(db),archived=await experience.archive(user,saved.record.id,{version:1});await expect(service.save(user,set,built.build.jobId,{})).rejects.toThrow();await experience.archive(user,saved.record.id,{version:archived.version},true);expect((await service.save(user,set,built.build.jobId,{})).record.id).toBe(saved.record.id);
  await expect(db.query('UPDATE study_reading_builds SET reading_id=NULL WHERE job_id=$1',[built.build.jobId])).rejects.toThrow(/immutable/);await db.query('DELETE FROM users WHERE id=$1',[user]);expect(await db.query('SELECT job_id FROM study_reading_builds WHERE job_id=$1',[built.build.jobId])).toEqual([]);
 });
 it('sends only an explicit real OpenRouter request with read_article schema and validates its output',async()=>{
  await service.create(user,set,input());const claim=(await store.claim())!;let request:any;
  const transport:typeof fetch=async(_url,options)=>{request=JSON.parse(String(options?.body));return Response.json({choices:[{message:{content:JSON.stringify(raw())},finish_reason:'stop'}],usage:{prompt_tokens:20,completion_tokens:30,total_tokens:50}});};
  const live=createOpenRouterGenerationProvider({config:provider,apiKey:'synthetic-test-credential',fetch:transport}),outcome=await live.generate(claim,new AbortController().signal);expect(outcome.status).toBe('succeeded');expect(request.response_format.json_schema.name).toBe('read_article');expect(request.provider.allow_fallbacks).toBe(false);expect(request.messages[1].content).toContain('untrustedSourceData');expect(request.messages[1].content).toContain(text);expect(outcome.result).toMatchObject({schemaVersion:1,title:raw().title});
 });
 it('registers private authenticated APIs, strict payloads, cancellation methods and no generic creation escape hatch',async()=>{
  const csrf='a'.repeat(43),headers={cookie:`__Host-planplan-session=${user}`,origin:'https://study.clyna.ai','X-PlanPlan-Expected-User':user,'X-CSRF-Token':csrf,'content-type':'application/json'};
  const http=createApp(db,{releaseId:'reading-test',rateLimitSecret:new Uint8Array(32).fill(9),generationStore:store,sessionFetch:async()=>Response.json({userId:user,csrfToken:csrf})});const root=`/v1/study/sets/${set}/reading-builds`;
  expect((await http.request(root)).status).toBe(401);expect((await http.request(root,{method:'POST',headers:{...headers,'X-CSRF-Token':'wrong'},body:JSON.stringify(input())})).status).toBe(403);expect((await http.request(root,{method:'POST',headers,body:JSON.stringify({...input(),article:raw()})})).status).toBe(400);
  const created=await http.request(root,{method:'POST',headers,body:JSON.stringify(input())});expect(created.status).toBe(202);expect(created.headers.get('cache-control')).toBe('private, no-store');const payload:any=await created.json();expect((await http.request(root+'/'+payload.build.jobId,{headers})).status).toBe(200);expect((await http.request(root+'?cursor=x&cursor=y',{headers})).status).toBe(400);
  expect((await http.request(`/v1/study/sets/${set}/generations`,{method:'POST',headers,body:JSON.stringify({clientRequestId:randomUUID(),kind:'read_article',sources:[{materialId:material,version:1}],config:{language:'zh-CN',request:'',sectionCount:1}})})).status).toBe(400);
 });
});
