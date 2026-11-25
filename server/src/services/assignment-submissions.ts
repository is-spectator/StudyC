import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { Db, Queryable, Transaction } from '../db/db.js';
import type { GenerationStore, GenerationJob } from '../generation/store.js';
import { GenerationError, MAX_SOURCES, type GenerationSnapshot, type RubricItem } from '../generation/types.js';
import { validateAssignmentGradeConfig, validateAssignmentGradeResult } from '../generation/assignment-grade.js';
import { requireVisibleSet } from './set-visibility.js';

const uuid=z.uuid().transform(value=>value.toLowerCase());
const version=z.number().int().min(1).max(2147483646);
const clean=z.string().refine(value=>!/[\u0000\uD800-\uDFFF]/u.test(value));
export const assignmentSubmissionInput=z.object({
  clientRequestId:uuid,expectedVersion:version,language:z.enum(['zh-CN','en']),
  rubric:z.array(z.object({id:z.string().regex(/^[a-z][a-z0-9_-]{0,31}$/),description:clean.trim().min(1).max(500),maxPoints:z.number().int().min(1).max(100)}).strict()).min(1).max(10)
    .refine(items=>new Set(items.map(item=>item.id)).size===items.length),
  sources:z.array(z.object({materialId:uuid,version}).strict()).min(1).max(MAX_SOURCES).refine(items=>new Set(items.map(item=>item.materialId)).size===items.length),
}).strict();
export const assignmentSubmissionQuery=z.object({cursor:uuid.optional()}).strict();
type Row=Record<string,any>;
type SubmissionSummary={id:string;assignmentId:string;studySetId:string;assignmentVersion:number;title:string;submittedAt:string;jobId:string;status:GenerationJob['status'];errorCode:string|null;attemptCount:number;maxScore:number;totalScore:number|null};
type SubmissionDetail=SubmissionSummary&{body:string;rubric:RubricItem[];sourceSnapshots:GenerationSnapshot['sources'];job:GenerationJob};
const missing=()=>new GenerationError('not_found','没有找到这份作业或正式提交。');
const invalid=()=>new GenerationError('invalid_input','提交正文、评分标准或评分结果无效。');
const canonical=(value:unknown):string=>Array.isArray(value)?`[${value.map(canonical).join(',')}]`:value&&typeof value==='object'?`{${Object.entries(value).sort(([a],[b])=>a.localeCompare(b)).map(([key,item])=>`${JSON.stringify(key)}:${canonical(item)}`).join(',')}}`:JSON.stringify(value);
const digest=(value:unknown)=>createHash('sha256').update(canonical(value)).digest('hex');
async function ownedAssignment(q:Queryable,user:string,set:string,id:string){
  await requireVisibleSet(q,user,set);
  const [record]=await q.query<Row>("SELECT * FROM study_experiences WHERE id=$1 AND user_id=$2 AND study_set_id=$3 AND kind='assignment' AND archived_at IS NULL FOR SHARE",[id,user,set]);
  if(!record)throw missing();return record;
}
async function ownedSubmission(q:Queryable,user:string,set:string,assignment:string,id:string){
  const [record]=await q.query<Row>('SELECT * FROM study_assignment_submissions WHERE id=$1 AND user_id=$2 AND study_set_id=$3 AND assignment_id=$4',[id,user,set,assignment]);
  if(!record)throw missing();return record;
}

