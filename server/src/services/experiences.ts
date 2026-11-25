import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { Db, Queryable } from '../db/db.js';
import { GenerationError } from '../generation/types.js';
import { requireActiveUser } from './identity.js';
import { requireVisibleSet } from './set-visibility.js';
import { DomainError } from './errors.js';
import { StudyError } from './study-data.js';

const uuid = z.uuid().transform(value => value.toLowerCase());
const clean = z.string().refine(value => !/[\u0000\uD800-\uDFFF]/u.test(value), '文本包含不支持的字符');
const bounded = (max: number) => clean.refine(value => Buffer.byteLength(value, 'utf8') <= max, '文本超过长度限制');
const label = clean.trim().min(1).max(160);
const version = z.number().int().min(1).max(2147483646);
const language = z.enum(['zh-CN', 'en']);
export const experienceKind = z.enum(['highlight', 'reading', 'audio', 'video', 'assignment', 'recording', 'tutor', 'plugin', 'game', 'app', 'profile']);
const dataShapes = {
 highlight: z.object({ materialId: uuid, start: z.number().int().min(0).max(1048576), end: z.number().int().min(1).max(1048576), quote: bounded(8192).min(1), color: z.enum(['yellow','green','blue','pink']), note: bounded(8192).optional().default('') }).strict(),
 reading: z.object({ body: bounded(131072).optional(), position: z.number().int().min(0).max(1048576) }).strict(),
 audio: z.object({ status: z.literal('pending_configuration'), format: z.enum(['summary','lecture','podcast','story']), language, speed: z.number().min(.5).max(2) }).strict(),
 video: z.object({ status: z.literal('pending_configuration'), style: z.enum(['animated','slides']), durationSeconds: z.number().int().min(30).max(600), language }).strict(),
 assignment: z.object({ status: z.literal('draft'), rubric: bounded(32768), submission: bounded(131072) }).strict(),
 recording: z.object({ status: z.literal('pending_configuration'), notes: bounded(65536), consent: z.boolean() }).strict(),
 tutor: z.object({ mode: z.enum(['guided','quiz','explain']), goal: bounded(8192), notes: bounded(65536), threadId:uuid.nullable().optional().default(null) }).strict(),
 plugin: z.object({ instructions: bounded(32768).min(1), enabled: z.boolean() }).strict(),
 game: z.object({ mode: z.literal('matching'), pairs: z.array(z.object({ term: bounded(2000).min(1), definition: bounded(4000).min(1) }).strict()).min(2).max(40) }).strict(),
 app: z.object({ template: z.enum(['flashcards','quiz','notes','timer','matching','reading']), description: bounded(8192) }).strict(),
 profile: z.object({ displayName: clean.trim().min(1).max(80), username: clean.trim().max(80).optional(), bio: bounded(8192).optional(), avatar: z.enum(['c','mascot']), theme: z.enum(['system','light','dark']) }).strict(),
} as const;
const base = {clientRequestId:uuid,studySetId:uuid.nullable().optional().default(null),title:label,sourceMaterialIds:z.array(uuid).max(5).refine(value=>new Set(value).size===value.length,'资料不能重复').optional().default([])};
export const createExperienceInput = z.discriminatedUnion('kind', [
 z.object({...base,kind:z.literal('highlight'),data:dataShapes.highlight}).strict(),
 z.object({...base,kind:z.literal('reading'),data:dataShapes.reading}).strict(),
 z.object({...base,kind:z.literal('audio'),data:dataShapes.audio}).strict(),
 z.object({...base,kind:z.literal('video'),data:dataShapes.video}).strict(),
 z.object({...base,kind:z.literal('assignment'),data:dataShapes.assignment}).strict(),
 z.object({...base,kind:z.literal('recording'),data:dataShapes.recording}).strict(),
 z.object({...base,kind:z.literal('tutor'),data:dataShapes.tutor}).strict(),
 z.object({...base,kind:z.literal('plugin'),data:dataShapes.plugin}).strict(),
 z.object({...base,kind:z.literal('game'),data:dataShapes.game}).strict(),
 z.object({...base,kind:z.literal('app'),data:dataShapes.app}).strict(),
 z.object({...base,kind:z.literal('profile'),data:dataShapes.profile}).strict(),
]);
export const editExperienceInput = z.object({version,title:label.optional(),data:z.unknown().optional()}).strict().refine(value=>value.title!==undefined||value.data!==undefined,'请提供修改内容');
export const experienceListQuery = z.object({kind:experienceKind.optional(),setId:uuid.optional(),cursor:uuid.optional(),archived:z.literal('1').optional()}).strict();
export const materialVersionQuery = z.object({cursor:z.string().regex(/^[1-9]\d{0,9}$/).transform(Number).pipe(z.number().int().max(2147483647)).optional()}).strict();
export const experienceArchiveInput=z.object({version}).strict();
export const restoreMaterialInput = z.object({clientRequestId:uuid,version}).strict();
export type ExperienceKind=z.infer<typeof experienceKind>;
export type SourceSnapshot={materialId:string;title:string;body:string;version:number};
type Row=Record<string,any>;
const missing=()=>new DomainError('not_found','没有找到这条学习记录。');
const conflict=()=>new DomainError('version_conflict','内容已在另一处更新，请先重新读取。');
const canonical=(value:unknown):string=>Array.isArray(value)?`[${value.map(canonical).join(',')}]`:value&&typeof value==='object'?`{${Object.entries(value).sort(([a],[b])=>a.localeCompare(b)).map(([key,item])=>`${JSON.stringify(key)}:${canonical(item)}`).join(',')}}`:JSON.stringify(value);
const digest=(value:unknown)=>createHash('sha256').update(canonical(value)).digest('hex');
const timestamp=(value:Date)=>value.toISOString();
function present(row:Row){return {id:row.id,studySetId:row.study_set_id,kind:row.kind as ExperienceKind,title:row.title,data:row.data,sources:row.source_snapshots as SourceSnapshot[],version:row.version,createdAt:timestamp(row.created_at),updatedAt:timestamp(row.updated_at),archivedAt:row.archived_at?timestamp(row.archived_at):null};}
function material(row:Row){return {id:row.id,studySetId:row.study_set_id,title:row.title,body:row.body,format:'plain_text' as const,version:row.version,createdAt:timestamp(row.created_at),updatedAt:timestamp(row.updated_at)};}
function normalizedData(kind:ExperienceKind,raw:unknown,sources:SourceSnapshot[],previous?:Row){
 const parsed=dataShapes[kind].parse(raw);
 if(kind==='highlight'){
  const data=parsed as z.infer<typeof dataShapes.highlight>,source=sources[0];
  if(sources.length!==1||!source||source.materialId!==data.materialId||data.end<=data.start||data.end>source.body.length||source.body.slice(data.start,data.end)!==data.quote)throw new DomainError('invalid_input','高亮必须准确对应所选资料中的原文位置。');
 }
 if(kind==='reading'){
  if(!sources.length)throw new DomainError('invalid_input','阅读记录需要至少一份学习资料。');
  const data=parsed as z.infer<typeof dataShapes.reading>;
  const body=data.body??previous?.data.body??sources.map(source=>`# ${source.title}\n\n${source.body}`).join('\n\n');
  if(!body.trim())throw new DomainError('invalid_input','请提供阅读文本或选择一份资料。');
  if(Buffer.byteLength(body,'utf8')>131072)throw new StudyError('payload_too_large','阅读文本过长，请选择更短的资料。');
  if(data.position>body.length)throw new DomainError('invalid_input','阅读位置超出正文范围。');
  const result={...data,body};if(Buffer.byteLength(JSON.stringify(result),'utf8')>262144)throw new StudyError('payload_too_large','阅读文本过长。');return result;
 }
 if(Buffer.byteLength(JSON.stringify(parsed),'utf8')>262144)throw new StudyError('payload_too_large','这条记录超过保存长度限制。');
 return parsed;
}
async function scope(q:Queryable,user:string,set:string|null){if(set)await requireVisibleSet(q,user,set);else await requireActiveUser(q,user);}
async function owned(q:Queryable,user:string,id:string,archived=false){const [row]=await q.query<Row>('SELECT * FROM study_experiences WHERE user_id=$1 AND id=$2',[user,id]);if(!row||!archived&&row.archived_at)throw missing();await scope(q,user,row.study_set_id);return row;}
async function sourceSnapshots(q:Queryable,user:string,set:string|null,ids:string[]):Promise<SourceSnapshot[]>{
 if(ids.length&&!set)throw new DomainError('invalid_input','选择资料时必须指定所属学习集。');
 const snapshots:SourceSnapshot[]=[];
 for(const id of ids){const [row]=await q.query<Row>('SELECT id,title,body,version FROM study_materials WHERE user_id=$1 AND study_set_id=$2 AND id=$3 FOR SHARE',[user,set,id]);if(!row)throw missing();snapshots.push({materialId:row.id,title:row.title,body:row.body,version:row.version});}
 if(Buffer.byteLength(JSON.stringify(snapshots),'utf8')>1048576)throw new StudyError('payload_too_large','所选资料内容过长，请减少资料数量。');
 return snapshots;
}
async function validateThread(q:Queryable,user:string,set:string|null,kind:ExperienceKind,data:unknown){
 if(kind!=='tutor')return;const {threadId}=data as z.infer<typeof dataShapes.tutor>;if(!threadId)return;
 if(!set)throw new DomainError('invalid_input','辅导对话需要指定学习集。');
 const [thread]=await q.query('SELECT id FROM study_chat_threads WHERE user_id=$1 AND study_set_id=$2 AND id=$3 FOR SHARE',[user,set,threadId]);if(!thread)throw missing();
}
export class ExperienceService {
 constructor(private db:Db){}
 async list(user:string,raw:unknown={}){const input=experienceListQuery.parse(raw);return this.db.tx(async q=>{
  await scope(q,user,input.setId??null);const args:unknown[]=[user],where=['user_id=$1',input.archived?'archived_at IS NOT NULL':'archived_at IS NULL',`(study_set_id IS NULL OR NOT EXISTS(SELECT 1 FROM study_set_lifecycle l WHERE l.study_set_id=study_experiences.study_set_id AND l.user_id=$1 AND l.deleted_at IS NOT NULL))`];
  if(input.kind){args.push(input.kind);where.push(`kind=$${args.length}`);}if(input.setId){args.push(input.setId);where.push(`study_set_id=$${args.length}`);}
  if(input.cursor){const cursor=await owned(q,user,input.cursor,!!input.archived);if(!!cursor.archived_at!==!!input.archived||input.kind&&cursor.kind!==input.kind||input.setId&&cursor.study_set_id!==input.setId)throw new DomainError('invalid_input','分页位置不属于当前筛选。');args.push(input.cursor);where.push(`(created_at,id)<(SELECT created_at,id FROM study_experiences WHERE user_id=$1 AND id=$${args.length})`);}
  const rows=await q.query<Row>(`SELECT * FROM study_experiences WHERE ${where.join(' AND ')} ORDER BY created_at DESC,id DESC LIMIT 21`,args);
  return {items:rows.slice(0,20).map(present),nextCursor:rows.length>20?rows[19]!.id:null};
 });}
 async get(user:string,id:string){uuid.parse(id);return this.db.tx(async q=>{await requireActiveUser(q,user);return present(await owned(q,user,id));});}
 async create(user:string,raw:unknown){const input=createExperienceInput.parse(raw),hash=digest(input);return this.db.tx(async q=>{
  await scope(q,user,input.studySetId);
  const [existing]=await q.query<Row>('SELECT * FROM study_experiences WHERE user_id=$1 AND client_request_id=$2',[user,input.clientRequestId]);
  if(existing){if(existing.archived_at)throw missing();if(existing.creation_digest!==hash)throw new GenerationError('idempotency_conflict','同一次创建请求的内容已变化。');await scope(q,user,existing.study_set_id);return {record:present(existing),replayed:true};}
  const sources=await sourceSnapshots(q,user,input.studySetId,input.sourceMaterialIds),data=normalizedData(input.kind,input.data,sources);
  await validateThread(q,user,input.studySetId,input.kind,data);
  const [created]=await q.query<Row>('INSERT INTO study_experiences(user_id,study_set_id,kind,title,data,source_snapshots,client_request_id,creation_digest) VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *',[user,input.studySetId,input.kind,input.title,JSON.stringify(data),JSON.stringify(sources),input.clientRequestId,hash]);
  return {record:present(created!),replayed:false};
 },`studyc:experience:${user}`);}
 async archive(user:string,id:string,raw:unknown,restore=false){uuid.parse(id);const input=experienceArchiveInput.parse(raw);return this.db.tx(async q=>{
  const previous=await owned(q,user,id,true);if(previous.version!==input.version)throw conflict();
  if(restore?!previous.archived_at:!!previous.archived_at)return present(previous);
  const [updated]=await q.query<Row>(`UPDATE study_experiences SET archived_at=${restore?'NULL':'clock_timestamp()'},version=version+1,updated_at=clock_timestamp() WHERE user_id=$1 AND id=$2 AND version=$3 RETURNING *`,[user,id,input.version]);if(!updated)throw conflict();return present(updated);
 },`studyc:experience:${user}`);}
 async edit(user:string,id:string,raw:unknown){uuid.parse(id);const input=editExperienceInput.parse(raw);return this.db.tx(async q=>{
  const previous=await owned(q,user,id);if(previous.version!==input.version)throw conflict();
  const data=input.data===undefined?previous.data:normalizedData(previous.kind,input.data,previous.source_snapshots,previous);
  await validateThread(q,user,previous.study_set_id,previous.kind,data);
  const [updated]=await q.query<Row>('UPDATE study_experiences SET title=$3,data=$4,version=version+1,updated_at=clock_timestamp() WHERE user_id=$1 AND id=$2 AND version=$5 RETURNING *',[user,id,input.title??previous.title,JSON.stringify(data),input.version]);
  if(!updated)throw conflict();return present(updated);
 },`studyc:experience:${user}`);}
}
async function ownedMaterial(q:Queryable,user:string,set:string,id:string,lock=false){await requireVisibleSet(q,user,set);const [row]=await q.query<Row>(`SELECT * FROM study_materials WHERE user_id=$1 AND study_set_id=$2 AND id=$3${lock?' FOR UPDATE':''}`,[user,set,id]);if(!row)throw missing();return row;}
async function historical(q:Queryable,user:string,set:string,id:string,value:number){const [row]=await q.query<Row>('SELECT * FROM study_material_versions WHERE user_id=$1 AND study_set_id=$2 AND material_id=$3 AND version=$4',[user,set,id,value]);if(!row)throw missing();return row;}
const versionSummary=(row:Row)=>({version:row.version,title:row.title,recordedAt:timestamp(row.recorded_at),isBaseline:row.is_baseline});
export class MaterialVersionService {
 constructor(private db:Db){}
 async list(user:string,set:string,id:string,raw:unknown={}){const input=materialVersionQuery.parse(raw);return this.db.tx(async q=>{const current=await ownedMaterial(q,user,set,id);const rows=await q.query<Row>(`SELECT version,title,recorded_at,is_baseline FROM study_material_versions WHERE user_id=$1 AND study_set_id=$2 AND material_id=$3${input.cursor?' AND version<$4':''} ORDER BY version DESC LIMIT 51`,[user,set,id,...(input.cursor?[input.cursor]:[])]);return {currentVersion:current.version,items:rows.slice(0,50).map(versionSummary),nextCursor:rows.length>50?String(rows[49]!.version):null};});}
 async get(user:string,set:string,id:string,value:number){return this.db.tx(async q=>{await ownedMaterial(q,user,set,id);const row=await historical(q,user,set,id,value);return {...versionSummary(row),materialId:id,studySetId:set,body:row.body};});}
 async restore(user:string,set:string,id:string,value:number,raw:unknown){const input=restoreMaterialInput.parse(raw),hash=digest([set,id,value,input.version]);return this.db.tx(async q=>{
  const current=await ownedMaterial(q,user,set,id,true),[existing]=await q.query<Row>('SELECT * FROM study_material_restore_requests WHERE user_id=$1 AND client_request_id=$2',[user,input.clientRequestId]);
  if(existing){if(existing.creation_digest!==hash||existing.material_id!==id)throw new GenerationError('idempotency_conflict','这个恢复请求已用于其他版本。');const restored=await historical(q,user,set,id,existing.restored_version);return {material:material({...current,...restored,id,updated_at:restored.recorded_at}),replayed:true};}
  const target=await historical(q,user,set,id,value);if(current.version!==input.version)throw conflict();
  const [updated]=await q.query<Row>('UPDATE study_materials SET title=$4,body=$5,version=version+1,updated_at=clock_timestamp() WHERE user_id=$1 AND study_set_id=$2 AND id=$3 AND version=$6 RETURNING *',[user,set,id,target.title,target.body,input.version]);if(!updated)throw conflict();
  await q.query('INSERT INTO study_material_restore_requests(user_id,client_request_id,material_id,restored_version,creation_digest) VALUES($1,$2,$3,$4,$5)',[user,input.clientRequestId,id,updated.version,hash]);return {material:material(updated),replayed:false};
 },`studyc:experience:${user}`);}
}
