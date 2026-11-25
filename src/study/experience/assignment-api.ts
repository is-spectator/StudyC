import { AuthApiError, throwIfAborted, type RequestOptions } from '../../auth/api.ts';
import type { ExperienceRequest } from './api.ts';
import type { MiniAppCitation, MiniAppSource, MiniAppStatus } from './mini-app-api.ts';
export type RubricItem={id:string;description:string;maxPoints:number};
export type AssignmentGrade={schemaVersion:1;items:{id:string;score:number;feedback:string;submissionEvidence:{quote:string;start:number;end:number};citations:MiniAppCitation[]}[];totalScore:number;maxScore:number;summary:string};
export type AssignmentSubmissionSummary={id:string;assignmentId:string;studySetId:string;assignmentVersion:number;title:string;submittedAt:string;jobId:string;status:MiniAppStatus;errorCode:string|null;attemptCount:number;maxScore:number;totalScore:number|null};
export type AssignmentSubmission=AssignmentSubmissionSummary&{body:string;rubric:RubricItem[];sourceSnapshots:MiniAppSource[];job:{id:string;studySetId:string;kind:'assignment_grade';status:MiniAppStatus;errorCode:string|null;attemptCount:number;result:AssignmentGrade|null;inputSnapshot?:{sources:MiniAppSource[];config:{submission:string;rubric:RubricItem[]}}}};
export type AssignmentSubmitInput={clientRequestId:string;expectedVersion:number;language:'zh-CN'|'en';rubric:RubricItem[];sources:{materialId:string;version:number}[]};
const uuid=(value:unknown):value is string=>typeof value==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
const object=(value:unknown):value is Record<string,any>=>!!value&&typeof value==='object'&&!Array.isArray(value);
const integer=(value:unknown,min=0,max=2147483647):value is number=>Number.isInteger(value)&&Number(value)>=min&&Number(value)<=max;
const text=(value:unknown,max:number):value is string=>typeof value==='string'&&!!value.trim()&&value.length<=max&&!/[\u0000\uD800-\uDFFF]/u.test(value);
const statuses=['queued','running','succeeded','failed','cancelled','interrupted'];
function fail():never{throw new AuthApiError('invalid_response','作业批改返回的数据不完整，请重新读取。',502);}
function id(value:string){if(!uuid(value))throw new TypeError('Invalid assignment identifier');return value.toLowerCase();}
function exact(value:Record<string,any>,keys:string[]){if(Object.keys(value).length!==keys.length||keys.some(key=>!(key in value)))fail();}
function spacing(value:unknown):number{if(Array.isArray(value))return Math.max(0,value.length-1)+value.reduce((total,item)=>total+spacing(item),0);if(object(value)){const items=Object.values(value);return items.length+Math.max(0,items.length-1)+items.reduce<number>((total,item)=>total+spacing(item),0);}return 0;}
function rubric(value:unknown):RubricItem[]{
 if(!Array.isArray(value)||value.length<1||value.length>10||new TextEncoder().encode(JSON.stringify(value)).length>16384)fail();
 const ids=new Set<string>();let sum=0;
 for(const item of value){if(!object(item))fail();exact(item,['id','description','maxPoints']);if(typeof item.id!=='string'||!/^[a-z][a-z0-9_-]{0,31}$/.test(item.id)||ids.has(item.id)||!text(item.description,500)||!integer(item.maxPoints,1,100))fail();ids.add(item.id);sum+=item.maxPoints;}
 if(sum>1000)fail();return value as RubricItem[];
}
function sources(value:unknown):MiniAppSource[]{
 if(!Array.isArray(value)||value.length<1||value.length>5)fail();const ids=new Set<string>(),sourceIds=new Set<string>();let bytes=0;
 for(const source of value){if(!object(source)||!uuid(source.materialId)||!text(source.sourceId,64)||!/^[A-Za-z0-9_-]+$/.test(source.sourceId)||!integer(source.version,1)||!text(source.title,240)||!text(source.body,32768)||!Array.isArray(source.pages)||!['original_pdf','edited_material','plain_text'].includes(source.pageProvenance)||source.pageProvenance!=='original_pdf'&&source.pages.length!==0||ids.has(source.materialId)||sourceIds.has(source.sourceId))fail();for(const [index,page] of source.pages.entries())if(!object(page)||!integer(page.page,1)||!integer(page.start)||!integer(page.end,page.start,source.body.length)||index>0&&(page.page<=source.pages[index-1].page||page.start<source.pages[index-1].end))fail();bytes+=new TextEncoder().encode(source.body).length;ids.add(source.materialId);sourceIds.add(source.sourceId);}
 if(bytes>32768)fail();return value as MiniAppSource[];
}
export function parseAssignmentGrade(value:unknown,body:string,criteria:RubricItem[],references:MiniAppSource[]):AssignmentGrade{
 if(!object(value))fail();exact(value,['schemaVersion','items','totalScore','maxScore','summary']);
 if(value.schemaVersion!==1||!Array.isArray(value.items)||value.items.length!==criteria.length||!text(value.summary,2000)||new TextEncoder().encode(JSON.stringify(value)).length+spacing(value)>65536)fail();let total=0,max=0;
 for(const [index,item] of value.items.entries()){
  if(!object(item))fail();exact(item,['id','score','feedback','submissionEvidence','citations']);const criterion=criteria[index]!;
  if(item.id!==criterion.id||!integer(item.score,0,criterion.maxPoints)||!text(item.feedback,2000)||!object(item.submissionEvidence)||!Array.isArray(item.citations)||item.citations.length>3)fail();
  const evidence=item.submissionEvidence;exact(evidence,['quote','start','end']);if(!text(evidence.quote,1200)||!integer(evidence.start)||!integer(evidence.end,evidence.start+1,body.length)||body.indexOf(evidence.quote)!==evidence.start||evidence.end-evidence.start!==evidence.quote.length||body.slice(evidence.start,evidence.end)!==evidence.quote)fail();
  const seen=new Set<string>();for(const citation of item.citations){
   if(!object(citation))fail();exact(citation,['sourceId','materialId','version','quote','start','end','page']);const source=references.find(source=>source.sourceId===citation.sourceId&&source.materialId===citation.materialId&&source.version===citation.version);
   const key=`${citation.sourceId}:${citation.start}:${citation.end}`;
   if(!source||!text(citation.quote,1200)||Array.from(citation.quote.replace(/\s/gu,'')).length<12||!integer(citation.start)||!integer(citation.end,citation.start+1,source.body.length)||citation.end-citation.start!==citation.quote.length||source.body.indexOf(citation.quote)!==citation.start||source.body.indexOf(citation.quote,citation.start+1)!==-1||citation.page!==(source.pages.find(page=>page.start<=citation.start&&page.end>=citation.end)?.page??null)||citation.page!==null&&source.pageProvenance!=='original_pdf'||seen.has(key))fail();seen.add(key);
  }
  total+=item.score;max+=criterion.maxPoints;
 }
 if(value.totalScore!==total||value.maxScore!==max)fail();return value as AssignmentGrade;
}
export function createAssignmentApi(request:ExperienceRequest,studySetId:string,assignmentId:string){
 const set=id(studySetId),assignment=id(assignmentId),root=`/v1/study/sets/${set}/assignments/${assignment}/submissions`;
 async function call<T>(path:string,options:RequestOptions={}){throwIfAborted(options.signal);const result=await request<T>(path,options);throwIfAborted(options.signal);return result;}
 function summary(value:unknown,expected?:string):AssignmentSubmissionSummary{
  if(!object(value)||!uuid(value.id)||expected&&value.id!==expected||value.assignmentId!==assignment||value.studySetId!==set||!integer(value.assignmentVersion,1)||typeof value.title!=='string'||!value.title.trim()||Array.from(value.title).length>160||typeof value.submittedAt!=='string'||!Number.isFinite(Date.parse(value.submittedAt))||!uuid(value.jobId)||!statuses.includes(value.status)||value.errorCode!==null&&typeof value.errorCode!=='string'||!integer(value.attemptCount)||!integer(value.maxScore,1,1000)||(value.status==='succeeded'?!integer(value.totalScore,0,value.maxScore):value.totalScore!==null))fail();
  return value as AssignmentSubmissionSummary;
 }
 function detail(value:unknown,expected?:string):AssignmentSubmission{
  const item=summary(value,expected) as AssignmentSubmission;if(!text(item.body,32768)||new TextEncoder().encode(item.body).length>32768)fail();const criteria=rubric(item.rubric),references=sources(item.sourceSnapshots),job=item.job;
  if(item.maxScore!==criteria.reduce((sum,criterion)=>sum+criterion.maxPoints,0)||!object(job)||job.id!==item.jobId||job.studySetId!==set||job.kind!=='assignment_grade'||job.status!==item.status||job.errorCode!==item.errorCode||job.attemptCount!==item.attemptCount)fail();
  if(job.status==='succeeded'){const grade=parseAssignmentGrade(job.result,item.body,criteria,references);if(grade.totalScore!==item.totalScore||grade.maxScore!==item.maxScore)fail();}else if(job.result!==null)fail();
  if(job.inputSnapshot){const snapshot=job.inputSnapshot,original=rubric(snapshot.config?.rubric),originalSources=sources(snapshot.sources);if(snapshot.config?.submission!==item.body||original.length!==criteria.length||original.some((value,index)=>value.id!==criteria[index]?.id||value.description!==criteria[index]?.description||value.maxPoints!==criteria[index]?.maxPoints)||originalSources.length!==references.length||originalSources.some((value,index)=>value.sourceId!==references[index]?.sourceId||value.materialId!==references[index]?.materialId||value.version!==references[index]?.version||value.title!==references[index]?.title||value.body!==references[index]?.body))fail();}
  return item;
 }
 return {
  async list(cursor?:string,signal?:AbortSignal){const result=await call<any>(root+(cursor?'?cursor='+id(cursor):''),{signal});if(!object(result)||!Array.isArray(result.items)||result.nextCursor!==null&&!uuid(result.nextCursor))fail();return {items:result.items.map(value=>summary(value)),nextCursor:result.nextCursor as string|null};},
  async get(submissionId:string,signal?:AbortSignal){const target=id(submissionId),result=await call<any>(root+'/'+target,{signal});if(!object(result))fail();return detail(result.submission,target);},
  async submit(input:AssignmentSubmitInput,signal?:AbortSignal){if(!uuid(input.clientRequestId)||!integer(input.expectedVersion,1)||!['zh-CN','en'].includes(input.language)||!Array.isArray(input.sources)||input.sources.length<1||input.sources.length>5||input.sources.some(source=>!uuid(source.materialId)||!integer(source.version,1))||new Set(input.sources.map(source=>source.materialId)).size!==input.sources.length)throw new TypeError('Invalid assignment submission');try{rubric(input.rubric);}catch{throw new AuthApiError('invalid_input','请检查各评分项的要求、标识和满分。',400);}const result=await call<any>(root,{method:'POST',body:input,signal});if(!object(result)||typeof result.replayed!=='boolean')fail();const item=detail(result.submission);if(item.assignmentVersion!==input.expectedVersion||item.rubric.length!==input.rubric.length||item.rubric.some((value,index)=>value.id!==input.rubric[index]?.id||value.description!==input.rubric[index]?.description.trim()||value.maxPoints!==input.rubric[index]?.maxPoints)||item.sourceSnapshots.length!==input.sources.length||item.sourceSnapshots.some(value=>!input.sources.some(source=>source.materialId.toLowerCase()===value.materialId&&source.version===value.version)))fail();return item;},
  async cancel(submissionId:string,jobId:string,signal?:AbortSignal){await call(`/v1/study/sets/${set}/generations/${id(jobId)}/cancel`,{method:'POST',body:{},signal});const item=await this.get(submissionId,signal);if(item.jobId!==jobId.toLowerCase())fail();return item;},
  async retry(submissionId:string,jobId:string,clientRequestId:string,signal?:AbortSignal){id(clientRequestId);await call(`/v1/study/sets/${set}/generations/${id(jobId)}/retry`,{method:'POST',body:{clientRequestId},signal});const item=await this.get(submissionId,signal);if(item.jobId!==jobId.toLowerCase())fail();return item;},
 };
}