/** A formal submission and its first real grading attempt are committed together. */
export class AssignmentSubmissionService {
  constructor(private db:Db,private generations:GenerationStore){}
  private present(q:Transaction,row:Row,detail:true):Promise<SubmissionDetail>;
  private present(q:Transaction,row:Row,detail:false):Promise<SubmissionSummary>;
  private async present(q:Transaction,row:Row,detail:boolean):Promise<SubmissionSummary|SubmissionDetail>{
    const job=await this.generations.getInTransaction(q,row.user_id,row.study_set_id,row.job_id);
    if(job.kind!=='assignment_grade'||job.inputSnapshot?.promptVersion!=='assignment-grade-v1')throw invalid();
    const config=validateAssignmentGradeConfig(job.config);
    if(config.submission!==row.body||canonical(config.rubric)!==canonical(row.rubric)||config.rubric.reduce((sum,item)=>sum+item.maxPoints,0)!==row.max_score)throw invalid();
    let totalScore:number|null=null;
    if(job.status==='succeeded'){
      if(!job.result||!job.inputSnapshot)throw invalid();
      try{const grade=validateAssignmentGradeResult(job.result,job.inputSnapshot);totalScore=grade.totalScore;}catch{throw invalid();}
    }
    const summary={id:row.id,assignmentId:row.assignment_id,studySetId:row.study_set_id,assignmentVersion:row.assignment_version,title:row.title,submittedAt:row.submitted_at.toISOString(),
      jobId:row.job_id,status:job.status,errorCode:job.errorCode,attemptCount:job.attemptCount,maxScore:row.max_score,totalScore};
    if(!detail)return summary;
    return {...summary,body:row.body,rubric:row.rubric,sourceSnapshots:job.inputSnapshot.sources,job};
  }
  async create(user:string,set:string,assignment:string,raw:unknown){
    const input=assignmentSubmissionInput.parse(raw),hash=digest({set,assignment,...input,sources:[...input.sources].sort((a,b)=>a.materialId.localeCompare(b.materialId))});
    return this.db.tx(async q=>{
      const record=await ownedAssignment(q,user,set,assignment);
      const [existing]=await q.query<Row>('SELECT * FROM study_assignment_submissions WHERE user_id=$1 AND client_request_id=$2',[user,input.clientRequestId]);
      if(existing){if(existing.creation_digest!==hash||existing.assignment_id!==assignment||existing.study_set_id!==set)throw new GenerationError('idempotency_conflict','同一次提交请求的作业或评分标准已经变化。');return {submission:await this.present(q,existing,true),replayed:true};}
      if(record.version!==input.expectedVersion)throw new GenerationError('version_conflict','作业草稿已经变化，请重新读取并确认保存后再提交。');
      const body=record.data.submission;
      let config;
      try{config=validateAssignmentGradeConfig({language:input.language,submission:body,rubric:input.rubric});}catch{throw invalid();}
      const [size]=await q.query<{fits:boolean}>('SELECT octet_length($1::jsonb::text)<=16384 AS fits',[JSON.stringify(config.rubric)]);
      if(!size?.fits)throw invalid();
      const {job}=await this.generations.createInTransaction(q,user,set,{clientRequestId:input.clientRequestId,kind:'assignment_grade',sources:input.sources,config});
      const maxScore=config.rubric.reduce((sum,item)=>sum+item.maxPoints,0);
      const [created]=await q.query<Row>('INSERT INTO study_assignment_submissions(user_id,study_set_id,assignment_id,assignment_version,title,body,rubric,max_score,job_id,client_request_id,creation_digest) VALUES($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9,$10,$11) RETURNING *',
        [user,set,assignment,record.version,record.title,body,JSON.stringify(config.rubric),maxScore,job.id,input.clientRequestId,hash]);
      return {submission:await this.present(q,created!,true),replayed:false};
    },'studyc:generations');
  }
  async list(user:string,set:string,assignment:string,raw:unknown={}){
    const input=assignmentSubmissionQuery.parse(raw);
    return this.db.tx(async q=>{
      await ownedAssignment(q,user,set,assignment);if(input.cursor)await ownedSubmission(q,user,set,assignment,input.cursor);
      const rows=await q.query<Row>(`SELECT * FROM study_assignment_submissions WHERE user_id=$1 AND study_set_id=$2 AND assignment_id=$3 ${input.cursor?'AND (submitted_at,id)<(SELECT submitted_at,id FROM study_assignment_submissions WHERE id=$4 AND user_id=$1)':''} ORDER BY submitted_at DESC,id DESC LIMIT 21`,[user,set,assignment,...(input.cursor?[input.cursor]:[])]);
      const items=[];for(const row of rows.slice(0,20))items.push(await this.present(q,row,false));
      return {items,nextCursor:rows.length>20?rows[19]!.id:null};
    },'studyc:generations');
  }
  async get(user:string,set:string,assignment:string,id:string){
    return this.db.tx(async q=>{await ownedAssignment(q,user,set,assignment);return this.present(q,await ownedSubmission(q,user,set,assignment,id),true);},'studyc:generations');
  }
}
