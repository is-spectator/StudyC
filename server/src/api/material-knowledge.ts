import type {Hono,MiddlewareHandler} from 'hono';
import {z} from 'zod';
import type {Db} from '../db/db.js';
import type {StudyEnv} from './auth.js';
import type {SharedRateLimiter} from '../runtime/rate-limit.js';
import {GenerationError} from '../generation/types.js';
import {readJson} from './study.js';
import {MaterialKnowledgeService} from '../services/material-knowledge.js';
export function registerMaterialKnowledgeRoutes(app:Hono<StudyEnv>,db:Db,limits:SharedRateLimiter){
 const service=new MaterialKnowledgeService(db),root='/v1/study/sets/:setId/materials/:materialId/knowledge',uuid=z.uuid();
 const guard:MiddlewareHandler<StudyEnv>=async(c,next)=>{const method=c.req.path.endsWith('/courses')?'POST':'GET';if(c.req.method!==method){c.header('Allow',method);return c.json({error:{code:'method_not_allowed',message:'请求方法不支持。'}},405);}if(Object.keys(c.req.query()).length)throw new GenerationError('invalid_input','这个请求不接受查询参数。');await next();};
 app.use(root,guard);app.use(root+'/*',guard);
 app.get(root,async c=>c.json(await service.read(c.get('userId'),uuid.parse(c.req.param('setId')),uuid.parse(c.req.param('materialId')))));
 app.post(root+'/courses',async c=>{await limits.consume('write',c.get('userId'),120);const result=await service.start(c.get('userId'),uuid.parse(c.req.param('setId')),uuid.parse(c.req.param('materialId')),await readJson(c,2048));return c.json(result,result.replayed?200:201);});
}
