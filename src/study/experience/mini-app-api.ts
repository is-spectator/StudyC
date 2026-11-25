import { AuthApiError, throwIfAborted, type RequestOptions } from '../../auth/api.ts';
import type { ExperienceRequest } from './api.ts';

export type MiniAppCitation = { sourceId:string; materialId:string; version:number; quote:string; start:number; end:number; page:number|null };
type BlockBase = { id:string; heading:string };
export type MiniAppBlock =
 | (BlockBase & {type:'text';text:string;citations:MiniAppCitation[]})
 | (BlockBase & {type:'mcq';prompt:string;options:string[];answerIndex:number;explanation:string;citations:MiniAppCitation[]})
 | (BlockBase & {type:'flipcard';front:string;back:string;citations:MiniAppCitation[]})
 | (BlockBase & {type:'checklist';items:string[];citations:MiniAppCitation[]})
 | (BlockBase & {type:'timer';minutes:number});
export type MiniAppDocument = {schemaVersion:1;title:string;theme:'cream'|'teal'|'purple';font:'sans'|'serif';blocks:MiniAppBlock[]};
export type MiniAppSource = {sourceId:string;materialId:string;version:number;title:string;body:string;pages:{page:number;start:number;end:number}[];pageProvenance:string};
export type MiniAppStatus = 'queued'|'running'|'succeeded'|'failed'|'cancelled'|'interrupted';
export type MiniAppJob = {id:string;studySetId:string;kind:'mini_app';status:MiniAppStatus;result:MiniAppDocument|null;errorCode:string|null;createdAt:string;updatedAt:string;attemptCount:number;inputSnapshot?:{sources:MiniAppSource[]};attempts:{status:string;number:number}[]};
export type MiniAppBuild = {appId:string;jobId:string;baseVersion:number|null;createdAt:string;savedVersion:number|null;job:MiniAppJob};
export type MiniAppVersionSummary = {appId:string;studySetId:string;version:number;baseVersion:number|null;jobId:string;title:string;createdAt:string};
export type MiniAppVersion = MiniAppVersionSummary & {definition:MiniAppDocument;sourceSnapshots:MiniAppSource[]};
export type MiniAppBuildInput = {clientRequestId:string;request:string;language:'zh-CN'|'en';theme:MiniAppDocument['theme'];font:MiniAppDocument['font'];baseVersion:number|null;sources:{materialId:string;version:number}[]};

