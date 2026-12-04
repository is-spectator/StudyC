import type {Hono,MiddlewareHandler} from 'hono';
import {z} from 'zod';
import type {Db} from '../db/db.js';
import type {StudyEnv} from './auth.js';
import type {SharedRateLimiter} from '../runtime/rate-limit.js';
import {GenerationError} from '../generation/types.js';
import {readJson} from './study.js';
import {CourseClassroomService} from '../services/course-classrooms.js';
export function registerCourseMarketRoutes(app:Hono<StudyEnv>,db:Db,limits:SharedRateLimiter){
 const service=new CourseClassroomService(db),market='/v1/study/course-market',sessions='/v1/study/classroom-sessions',uuid=z.uuid();
 const guard:MiddlewareHandler<StudyEnv>=async(c,next)=>{if(/^\/v1\/study\/classroom-sessions\/[0-9a-f-]{36}\/ai-turns(?:\/[0-9a-f-]{36}(?:\/(?:apply|cancel|retry))?)?$/i.test(c.req.path)){await next();return}const collection=c.req.path===sessions,action=/\/actions$/.test(c.req.path);const methods=collection?['GET','POST']:action?['POST']:['GET'];if(!methods.includes(c.req.method))return c.json({error:{code:'method_not_allowed',message:'请求方法不支持。'}},405);if(Object.keys(c.req.query()).length)throw new GenerationError('invalid_input','这个请求不接受查询参数。');await next()};
 app.use(market,guard);app.use(market+'/*',guard);app.use(sessions,guard);app.use(sessions+'/*',guard);
 app.get(market,async c=>c.json(await service.market(c.get('userId'))));
 app.get(market+'/:courseId',async c=>c.json(await service.course(c.get('userId'),z.string().parse(c.req.param('courseId')))));
 app.get(sessions,async c=>c.json(await service.list(c.get('userId'))));
 app.post(sessions,async c=>{await limits.consume('write',c.get('userId'),120);const result=await service.start(c.get('userId'),await readJson(c,2048));return c.json(result,result.replayed?200:201)});
 app.get(sessions+'/:sessionId',async c=>c.json({session:await service.get(c.get('userId'),uuid.parse(c.req.param('sessionId')))}));
 app.post(sessions+'/:sessionId/actions',async c=>{await limits.consume('write',c.get('userId'),180);return c.json(await service.act(c.get('userId'),uuid.parse(c.req.param('sessionId')),await readJson(c,16384)))});
 app.get(sessions+'/:sessionId/actions/:clientRequestId',async c=>c.json(await service.operation(c.get('userId'),uuid.parse(c.req.param('sessionId')),uuid.parse(c.req.param('clientRequestId')))));
}
