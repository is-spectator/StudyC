import { AuthApiError, throwIfAborted, type RequestOptions } from '../../auth/api.ts';
export const experienceKinds=['highlight','reading','audio','video','assignment','recording','tutor','plugin','game','app','profile'] as const;
export type ExperienceKind=typeof experienceKinds[number];
export type ExperienceSource={materialId:string;title:string;body:string;version:number};
export type Experience={id:string;studySetId:string|null;kind:ExperienceKind;title:string;data:Record<string,any>;sources:ExperienceSource[];version:number;createdAt:string;updatedAt:string;archivedAt:string|null};
export type ExperienceInput={clientRequestId:string;studySetId?:string|null;kind:ExperienceKind;title:string;sourceMaterialIds?:string[];data:Record<string,unknown>};
export type ExperienceEdit={version:number;title?:string;data?:Record<string,unknown>};
export type ExperienceRequest=<T>(path:string,options?:RequestOptions)=>Promise<T>;
export type MaterialVersionSummary={version:number;title:string;recordedAt:string;isBaseline:boolean};
export type MaterialVersion=MaterialVersionSummary&{materialId:string;studySetId:string;body:string};
export type RestoredMaterial={id:string;studySetId:string;title:string;body:string;format:'plain_text';version:number;createdAt:string;updatedAt:string};
const uuid=(value:unknown):value is string=>typeof value==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
const object=(value:unknown):value is Record<string,any>=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const text=(value:unknown,maxBytes=1572864):value is string=>typeof value==='string'&&!/[\u0000\uD800-\uDFFF]/u.test(value)&&new TextEncoder().encode(value).byteLength<=maxBytes;
const integer=(value:unknown,min=0,max=2147483647):value is number=>Number.isInteger(value)&&Number(value)>=min&&Number(value)<=max;
const timestamp=(value:unknown):value is string=>typeof value==='string'&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)&&Number.isFinite(Date.parse(value));
function failure():never {throw new AuthApiError('invalid_response','学习记录返回的数据格式不正确，请重新读取。',502);}
const validateId=(id:string)=>{if(!uuid(id))throw new TypeError('Invalid learning record identifier');return id.toLowerCase();};
function keys(data:Record<string,any>,required:string[],optional:string[]=[]){if(required.some(key=>!(key in data))||Object.keys(data).some(key=>!required.includes(key)&&!optional.includes(key)))failure();}
function data(kind:ExperienceKind,value:unknown,sources:ExperienceSource[]):Record<string,any>{
 if(!object(value))failure();
 const language=()=>{if(!['zh-CN','en'].includes(value.language))failure();};
 switch(kind){
  case 'highlight':keys(value,['materialId','start','end','quote','color','note']);if(!uuid(value.materialId)||!integer(value.start,0,1048576)||!integer(value.end,1,1048576)||value.end<=value.start||!text(value.quote,8192)||!value.quote.length||!text(value.note,8192)||!['yellow','green','blue','pink'].includes(value.color)||sources.length!==1||sources[0]!.materialId!==value.materialId||sources[0]!.body.slice(value.start,value.end)!==value.quote)failure();break;
  case 'reading':keys(value,['body','position']);if(!sources.length||!text(value.body,131072)||!value.body.trim()||!integer(value.position,0,value.body.length))failure();break;
  case 'audio':keys(value,['status','format','language','speed']);language();if(value.status!=='pending_configuration'||!['summary','lecture','podcast','story'].includes(value.format)||typeof value.speed!=='number'||!Number.isFinite(value.speed)||value.speed<.5||value.speed>2)failure();break;
  case 'video':keys(value,['status','style','durationSeconds','language']);language();if(value.status!=='pending_configuration'||!['animated','slides'].includes(value.style)||!integer(value.durationSeconds,30,600))failure();break;
  case 'assignment':keys(value,['status','rubric','submission']);if(value.status!=='draft'||!text(value.rubric,32768)||!text(value.submission,131072))failure();break;
  case 'recording':keys(value,['status','notes','consent']);if(value.status!=='pending_configuration'||!text(value.notes,65536)||typeof value.consent!=='boolean')failure();break;
  case 'tutor':keys(value,['mode','goal','notes','threadId']);if(!['guided','quiz','explain'].includes(value.mode)||!text(value.goal,8192)||!text(value.notes,65536)||value.threadId!==null&&!uuid(value.threadId))failure();break;
  case 'plugin':keys(value,['instructions','enabled']);if(!text(value.instructions,32768)||!value.instructions.length||typeof value.enabled!=='boolean')failure();break;
  case 'game':keys(value,['mode','pairs']);if(value.mode!=='matching'||!Array.isArray(value.pairs)||value.pairs.length<2||value.pairs.length>40)failure();for(const pair of value.pairs){if(!object(pair))failure();keys(pair,['term','definition']);if(!text(pair.term,2000)||!pair.term.length||!text(pair.definition,4000)||!pair.definition.length)failure();}break;
  case 'app':keys(value,['template','description']);if(!['flashcards','quiz','notes','timer','matching','reading'].includes(value.template)||!text(value.description,8192))failure();break;
  case 'profile':keys(value,['displayName','avatar','theme'],['username','bio']);if(!text(value.displayName,320)||!value.displayName.trim()||Array.from(value.displayName).length>80||!['c','mascot'].includes(value.avatar)||!['system','light','dark'].includes(value.theme)||value.username!==undefined&&(!text(value.username,320)||Array.from(value.username).length>80)||value.bio!==undefined&&!text(value.bio,8192))failure();break;
 }
 return value;
}
export function parseExperience(value:unknown,expected?:{id?:string;kind?:ExperienceKind;studySetId?:string}):Experience{
 if(!object(value)||!uuid(value.id)||value.studySetId!==null&&!uuid(value.studySetId)||!experienceKinds.includes(value.kind)||!text(value.title,640)||!value.title.trim()||Array.from(value.title).length>160||!integer(value.version,1)||!timestamp(value.createdAt)||!timestamp(value.updatedAt)||!Array.isArray(value.sources)||value.sources.length>5||value.archivedAt!==null&&!timestamp(value.archivedAt))failure();
 if(expected?.id&&value.id!==expected.id||expected?.kind&&value.kind!==expected.kind||expected?.studySetId&&value.studySetId!==expected.studySetId)failure();
 const seen=new Set<string>();for(const source of value.sources){if(!object(source)||!uuid(source.materialId)||!text(source.title,480)||!text(source.body,1048576)||!integer(source.version,1)||seen.has(source.materialId))failure();seen.add(source.materialId);}
 if(value.sources.length&&value.studySetId===null)failure();
 data(value.kind,value.data,value.sources);
 return value as Experience;
}
function transport(request:ExperienceRequest){return async<T>(path:string,options:RequestOptions={})=>{throwIfAborted(options.signal);const response=await request<T>(path,options);throwIfAborted(options.signal);return response;};}
export function createExperienceApi(request:ExperienceRequest){
 const call=transport(request),root='/v1/study/experiences';
 return {
  async list(input:{kind?:ExperienceKind;studySetId?:string;cursor?:string;archived?:boolean}={},signal?:AbortSignal){const params=new URLSearchParams();if(input.archived)params.set('archived','1');if(input.kind){if(!experienceKinds.includes(input.kind))throw new TypeError('Invalid learning record kind');params.set('kind',input.kind);}if(input.studySetId)params.set('setId',validateId(input.studySetId));if(input.cursor)params.set('cursor',validateId(input.cursor));const response=await call<unknown>(root+(params.size?'?'+params:''),{signal});if(!object(response)||!Array.isArray(response.items)||response.nextCursor!==null&&!uuid(response.nextCursor))failure();return {items:response.items.map((value:unknown)=>{const record=parseExperience(value,{kind:input.kind,studySetId:input.studySetId?.toLowerCase()});if((input.archived===true)!==!!record.archivedAt)failure();return record;}),nextCursor:response.nextCursor as string|null};},
  async get(id:string,signal?:AbortSignal){const target=validateId(id),response=await call<unknown>(root+'/'+target,{signal});if(!object(response))failure();return parseExperience(response.record,{id:target});},
  async create(input:ExperienceInput,signal?:AbortSignal){const response=await call<unknown>(root,{method:'POST',body:input,signal});if(!object(response)||typeof response.replayed!=='boolean')failure();return parseExperience(response.record,{kind:input.kind,...(input.studySetId?{studySetId:input.studySetId.toLowerCase()}:{})});},
  async archive(id:string,input:{version:number},signal?:AbortSignal){const target=validateId(id),response=await call<unknown>(root+'/'+target,{method:'DELETE',body:input,signal});if(!object(response))failure();const record=parseExperience(response.record,{id:target});if(!record.archivedAt)failure();return record;},
  async restore(id:string,input:{version:number},signal?:AbortSignal){const target=validateId(id),response=await call<unknown>(root+'/'+target+'/restore',{method:'POST',body:input,signal});if(!object(response))failure();const record=parseExperience(response.record,{id:target});if(record.archivedAt)failure();return record;},
  async update(id:string,input:ExperienceEdit,signal?:AbortSignal){const target=validateId(id),response=await call<unknown>(root+'/'+target,{method:'PATCH',body:input,signal});if(!object(response))failure();return parseExperience(response.record,{id:target});},
 };
}
function parseVersion(value:unknown):MaterialVersionSummary{if(!object(value)||!integer(value.version,1)||!text(value.title,480)||!timestamp(value.recordedAt)||typeof value.isBaseline!=='boolean')failure();return value as MaterialVersionSummary;}
export function createMaterialVersionApi(request:ExperienceRequest,studySetId:string,materialId:string){
 const set=validateId(studySetId),id=validateId(materialId),root=`/v1/study/sets/${set}/materials/${id}/versions`,call=transport(request);
 const target=(version:number)=>{if(!integer(version,1,2147483647))throw new TypeError('Invalid material version');return root+'/'+version;};
 return {
  async list(cursor?:string,signal?:AbortSignal){if(cursor!==undefined&&!/^[1-9]\d{0,9}$/.test(cursor))throw new TypeError('Invalid version cursor');const response=await call<unknown>(root+(cursor?'?cursor='+encodeURIComponent(cursor):''),{signal});if(!object(response)||!integer(response.currentVersion,1)||!Array.isArray(response.items)||response.nextCursor!==null&&(typeof response.nextCursor!=='string'||!/^[1-9]\d{0,9}$/.test(response.nextCursor)))failure();return {currentVersion:response.currentVersion,items:response.items.map(parseVersion),nextCursor:response.nextCursor as string|null};},
  async get(version:number,signal?:AbortSignal){const response=await call<unknown>(target(version),{signal});if(!object(response))failure();const result=response.historicalVersion;parseVersion(result);if(!object(result)||result.version!==version||result.materialId!==id||result.studySetId!==set||!text(result.body,1048576))failure();return result as MaterialVersion;},
  async restore(version:number,input:{clientRequestId:string;version:number},signal?:AbortSignal){const response=await call<unknown>(target(version)+'/restore',{method:'POST',body:input,signal});if(!object(response)||typeof response.replayed!=='boolean')failure();const value=response.material;if(!object(value)||value.id!==id||value.studySetId!==set||value.format!=='plain_text'||!integer(value.version,1)||!text(value.title,480)||!text(value.body,1048576)||!timestamp(value.createdAt)||!timestamp(value.updatedAt))failure();return {material:value as RestoredMaterial,replayed:response.replayed};},
 };
}
