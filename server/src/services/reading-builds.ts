import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Db, Queryable, Transaction } from '../db/db.js';
import { GenerationStore } from '../generation/store.js';
import { readArticleBody, validateReadArticleResult } from '../generation/read-article.js';
import { GenerationError } from '../generation/types.js';
import { ExperienceService } from './experiences.js';
import { requireVisibleSet } from './set-visibility.js';
const uuid=z.uuid().transform(value=>value.toLowerCase());
export const readingBuildInput=z.object({clientRequestId:uuid,language:z.enum(['zh-CN','en']),request:z.string().max(2000).refine(value=>!/[\u0000\uD800-\uDFFF]/u.test(value)),sectionCount:z.number().int().min(1).max(6),sources:z.array(z.object({materialId:uuid,version:z.number().int().min(1).max(2147483646)}).strict()).min(1).max(5).refine(items=>new Set(items.map(item=>item.materialId)).size===items.length)}).strict();
export const readingBuildQuery=z.object({cursor:uuid.optional()}).strict();
export const readingSaveInput=z.object({}).strict();
type Row={job_id:string;user_id:string;study_set_id:string;reading_id:string|null;created_at:Date};
const missing=()=>new GenerationError('not_found','没有找到这项阅读生成或保存记录。');
const invalid=()=>new GenerationError('invalid_input','文章内容或来源校验失败，请重新生成。');
async function owned(q:Queryable,user:string,set:string,job:string){const [row]=await q.query<Row>('SELECT * FROM study_reading_builds WHERE job_id=$1 AND user_id=$2 AND study_set_id=$3',[job,user,set]);if(!row)throw missing();return row;}
export class ReadingBuildService{
 constructor(private db:Db,private generations:GenerationStore){}
 private async present(q:Transaction,row:Row,detail=true){
  const job=await this.generations.getInTransaction(q,row.user_id,row.study_set_id,row.job_id);
  if(job.kind!=='read_article'||job.inputSnapshot?.promptVersion!=='read-article-v1')throw invalid();
  if(job.status==='succeeded'){try{validateReadArticleResult(job.result,job.inputSnapshot);}catch{throw invalid();}}
  const {inputSnapshot:_snapshot,...summary}=job;
  return {jobId:row.job_id,studySetId:row.study_set_id,createdAt:row.created_at.toISOString(),savedReadingId:row.reading_id,job:detail?job:{...summary,result:null}};
 }
 async create(user:string,set:string,raw:unknown){const input=readingBuildInput.parse(raw);return this.db.tx(async q=>{
  await requireVisibleSet(q,user,set);
  const {job,replayed}=await this.generations.createInTransaction(q,user,set,{clientRequestId:input.clientRequestId,kind:'read_article',sources:input.sources,config:{language:input.language,request:input.request,sectionCount:input.sectionCount}});
  let [row]=await q.query<Row>('SELECT * FROM study_reading_builds WHERE job_id=$1 AND user_id=$2 AND study_set_id=$3',[job.id,user,set]);
  if(!row)[row]=await q.query<Row>('INSERT INTO study_reading_builds(job_id,user_id,study_set_id) VALUES($1,$2,$3) RETURNING *',[job.id,user,set]);
  return {build:await this.present(q,row!),replayed};
 },'studyc:generations');}
 async list(user:string,set:string,raw:unknown={}){const input=readingBuildQuery.parse(raw);return this.db.tx(async q=>{
  await requireVisibleSet(q,user,set);if(input.cursor)await owned(q,user,set,input.cursor);
  const rows=await q.query<Row>(`SELECT * FROM study_reading_builds WHERE user_id=$1 AND study_set_id=$2 ${input.cursor?'AND (created_at,job_id)<(SELECT created_at,job_id FROM study_reading_builds WHERE job_id=$3 AND user_id=$1)':''} ORDER BY created_at DESC,job_id DESC LIMIT 21`,[user,set,...(input.cursor?[input.cursor]:[])]);
  return {items:await Promise.all(rows.slice(0,20).map(row=>this.present(q,row,false))),nextCursor:rows.length>20?rows[19]!.job_id:null};
 },'studyc:generations');}
 async get(user:string,set:string,jobId:string){uuid.parse(jobId);return this.db.tx(async q=>{await requireVisibleSet(q,user,set);return this.present(q,await owned(q,user,set,jobId));},'studyc:generations');}
 async save(user:string,set:string,jobId:string,raw:unknown){uuid.parse(jobId);readingSaveInput.parse(raw);
  // Keep creation and the job→reading link in one serialized transaction. The
  // returned Experience is fetched afterwards so ordinary reading progress is
  // preserved on every idempotent replay, including versions greater than 1.
  const saved=await this.db.tx(async q=>{
   await requireVisibleSet(q,user,set);const row=await owned(q,user,set,jobId);
   if(row.reading_id)return {id:row.reading_id,replayed:true};
   const job=await this.generations.getInTransaction(q,user,set,jobId);
   if(job.kind!=='read_article'||job.status!=='succeeded'||!job.result||!job.inputSnapshot)throw new GenerationError('job_conflict','只有生成成功的阅读文章可以保存。');
   let result;try{result=validateReadArticleResult(job.result,job.inputSnapshot);}catch{throw invalid();}
   const body=readArticleBody(result,job.inputSnapshot),sources=job.inputSnapshot.sources.map(({materialId,title,body,version})=>({materialId,title,body,version}));
   const [sizes]=await q.query<{fits:boolean}>('SELECT octet_length($1::jsonb::text)<=262144 AND octet_length($2::jsonb::text)<=1572864 AS fits',[JSON.stringify({body,position:0}),JSON.stringify(sources)]);if(!sizes?.fits||Buffer.byteLength(body)>131072)throw invalid();
   const createdId=randomUUID(),requestId=randomUUID(),digest=createHash('sha256').update(JSON.stringify({kind:'reading',jobId})).digest('hex');
   await q.query(`INSERT INTO study_experiences(id,user_id,study_set_id,kind,title,data,source_snapshots,client_request_id,creation_digest) VALUES($1,$2,$3,'reading',$4,$5::jsonb,$6::jsonb,$7,$8)`,[createdId,user,set,result.title,JSON.stringify({body,position:0}),JSON.stringify(sources),requestId,digest]);
   await q.query('UPDATE study_reading_builds SET reading_id=$2 WHERE job_id=$1 AND user_id=$3 AND study_set_id=$4',[jobId,createdId,user,set]);
   return {id:createdId,replayed:false};
  },'studyc:generations');
  const record=await new ExperienceService(this.db).get(user,saved.id);if(record.kind!=='reading'||record.studySetId!==set)throw invalid();return {record,replayed:saved.replayed};
 }
}
