import type { Context,Hono } from 'hono';
import { z } from 'zod';
import type { Db } from '../db/db.js';
import type { GenerationStore } from '../generation/store.js';
import { GenerationError } from '../generation/types.js';
import type { SharedRateLimiter } from '../runtime/rate-limit.js';
import { ReadingBuildService } from '../services/reading-builds.js';
import type { StudyEnv } from './auth.js';
import { readJson } from './study.js';
const uuid=z.uuid().transform(value=>value.toLowerCase());
function noQuery(c:Context<StudyEnv>){if(Object.keys(c.req.query()).length)throw new GenerationError('invalid_input','这个请求不接受查询参数。');}
export function registerReadingBuildRoutes(app:Hono<StudyEnv>,db:Db,generations:GenerationStore|undefined,limits:SharedRateLimiter){
 const service=generations?new ReadingBuildService(db,generations):undefined;
 const available=()=>{if(!service)throw new GenerationError('service_unavailable','阅读生成暂时不可用。');return service;};
 const root='/v1/study/sets/:setId/reading-builds';
 const scope=(c:Context<StudyEnv>)=>[c.get('userId'),uuid.parse(c.req.param('setId'))]as const;
 app.get(root,async c=>{if(Object.values(c.req.queries()).some(values=>values.length!==1))throw new GenerationError('invalid_input','查询参数不能重复。');return c.json(await available().list(...scope(c),c.req.query()));});
 app.post(root,async c=>{noQuery(c);await limits.consume('write',c.get('userId'),120);const result=await available().create(...scope(c),await readJson(c,16384));return c.json(result,result.replayed?200:202);});
 app.get(root+'/:jobId',async c=>{noQuery(c);return c.json({build:await available().get(...scope(c),uuid.parse(c.req.param('jobId')))});});
 app.post(root+'/:jobId/save',async c=>{noQuery(c);await limits.consume('write',c.get('userId'),120);const result=await available().save(...scope(c),uuid.parse(c.req.param('jobId')),await readJson(c,256));return c.json(result,result.replayed?200:201);});
}