const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(v);
const obj=(v:unknown):v is Record<string,any>=>!!v&&typeof v==='object'&&!Array.isArray(v);
const positive=(v:unknown):v is number=>Number.isInteger(v)&&Number(v)>0&&Number(v)<=2147483647;
const text=(v:unknown,max:number):v is string=>typeof v==='string'&&!/[\u0000\uD800-\uDFFF]/u.test(v)&&v.trim().length>0&&v.length<=max;
const date=(v:unknown):v is string=>typeof v==='string'&&Number.isFinite(Date.parse(v));
function fail():never{throw new AuthApiError('invalid_response','Mini App 返回的数据不完整，请重新读取。',502);}
function exact(v:Record<string,any>,keys:string[]){if(Object.keys(v).length!==keys.length||keys.some(key=>!(key in v)))fail();}
function identifier(v:string){if(!uuid(v))throw new TypeError('Invalid Mini App identifier');return v.toLowerCase();}
// PostgreSQL jsonb::text inserts one space after each colon and separator.
function persistedWhitespace(value:unknown):number{
 if(Array.isArray(value))return Math.max(0,value.length-1)+value.reduce((total,item)=>total+persistedWhitespace(item),0);
 if(obj(value)){const items=Object.values(value);return items.length+Math.max(0,items.length-1)+items.reduce<number>((total,item)=>total+persistedWhitespace(item),0);}
 return 0;
}
function sources(value:unknown):MiniAppSource[]{
 if(!Array.isArray(value)||!value.length||value.length>5)fail();
 const ids=new Set<string>(),sourceIds=new Set<string>();let bytes=0;
 for(const s of value){
  if(!obj(s)||!uuid(s.materialId)||!text(s.sourceId,64)||!/^[A-Za-z0-9_-]+$/.test(s.sourceId)||!positive(s.version)||!text(s.title,240)||!text(s.body,32768)||!Array.isArray(s.pages)||ids.has(s.materialId)||sourceIds.has(s.sourceId)||!['original_pdf','edited_material','plain_text'].includes(s.pageProvenance))fail();
  bytes+=new TextEncoder().encode(s.body).length;if(bytes>32768)fail();
  for(const p of s.pages)if(!obj(p)||!positive(p.page)||!Number.isInteger(p.start)||p.start<0||!Number.isInteger(p.end)||p.end<p.start||p.end>s.body.length)fail();
  ids.add(s.materialId);sourceIds.add(s.sourceId);
 }
 return value as MiniAppSource[];
}
export function parseMiniAppDocument(value:unknown,snapshot?:MiniAppSource[]):MiniAppDocument{
 if(!obj(value))fail();exact(value,['schemaVersion','title','theme','font','blocks']);
 if(value.schemaVersion!==1||!text(value.title,160)||!['cream','teal','purple'].includes(value.theme)||!['sans','serif'].includes(value.font)||!Array.isArray(value.blocks)||value.blocks.length<1||value.blocks.length>12||new TextEncoder().encode(JSON.stringify(value)).length+persistedWhitespace(value)>65536)fail();
 const seen=new Set<string>();let facts=0;
 for(const block of value.blocks){
  if(!obj(block)||typeof block.id!=='string'||!/^b[1-9][0-9]?$/.test(block.id)||seen.has(block.id)||!text(block.heading,120))fail();seen.add(block.id);
  const common=['id','type','heading'];
  switch(block.type){
   case 'text':exact(block,[...common,'text','citations']);if(!text(block.text,2000))fail();break;
   case 'mcq':exact(block,[...common,'prompt','options','answerIndex','explanation','citations']);if(!text(block.prompt,1000)||!Array.isArray(block.options)||block.options.length<2||block.options.length>4||block.options.some((o:unknown)=>!text(o,500))||new Set(block.options.map((option:string)=>option.trim())).size!==block.options.length||!Number.isInteger(block.answerIndex)||block.answerIndex<0||block.answerIndex>=block.options.length||!text(block.explanation,1500))fail();break;
   case 'flipcard':exact(block,[...common,'front','back','citations']);if(!text(block.front,500)||!text(block.back,1500))fail();break;
   case 'checklist':exact(block,[...common,'items','citations']);if(!Array.isArray(block.items)||!block.items.length||block.items.length>8||block.items.some((item:unknown)=>!text(item,500)))fail();break;
   case 'timer':exact(block,[...common,'minutes']);if(!positive(block.minutes)||block.minutes>120)fail();continue;
   default:fail();
  }
  facts++;
  if(!Array.isArray(block.citations)||block.citations.length<1||block.citations.length>3)fail();
  const evidence=new Set<string>();for(const c of block.citations){
   if(!obj(c))fail();exact(c,['sourceId','materialId','version','quote','start','end','page']);
   if(!text(c.sourceId,64)||!/^[A-Za-z0-9_-]+$/.test(c.sourceId)||!uuid(c.materialId)||!positive(c.version)||!text(c.quote,1200)||Array.from(c.quote.replace(/\s/gu,'')).length<12||!Number.isInteger(c.start)||c.start<0||c.start>32768||!Number.isInteger(c.end)||c.end<=c.start||c.end>32768||c.end-c.start!==c.quote.length||c.page!==null&&(!positive(c.page)||c.page>100000))fail();
   const key=`${c.sourceId}:${c.start}:${c.end}`;if(evidence.has(key))fail();evidence.add(key);
   if(snapshot){const source=snapshot.find(s=>s.sourceId===c.sourceId&&s.materialId===c.materialId&&s.version===c.version);if(!source||source.body.indexOf(c.quote)!==c.start||source.body.indexOf(c.quote,c.start+1)!==-1||source.body.slice(c.start,c.end)!==c.quote||c.end>source.body.length||c.page!==(source.pages.find(p=>p.start<=c.start&&p.end>=c.end)?.page??null)||c.page!==null&&source.pageProvenance!=='original_pdf')fail();}
  }
 }
 if(!facts)fail();return value as MiniAppDocument;
}

