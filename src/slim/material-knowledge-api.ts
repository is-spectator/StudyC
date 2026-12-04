import {AuthApiError,throwIfAborted,type RequestOptions} from '../auth/api.ts';
import {captureStorageSession} from '../lib/account-storage.ts';
import {isClassroomId,isMarketCourseId,parseClassroomSession,type MarketCourseId,type ClassroomSession} from './course-market-api.ts';
export interface MaterialKnowledgeLink {knowledgeId:string;title:string;reason:string;quotes:{start:number;end:number;text:string}[];templateId:MarketCourseId|null}
export interface MaterialKnowledge {materialId:string;materialVersion:number;sourceSha256:string;ruleVersion:'ks-004.material.v1';links:MaterialKnowledgeLink[];courses:{templateId:MarketCourseId;title:string;available:boolean;reason:string}[];sessions:{sessionId:string;materialVersion:number;title:string;status:'active'|'paused'|'completed'}[];notice:string}
export interface MaterialCourseStart {clientRequestId:string;materialVersion:number;sourceSha256:string;templateId:MarketCourseId;presentationPreference?:'show_first'|'try_first'}
type Request=<T>(path:string,options?:RequestOptions)=>Promise<T>;
const object=(v:unknown):v is Record<string,any>=>!!v&&typeof v==='object'&&!Array.isArray(v);
const text=(v:unknown):v is string=>typeof v==='string'&&v.length>0&&v.length<=3000;
const count=(v:unknown):v is number=>Number.isSafeInteger(v)&&Number(v)>0&&Number(v)<2147483647;
const sha=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const ids=new Set(['math-1a-u01-02','math-1a-u01-04','math-1a-u01-05','math-1a-u03-01','math-1a-u03-02','math-2a-u01-04','studyc-count-segments']);
const invalid=():never=>{throw new AuthApiError('invalid_response','资料知识关联暂时无法核对，请重新读取。');};
export function parseMaterialKnowledge(v:unknown,materialId:string,body?:string):MaterialKnowledge {
 if(!object(v)||v.materialId!==materialId||!count(v.materialVersion)||!sha(v.sourceSha256)||v.ruleVersion!=='ks-004.material.v1'||!text(v.notice)||!Array.isArray(v.links)||v.links.length>7||!Array.isArray(v.courses)||v.courses.length>4||!Array.isArray(v.sessions)||v.sessions.length>10)return invalid();
 const seen=new Set();for(const link of v.links){if(!object(link)||!ids.has(link.knowledgeId)||seen.has(link.knowledgeId)||!text(link.title)||!text(link.reason)||!(link.templateId===null||isMarketCourseId(link.templateId))||!Array.isArray(link.quotes)||!link.quotes.length||link.quotes.length>3)return invalid();seen.add(link.knowledgeId);
  for(const quote of link.quotes)if(!object(quote)||!Number.isSafeInteger(quote.start)||quote.start<0||!count(quote.end)||quote.end<=quote.start||!text(quote.text)||quote.text.length!==quote.end-quote.start||body!==undefined&&body.slice(quote.start,quote.end)!==quote.text)return invalid();
 }
 const courses=new Set();for(const course of v.courses){if(!object(course)||!isMarketCourseId(course.templateId)||courses.has(course.templateId)||!v.links.some((l:MaterialKnowledgeLink)=>l.templateId===course.templateId)||!text(course.title)||!text(course.reason)||typeof course.available!=='boolean')return invalid();courses.add(course.templateId);}
 const sessions=new Set();for(const session of v.sessions){if(!object(session)||!isClassroomId(session.sessionId)||sessions.has(session.sessionId)||!count(session.materialVersion)||session.materialVersion>v.materialVersion||!text(session.title)||!['active','paused','completed'].includes(session.status))return invalid();sessions.add(session.sessionId);}
 return structuredClone(v) as MaterialKnowledge;
}
export function validMaterialCourseStart(v:unknown):v is MaterialCourseStart{return object(v)&&Object.keys(v).every(k=>['clientRequestId','materialVersion','sourceSha256','templateId','presentationPreference'].includes(k))&&isClassroomId(v.clientRequestId)&&count(v.materialVersion)&&sha(v.sourceSha256)&&isMarketCourseId(v.templateId)&&(v.presentationPreference===undefined||['try_first','show_first'].includes(v.presentationPreference));}
export function createMaterialKnowledgeApi(request:Request,setId:string,materialId:string){
 if(!isClassroomId(setId)||!isClassroomId(materialId))throw new AuthApiError('invalid_request','资料链接无效。');
 const root=`/v1/study/sets/${setId}/materials/${materialId}/knowledge`;
 return{
  async load(body:string,signal?:AbortSignal){const current=captureStorageSession();throwIfAborted(signal);const data=await request<unknown>(root,{signal});throwIfAborted(signal);if(!current())throw new DOMException('Account changed','AbortError');return parseMaterialKnowledge(data,materialId,body);},
  async start(input:MaterialCourseStart,signal?:AbortSignal):Promise<{session:ClassroomSession;replayed:boolean}>{if(!validMaterialCourseStart(input))throw new AuthApiError('invalid_request','开课请求无效。');const current=captureStorageSession();throwIfAborted(signal);const data=await request<unknown>(root+'/courses',{method:'POST',body:input,signal});throwIfAborted(signal);if(!current())throw new DOMException('Account changed','AbortError');if(!object(data)||typeof data.replayed!=='boolean')return invalid();const session=parseClassroomSession(data.session);if(!session.courseId.startsWith('material-'))return invalid();return{session,replayed:data.replayed};}
 };
}

/** Authentication revalidation can discard a successful POST response. Keep its
 * original request ID unless the server definitely rejected the business input. */
export function materialStartDefinitelyRejected(error:unknown):boolean {
 return error instanceof AuthApiError && [400,403,404,409,413,422].includes(error.status) && ['invalid_input','invalid_request','not_found','version_conflict','idempotency_conflict','payload_too_large','forbidden'].includes(error.code);
}
