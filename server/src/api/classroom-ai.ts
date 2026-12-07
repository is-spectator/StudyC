import type {Hono,MiddlewareHandler} from 'hono';
import {z} from 'zod';
import type {Db} from '../db/db.js';
import type {StudyEnv} from './auth.js';
import type {SharedRateLimiter} from '../runtime/rate-limit.js';
import type {GenerationStore} from '../generation/store.js';
import {GenerationError} from '../generation/types.js';
import {readJson} from './study.js';
import {ClassroomAiService} from '../services/classroom-ai.js';
import { ReviewedMarketClassroomService, isReviewedClassroom } from '../services/reviewed-market-classrooms.js';
export function registerClassroomAiRoutes(app:Hono<StudyEnv>,db:Db,limits:SharedRateLimiter,store?:GenerationStore){
 const legacy=new ClassroomAiService(db,store),reviewed=new ClassroomAiService(db,store,new ReviewedMarketClassroomService(db));
 const runtime=async(user:string,id:string)=>await isReviewedClassroom(db,user,id)?reviewed:legacy;
 const root='/v1/study/classroom-sessions/:sessionId/ai-turns',uuid=z.uuid();
 const guard:MiddlewareHandler<StudyEnv>=async(c,next)=>{if(Object.keys(c.req.query()).length)throw new GenerationError('invalid_input','这个请求不接受查询参数。');const collection=c.req.path.endsWith('/ai-turns'),operation=/\/(?:apply|cancel|retry)$/.test(c.req.path);if(!(collection?['GET','POST']:operation?['POST']:['GET']).includes(c.req.method))return c.json({error:{code:'method_not_allowed',message:'请求方法不支持。'}},405);await next()};
 app.use(root,guard);app.use(root+'/*',guard);
 app.get(root,async c=>c.json(await (await runtime(c.get('userId'),uuid.parse(c.req.param('sessionId')))).list(c.get('userId'),uuid.parse(c.req.param('sessionId')))));
 app.post(root,async c=>{await limits.consume('chat',c.get('userId'),30);const result=await (await runtime(c.get('userId'),uuid.parse(c.req.param('sessionId')))).create(c.get('userId'),uuid.parse(c.req.param('sessionId')),await readJson(c,8192));return c.json(result,result.replayed?200:202)});
 app.get(root+'/:turnId',async c=>c.json(await (await runtime(c.get('userId'),uuid.parse(c.req.param('sessionId')))).get(c.get('userId'),uuid.parse(c.req.param('sessionId')),uuid.parse(c.req.param('turnId')))));
 app.post(root+'/:turnId/apply',async c=>{await limits.consume('write',c.get('userId'),120);z.object({}).strict().parse(await readJson(c,1024));return c.json(await (await runtime(c.get('userId'),uuid.parse(c.req.param('sessionId')))).apply(c.get('userId'),uuid.parse(c.req.param('sessionId')),uuid.parse(c.req.param('turnId'))))});
 app.post(root+'/:turnId/cancel',async c=>{await limits.consume('write',c.get('userId'),120);z.object({}).strict().parse(await readJson(c,1024));return c.json(await (await runtime(c.get('userId'),uuid.parse(c.req.param('sessionId')))).cancel(c.get('userId'),uuid.parse(c.req.param('sessionId')),uuid.parse(c.req.param('turnId'))))});
 app.post(root+'/:turnId/retry',async c=>{await limits.consume('chat',c.get('userId'),30);const result=await (await runtime(c.get('userId'),uuid.parse(c.req.param('sessionId')))).retry(c.get('userId'),uuid.parse(c.req.param('sessionId')),uuid.parse(c.req.param('turnId')),await readJson(c,1024));return c.json(result,result.replayed?200:202)});
}
