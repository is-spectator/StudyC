import type {Context,Hono} from 'hono';
import {z} from 'zod';
import type {Db} from '../db/db.js';
import type {StudyEnv} from './auth.js';
import type {SharedRateLimiter} from '../runtime/rate-limit.js';
import {GenerationError} from '../generation/types.js';
import {MatchSessionService} from '../services/match-sessions.js';
import {readJson} from './study.js';
const uuid=z.uuid().transform(value=>value.toLowerCase());
function query(c:Context<StudyEnv>){if(Object.values(c.req.queries()).some(value=>value.length!==1))throw new GenerationError('invalid_input','查询参数不能重复。');return c.req.query();}
function noQuery(c:Context<StudyEnv>){if(Object.keys(c.req.query()).length)throw new GenerationError('invalid_input','这个请求不接受查询参数。');}
export function registerMatchSessionRoutes(app:Hono<StudyEnv>,db:Db,limits:SharedRateLimiter){
 const service=new MatchSessionService(db),root='/v1/study/sets/:setId/games/:gameId/match-sessions';
 const ids=(c:Context<StudyEnv>)=>[c.get('userId'),uuid.parse(c.req.param('setId')),uuid.parse(c.req.param('gameId'))]as const;
 const session=(c:Context<StudyEnv>)=>uuid.parse(c.req.param('sessionId'));
 const body=async(c:Context<StudyEnv>)=>{noQuery(c);await limits.consume('write',c.get('userId'),120);return readJson(c,16384);};
 app.get(root,async c=>c.json(await service.list(...ids(c),query(c))));
 app.post(root,async c=>{const result=await service.start(...ids(c),await body(c));return c.json(result,result.replayed?200:201);});
 app.get(root+'/:sessionId',async c=>{noQuery(c);return c.json({session:await service.get(...ids(c),session(c))});});
 app.post(root+'/:sessionId/actions',async c=>c.json(await service.action(...ids(c),session(c),await body(c))));
 app.get(root+'/:sessionId/actions/:requestId',async c=>{noQuery(c);return c.json(await service.actionReceipt(...ids(c),session(c),uuid.parse(c.req.param('requestId'))));});
}