export function createMiniAppApi(request:ExperienceRequest,studySetId:string,appId:string){
 const set=identifier(studySetId),app=identifier(appId),root=`/v1/study/sets/${set}/apps/${app}`;
 async function call<T>(path:string,options:RequestOptions={}){throwIfAborted(options.signal);const value=await request<T>(path,options);throwIfAborted(options.signal);return value;}
 function build(value:unknown,expectedJob?:string,full=true):MiniAppBuild{
  if(!obj(value)||value.appId!==app||!uuid(value.jobId)||expectedJob&&value.jobId!==expectedJob||value.baseVersion!==null&&!positive(value.baseVersion)||value.savedVersion!==null&&!positive(value.savedVersion)||!date(value.createdAt))fail();
  const j=value.job;
  if(!obj(j)||j.id!==value.jobId||j.studySetId!==set||j.kind!=='mini_app'||!['queued','running','succeeded','failed','cancelled','interrupted'].includes(j.status)||!date(j.createdAt)||!date(j.updatedAt)||!Number.isInteger(j.attemptCount)||j.attemptCount<0||!Array.isArray(j.attempts)||j.errorCode!==null&&typeof j.errorCode!=='string')fail();
  const snapshot=j.inputSnapshot===undefined?undefined:sources(j.inputSnapshot?.sources);
  if(j.status==='succeeded'&&full){if(!j.result||!snapshot)fail();parseMiniAppDocument(j.result,snapshot);}else if(j.result!==null){if(j.status!=='succeeded')fail();parseMiniAppDocument(j.result,snapshot);}
  return value as MiniAppBuild;
 }
 function summary(value:unknown,expected?:number):MiniAppVersionSummary{
  if(!obj(value)||value.appId!==app||value.studySetId!==set||!positive(value.version)||expected!==undefined&&value.version!==expected||value.baseVersion!==null&&(!positive(value.baseVersion)||value.baseVersion>=value.version)||!uuid(value.jobId)||!text(value.title,160)||!date(value.createdAt))fail();return value as MiniAppVersionSummary;
 }
 function detail(value:unknown,expected?:number):MiniAppVersion{summary(value,expected);const v=value as Record<string,any>;const snapshot=sources(v.sourceSnapshots);const doc=parseMiniAppDocument(v.definition,snapshot);if(doc.title!==v.title)fail();return value as MiniAppVersion;}
 return {
  async builds(cursor?:string,signal?:AbortSignal){const response=await call<any>(root+'/builds'+(cursor?'?cursor='+identifier(cursor):''),{signal});if(!obj(response)||!Array.isArray(response.items)||response.nextCursor!==null&&!uuid(response.nextCursor))fail();return {items:response.items.map(v=>build(v,undefined,false)),nextCursor:response.nextCursor as string|null};},
  async build(jobId:string,signal?:AbortSignal){const target=identifier(jobId),response=await call<any>(root+'/builds/'+target,{signal});if(!obj(response))fail();return build(response.build,target);},
  async generate(input:MiniAppBuildInput,signal?:AbortSignal){if(!uuid(input.clientRequestId)||!text(input.request,2000)||!['zh-CN','en'].includes(input.language)||!['cream','teal','purple'].includes(input.theme)||!['sans','serif'].includes(input.font)||input.baseVersion!==null&&!positive(input.baseVersion)||!Array.isArray(input.sources)||input.sources.length<1||input.sources.length>5||input.sources.some(s=>!uuid(s.materialId)||!positive(s.version))||new Set(input.sources.map(s=>s.materialId)).size!==input.sources.length)throw new TypeError('Invalid Mini App build');const response=await call<any>(root+'/builds',{method:'POST',body:input,signal});if(!obj(response))fail();const value=build(response.build);if(value.baseVersion!==input.baseVersion)fail();return value;},
  async cancel(jobId:string,signal?:AbortSignal){const target=identifier(jobId);await call(`/v1/study/sets/${set}/generations/${target}/cancel`,{method:'POST',body:{},signal});return this.build(target,signal);},
  async retry(jobId:string,clientRequestId:string,signal?:AbortSignal){const target=identifier(jobId);identifier(clientRequestId);await call(`/v1/study/sets/${set}/generations/${target}/retry`,{method:'POST',body:{clientRequestId},signal});return this.build(target,signal);},
  async versions(cursor?:string,signal?:AbortSignal){if(cursor!==undefined&&!/^[1-9]\d{0,9}$/.test(cursor))throw new TypeError('Invalid Mini App cursor');const response=await call<any>(root+'/versions'+(cursor?'?cursor='+encodeURIComponent(cursor):''),{signal});if(!obj(response)||!Array.isArray(response.items)||response.nextCursor!==null&&(typeof response.nextCursor!=='string'||!/^[1-9]\d{0,9}$/.test(response.nextCursor)))fail();return {items:response.items.map(v=>summary(v)),nextCursor:response.nextCursor as string|null};},
  async version(version:number,signal?:AbortSignal){if(!positive(version))throw new TypeError('Invalid Mini App version');const response=await call<any>(root+'/versions/'+version,{signal});if(!obj(response))fail();return detail(response.version,version);},
  async save(jobId:string,signal?:AbortSignal){const target=identifier(jobId),response=await call<any>(root+'/versions',{method:'POST',body:{jobId:target},signal});if(!obj(response)||typeof response.replayed!=='boolean')fail();const value=detail(response.version);if(value.jobId!==target)fail();return value;},
 };
}
