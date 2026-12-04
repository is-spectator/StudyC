import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Db, Transaction } from '../db/db.js';
import { GenerationError } from '../generation/types.js';
import { courseIdSchema } from '../curriculum/contracts.js';
import { analyzeMaterialKnowledge, materialCourseAvailability, buildMaterialCoursePlan, MATERIAL_COURSE_RULE_VERSION } from '../curriculum/material-course.js';
import { courseContentHash } from '../teaching/segment-course-template.js';
import { requireVisibleSet } from './set-visibility.js';
import { CourseClassroomService } from './course-classrooms.js';

const uuid=z.uuid(),version=z.number().int().positive().max(2147483646);
const startSchema=z.object({clientRequestId:uuid,materialVersion:version,sourceSha256:z.string().regex(/^[a-f0-9]{64}$/),templateId:courseIdSchema,presentationPreference:z.enum(['show_first','try_first']).optional()}).strict();
const missing=()=>new GenerationError('not_found','没有找到这份资料，请确认资料仍在当前学习集中。');
const stale=()=>new GenerationError('version_conflict','资料已经更新，请刷新知识关联后再开始课程。');
type Material={id:string;version:number;body:string;title:string};
type Association={id:string;source_sha256:string;links:ReturnType<typeof analyzeMaterialKnowledge>;links_sha256:string};
/** Content coverage and learning evidence are deliberately stored separately. */
export class MaterialKnowledgeService {
 constructor(private readonly db:Db){}
 private async material(q:Transaction,user:string,set:string,id:string){
  await requireVisibleSet(q,user,set);
  const [row]=await q.query<Material>('SELECT id,version,title,body FROM study_materials WHERE id=$1 AND user_id=$2 AND study_set_id=$3 FOR SHARE',[id,user,set]);
  if(!row)throw missing();return row;
 }
 private async associate(q:Transaction,user:string,set:string,material:Material){
  const links=analyzeMaterialKnowledge(material.body),source=courseContentHash(material.body),hash=courseContentHash(links);
  await q.query(`INSERT INTO study_material_knowledge(user_id,study_set_id,material_id,material_version,source_sha256,rule_version,links,links_sha256)
   VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT(material_id,material_version,rule_version) DO NOTHING`,[user,set,material.id,material.version,source,MATERIAL_COURSE_RULE_VERSION,JSON.stringify(links),hash]);
  const [row]=await q.query<Association>('SELECT id,source_sha256,links,links_sha256 FROM study_material_knowledge WHERE material_id=$1 AND material_version=$2 AND rule_version=$3 AND user_id=$4',[material.id,material.version,MATERIAL_COURSE_RULE_VERSION,user]);
  if(!row||row.source_sha256!==source||row.links_sha256!==hash||courseContentHash(row.links)!==hash)throw new GenerationError('service_unavailable','资料的知识关联需要重新核对。');
  return row;
 }
 async read(user:string,set:string,id:string){
  uuid.parse(set);uuid.parse(id);
  return this.db.tx(async q=>{
   const material=await this.material(q,user,set,id),association=await this.associate(q,user,set,material);
   const courses=[...new Set(association.links.flatMap(link=>link.templateId?[link.templateId]:[]))].map(templateId=>{
    const availability=materialCourseAvailability(material.body,templateId);
    if(!availability.available)return{templateId,title:association.links.find(link=>link.templateId===templateId)!.title,...availability};
    try{const plan=buildMaterialCoursePlan({id:'material-00000000-0000-4000-8000-000000000001',templateId,body:material.body,options:{presentationPreference:'try_first',density:'one_action'}});return{templateId,title:plan.summary.title,available:true,reason:'把资料里的这个主题变成一节可操作的小课。实际作答会按具体目标记录。'};}
    catch{return{templateId,title:association.links.find(link=>link.templateId===templateId)!.title,available:false,reason:'这份资料还不能生成可靠的小课：请核对算式与数学范围，或补充清楚的例子。知识关联仍会保留。'};}
   });
   const sessions=await q.query<{session_id:string;material_version:number;title:string;status:'active'|'paused'|'completed'}>(`SELECT m.session_id,m.material_version,s.content_snapshot->'summary'->>'title' AS title,s.status FROM study_material_classrooms m JOIN study_classroom_sessions s ON s.id=m.session_id AND s.user_id=m.user_id
    WHERE m.user_id=$1 AND m.study_set_id=$2 AND m.material_id=$3 ORDER BY CASE WHEN s.status<>'completed' THEN 0 ELSE 1 END,m.created_at DESC,m.id DESC LIMIT 10`,[user,set,id]);
   return{materialId:id,materialVersion:material.version,sourceSha256:association.source_sha256,ruleVersion:MATERIAL_COURSE_RULE_VERSION,
    links:association.links,courses,sessions:sessions.map(s=>({sessionId:s.session_id,materialVersion:s.material_version,title:s.title,status:s.status})),
    notice:'这里只说明资料涉及哪些知识。上传、阅读或完成课程都不会直接点亮知识；只有可核验的答题表现才进入学情。'};
  },`studyc:lessons:${user}`);
 }
 async start(user:string,set:string,id:string,raw:unknown){
  uuid.parse(set);uuid.parse(id);const input=startSchema.parse(raw),hash=courseContentHash({set,id,input});
  return this.db.tx(async q=>{
   const material=await this.material(q,user,set,id),classrooms=new CourseClassroomService(this.db);
   const [old]=await q.query<{session_id:string;request_digest:string}>('SELECT session_id,request_digest FROM study_material_classrooms WHERE user_id=$1 AND client_request_id=$2',[user,input.clientRequestId]);
   if(old){if(old.request_digest!==hash)throw new GenerationError('idempotency_conflict','原开课请求的内容已经变化，请先核对原请求。');return{session:await classrooms.getInTransaction(q,user,old.session_id),replayed:true};}
   if(material.version!==input.materialVersion||courseContentHash(material.body)!==input.sourceSha256)throw stale();
   const association=await this.associate(q,user,set,material);
   if(!association.links.some(link=>link.templateId===input.templateId))throw new GenerationError('invalid_input','这个课程主题没有在资料中找到可靠依据。');
   const [profile]=await q.query<{fields:{presentationPreference:string|null;ageMonths:number|null}}>('SELECT fields FROM study_learners WHERE user_id=$1 AND confirmed',[user]);
   const options={presentationPreference:input.presentationPreference??(profile?.fields.presentationPreference==='try_first'?'try_first':'show_first') as 'show_first'|'try_first',density:profile?.fields.presentationPreference==='concise'?'compact' as const:'one_action' as const};
   const availability=materialCourseAvailability(material.body,input.templateId);
   if(!availability.available)throw new GenerationError('invalid_input',availability.reason);
   const bindingId=randomUUID();let plan;
   try{plan=buildMaterialCoursePlan({id:`material-${bindingId}`,templateId:input.templateId,body:material.body,options});}
   catch{throw new GenerationError('invalid_input','暂时不能从这份资料生成可靠的小课。请核对算式、知识范围和例子；资料关联不受影响。');}
   const result=await classrooms.startMaterialInTransaction(q,user,plan,input.clientRequestId);
   await q.query(`INSERT INTO study_material_classrooms(id,user_id,study_set_id,material_id,material_version,learner_id,association_id,source_sha256,rule_version,template_id,session_id,client_request_id,request_digest)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,[bindingId,user,set,id,material.version,result.session.learnerId,association.id,association.source_sha256,MATERIAL_COURSE_RULE_VERSION,input.templateId,result.session.id,input.clientRequestId,hash]);
   return{session:result.session,replayed:false};
  },`studyc:lessons:${user}`);
 }
}
