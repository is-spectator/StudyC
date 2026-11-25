import type { Context, Hono } from 'hono';
import { z } from 'zod';
import type { Db } from '../db/db.js';
import type { StudyEnv } from './auth.js';
import type { SharedRateLimiter } from '../runtime/rate-limit.js';
import { ExperienceService, MaterialVersionService, experienceListQuery, materialVersionQuery } from '../services/experiences.js';
import { StudyInputError } from '../services/study-data.js';
import { readJson } from './study.js';
const uuid=z.uuid().transform(value=>value.toLowerCase());
const historicalVersion=z.string().regex(/^[1-9]\d{0,9}$/).transform(Number).pipe(z.number().int().max(2147483647));
const noQuery=(c:Context<StudyEnv>)=>{if(Object.keys(c.req.query()).length)throw new StudyInputError('这个请求不接受查询参数。');};
function query(c:Context<StudyEnv>){if(Object.values(c.req.queries()).some(value=>value.length!==1))throw new StudyInputError('查询参数不能重复。');return c.req.query();}
/** Register after the shared Cookie/CSRF and explicit allowed-method gates. */
export function registerExperienceRoutes(app:Hono<StudyEnv>,db:Db,limits:SharedRateLimiter){
 const service=new ExperienceService(db),history=new MaterialVersionService(db),root='/v1/study/experiences',versions='/v1/study/sets/:setId/materials/:materialId/versions';
 const uid=(c:Context<StudyEnv>)=>c.get('userId');
 const recordId=(c:Context<StudyEnv>)=>uuid.parse(c.req.param('recordId'));
 const materialIds=(c:Context<StudyEnv>)=>[uid(c),uuid.parse(c.req.param('setId')),uuid.parse(c.req.param('materialId'))] as const;
 const body=async(c:Context<StudyEnv>)=>{noQuery(c);await limits.consume('write',uid(c),120);return readJson(c,524288);};
 app.get(root,async c=>c.json(await service.list(uid(c),experienceListQuery.parse(query(c)))));
 app.post(root,async c=>{const result=await service.create(uid(c),await body(c));return c.json(result,result.replayed?200:201);});
 app.get(root+'/:recordId',async c=>{noQuery(c);return c.json({record:await service.get(uid(c),recordId(c))});});
 app.patch(root+'/:recordId',async c=>c.json({record:await service.edit(uid(c),recordId(c),await body(c))}));
 app.delete(root+'/:recordId',async c=>c.json({record:await service.archive(uid(c),recordId(c),await body(c))}));
 app.post(root+'/:recordId/restore',async c=>c.json({record:await service.archive(uid(c),recordId(c),await body(c),true)}));
 app.get(versions,async c=>c.json(await history.list(...materialIds(c),materialVersionQuery.parse(query(c)))));
 app.get(versions+'/:version',async c=>{noQuery(c);return c.json({historicalVersion:await history.get(...materialIds(c),historicalVersion.parse(c.req.param('version')))});});
 app.post(versions+'/:version/restore',async c=>{const result=await history.restore(...materialIds(c),historicalVersion.parse(c.req.param('version')),await body(c));return c.json(result);});
}
