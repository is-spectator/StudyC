import type {Hono,Context} from 'hono';
import {z} from 'zod';
import type {Db} from '../db/db.js';
import type {StudyEnv} from './auth.js';
import type {SharedRateLimiter} from '../runtime/rate-limit.js';
import {PlanUnitService,FlashcardFavoriteService,favoriteListQuery,unitListQuery} from '../services/page-learning.js';
import {StudyInputError} from '../services/study-data.js';
import {readJson} from './study.js';
const uuid=z.uuid().transform(value=>value.toLowerCase());
function query(c:Context<StudyEnv>){if(Object.values(c.req.queries()).some(values=>values.length!==1))throw new StudyInputError('查询参数不能重复。');return c.req.query();}
const noQuery=(c:Context<StudyEnv>)=>{z.object({}).strict().parse(query(c));};
export function registerPageLearningRoutes(app:Hono<StudyEnv>,db:Db,limits:SharedRateLimiter){
 const units=new PlanUnitService(db),favorites=new FlashcardFavoriteService(db),unitRoot='/v1/study/sets/:setId/plans/:planId/units',favoriteRoot='/v1/study/sets/:setId/flashcard-decks/:deckId/cards/:cardId/favorite';
 const ids=(c:Context<StudyEnv>)=>[c.get('userId'),uuid.parse(c.req.param('setId'))]as const;
 const plan=(c:Context<StudyEnv>)=>uuid.parse(c.req.param('planId'));
 const body=async(c:Context<StudyEnv>)=>{noQuery(c);await limits.consume('write',c.get('userId'),120);return readJson(c,32768);};
 app.get(unitRoot,async c=>c.json(await units.list(...ids(c),plan(c),unitListQuery.parse(query(c)))));
 app.post(unitRoot,async c=>{const result=await units.create(...ids(c),plan(c),await body(c));return c.json(result,result.replayed?200:201);});
 app.patch(unitRoot+'/:unitId',async c=>c.json({unit:await units.edit(...ids(c),plan(c),uuid.parse(c.req.param('unitId')),await body(c))}));
 app.get('/v1/study/sets/:setId/flashcard-favorites',async c=>c.json(await favorites.list(...ids(c),favoriteListQuery.parse(query(c)))));
 const mutate=async(c:Context<StudyEnv>,desired:boolean)=>{noQuery(c);await limits.consume('write',c.get('userId'),120);if(c.req.raw.body)z.object({}).strict().parse(await readJson(c,1024));return c.json(await favorites.set(...ids(c),uuid.parse(c.req.param('deckId')),uuid.parse(c.req.param('cardId')),desired));};
 app.put(favoriteRoot,c=>mutate(c,true));app.delete(favoriteRoot,c=>mutate(c,false));
}
