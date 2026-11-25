import type {Context,Hono} from 'hono';
import {z} from 'zod';
import type {Db} from '../db/db.js';
import type {GenerationStore} from '../generation/store.js';
import {GenerationError} from '../generation/types.js';
import type {SharedRateLimiter} from '../runtime/rate-limit.js';
import {AssignmentSubmissionService} from '../services/assignment-submissions.js';
import type {StudyEnv} from './auth.js';
import {readJson} from './study.js';
const uuid=z.uuid().transform(value=>value.toLowerCase());
function query(c:Context<StudyEnv>){if(Object.values(c.req.queries()).some(value=>value.length!==1))throw new GenerationError('invalid_input','查询参数不能重复。');return c.req.query();}
function noQuery(c:Context<StudyEnv>){if(Object.keys(c.req.query()).length)throw new GenerationError('invalid_input','这个请求不接受查询参数。');}
export function registerAssignmentSubmissionRoutes(app:Hono<StudyEnv>,db:Db,generations:GenerationStore|undefined,limits:SharedRateLimiter){
  const service=generations?new AssignmentSubmissionService(db,generations):undefined;
  const available=()=>{if(!service)throw new GenerationError('service_unavailable','作业评分服务暂时不可用。');return service;};
  const ids=(c:Context<StudyEnv>)=>[c.get('userId'),uuid.parse(c.req.param('setId')),uuid.parse(c.req.param('assignmentId'))]as const;
  const root='/v1/study/sets/:setId/assignments/:assignmentId/submissions';
  app.get(root,async c=>c.json(await available().list(...ids(c),query(c))));
  app.post(root,async c=>{noQuery(c);await limits.consume('write',c.get('userId'),120);const result=await available().create(...ids(c),await readJson(c,32768));return c.json(result,result.replayed?200:202);});
  app.get(root+'/:submissionId',async c=>{noQuery(c);return c.json({submission:await available().get(...ids(c),uuid.parse(c.req.param('submissionId')))});});
}
