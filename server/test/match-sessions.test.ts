import {randomUUID} from 'node:crypto';
import {beforeAll,afterAll,beforeEach,describe,it,expect} from 'vitest';
import type {Db} from '../src/db/db.js';
import {openTestDb} from './database.js';
import {ExperienceService} from '../src/services/experiences.js';
import {createStudySet} from '../src/services/study-data.js';
import {MatchSessionService,MATCH_SESSION_TTL_MS} from '../src/services/match-sessions.js';
import {createApp} from '../src/api/app.js';
const pairs=[{term:'同一术语',definition:'第一条解释'},{term:'同一术语',definition:'第二条解释'}];
describe('owned durable Match sessions and server action receipts',()=>{
 let db:Db,service:MatchSessionService,experience:ExperienceService,user:string,bob:string,set:string,other:string,game:string,now:number;
 beforeAll(async()=>{db=await openTestDb();},30000);afterAll(async()=>{await db?.close();});
 beforeEach(async()=>{const users=await db.query<{id:string}>('INSERT INTO users(id) VALUES(DEFAULT),(DEFAULT) RETURNING id');user=users[0]!.id;bob=users[1]!.id;set=(await createStudySet(db,user,{clientRequestId:randomUUID(),title:'游戏集'})).studySet.id;other=(await createStudySet(db,user,{clientRequestId:randomUUID(),title:'另一个集'})).studySet.id;experience=new ExperienceService(db);game=(await experience.create(user,{clientRequestId:randomUUID(),studySetId:set,kind:'game',title:'保存的游戏',data:{mode:'matching',pairs}})).record.id;now=Date.parse('2026-12-01T10:00:00.000Z');service=new MatchSessionService(db,{now:()=>new Date(now)});});
 const start=()=>service.start(user,set,game,{clientRequestId:randomUUID(),expectedGameVersion:1});
 const click=(session:any,cardId:string,key=randomUUID())=>service.action(user,set,game,session.id,{clientRequestId:key,expectedVersion:session.version,cardId});
 async function deck(id:string){return (await db.query<{deck:any[]}>('SELECT deck FROM study_match_sessions WHERE id=$1',[id]))[0]!.deck;}
 it('starts once under concurrent identical intents and keeps the shuffled board on replay/read',async()=>{
  const input={clientRequestId:randomUUID(),expectedGameVersion:1},values=await Promise.all([service.start(user,set,game,input),service.start(user,set,game,input)]),first:any=values[0]!.session;
  expect(values[0]!.replayed).not.toBe(values[1]!.replayed);expect(values[1]!.session.id).toBe(first.id);expect(first.cards).toHaveLength(4);expect(new Set(first.cards.map((card:any)=>card.id)).size).toBe(4);expect(first.cards[0]).not.toHaveProperty('pairIndex');
  expect((await service.get(user,set,game,first.id) as any).cards).toEqual(first.cards);expect(first).toMatchObject({status:'ready',clicks:0,attempts:0,elapsedMs:0,gameVersion:1});
  await experience.edit(user,game,{version:1,title:'新的游戏',data:{mode:'matching',pairs:[...pairs,{term:'第三',definition:'第三解释'}]}});
  expect((await service.start(user,set,game,input)).session.id).toBe(first.id);expect((await service.get(user,set,game,first.id)).pairCount).toBe(2);expect((await service.start(user,set,game,{clientRequestId:randomUUID(),expectedGameVersion:2})).session.pairCount).toBe(3);
  await expect(service.start(user,set,game,{clientRequestId:input.clientRequestId,expectedGameVersion:2})).rejects.toMatchObject({code:'idempotency_conflict'});
 });
 it('saves a first click and resumes with server time that includes time away',async()=>{
  const session:any=(await start()).session,cards=await deck(session.id),first=await click(session,cards[0].id);now+=60000;
  const resumed:any=await new MatchSessionService(db,{now:()=>new Date(now)}).get(user,set,game,session.id);
  expect(resumed).toMatchObject({selectedCardId:cards[0].id,clicks:1,attempts:0,version:2,elapsedMs:60000,status:'playing'});expect(resumed.cards).toEqual(session.cards);
  expect((await service.list(user,set,game)).resumeSessionId).toBe(session.id);
  expect(first.receipt.outcome.type).toBe('selected');
 });
 it('deduplicates unknown first-click responses and returns current state with the original receipt',async()=>{
  const session:any=(await start()).session,cards=await deck(session.id),key=randomUUID(),input={clientRequestId:key,expectedVersion:1,cardId:cards[0].id};
  const responses=await Promise.all([service.action(user,set,game,session.id,input),service.action(user,set,game,session.id,input)]);
  expect(responses.map(row=>row.session.clicks)).toEqual([1,1]);expect(responses.filter(row=>row.replayed)).toHaveLength(1);
  const second=cards.find(card=>card.pairIndex===cards[0].pairIndex&&card.id!==cards[0].id);const advanced=await click(responses[0]!.session,second.id);
  const replay=await service.action(user,set,game,session.id,input);expect(replay.session.version).toBe(advanced.session.version);expect(replay.receipt.appliedVersion).toBe(2);
  expect((await service.actionReceipt(user,set,game,session.id,key)).receipt).toEqual(replay.receipt);
  expect((await service.actionReceipt(user,set,game,session.id,randomUUID())).receipt).toBeNull();
  await expect(service.action(user,set,game,session.id,{...input,cardId:cards[1].id})).rejects.toMatchObject({code:'idempotency_conflict'});
 });
 it('matches saved pair identities despite repeated terms and computes completed statistics on the server',async()=>{
  let session:any=(await start()).session;const cards=await deck(session.id),term0=cards.find(card=>card.pairIndex===0&&card.side==='term'),term1=cards.find(card=>card.pairIndex===1&&card.side==='term');
  session=(await click(session,term0.id)).session;session=(await click(session,term1.id)).session;
  expect(session).toMatchObject({attempts:1,matchedPairs:0,clicks:2,selectedCardId:null,lastOutcome:{type:'incorrect'}});
  for(const index of [0,1]){const pair=cards.filter(card=>card.pairIndex===index);now+=1000;session=(await click(session,pair[0].id)).session;now+=1000;session=(await click(session,pair[1].id)).session;}
  expect(session).toMatchObject({status:'completed',matchedPairs:2,attempts:3,clicks:6,accuracyPercent:67,elapsedMs:4000,version:7});expect(session.matchedCardIds).toHaveLength(4);
  now+=100000;expect((await service.get(user,set,game,session.id)).elapsedMs).toBe(4000);expect((await service.list(user,set,game)).resumeSessionId).toBeNull();
  await expect(click(session,cards[0].id)).rejects.toMatchObject({code:'job_conflict'});
  const again:any=(await start()).session;expect(again.id).not.toBe(session.id);expect(again).toMatchObject({clicks:0,matchedPairs:0,status:'ready'});expect((await service.list(user,set,game)).items).toHaveLength(2);
 });
 it('rejects stale, duplicate-selected, nonexistent and already matched card actions without changing state',async()=>{
  const first:any=(await start()).session,cards=await deck(first.id),a=cards[0],b=cards.find(card=>card.pairIndex===a.pairIndex&&card.id!==a.id);let current:any=(await click(first,a.id)).session;
  await expect(click(first,b.id)).rejects.toMatchObject({code:'version_conflict'});await expect(click(current,a.id)).rejects.toMatchObject({code:'invalid_input'});await expect(click(current,randomUUID())).rejects.toMatchObject({code:'invalid_input'});
  expect((await service.get(user,set,game,first.id)).clicks).toBe(1);current=(await click(current,b.id)).session;await expect(click(current,a.id)).rejects.toMatchObject({code:'invalid_input'});
  await expect(service.action(user,set,game,first.id,{clientRequestId:randomUUID(),expectedVersion:current.version,cardId:cards[2].id,score:100,elapsedMs:0})).rejects.toThrow();
 });
 it('serializes competing tabs and expires uncompleted games without deleting their history or receipts',async()=>{
  const session:any=(await start()).session,cards=await deck(session.id),results=await Promise.allSettled([click(session,cards[0].id),click(session,cards[1].id)]);
  expect(results.filter(row=>row.status==='fulfilled')).toHaveLength(1);const value:any=(results.find(row=>row.status==='fulfilled') as PromiseFulfilledResult<any>).value;
  now+=MATCH_SESSION_TTL_MS+1000;const expired:any=await service.get(user,set,game,session.id);expect(expired.status).toBe('expired');expect(expired.elapsedMs).toBe(MATCH_SESSION_TTL_MS);
  await expect(click(expired,cards.find(card=>card.id!==expired.selectedCardId).id)).rejects.toMatchObject({code:'job_conflict'});expect((await service.list(user,set,game)).resumeSessionId).toBeNull();
  expect((await service.actionReceipt(user,set,game,session.id,value.receipt.clientRequestId)).receipt).not.toBeNull();expect((await service.list(user,set,game)).items[0]!.status).toBe('expired');
 });
 it('isolates accounts, sets and active parents and retains old sessions across archive/restore',async()=>{
  const session:any=(await start()).session;await expect(service.get(bob,set,game,session.id)).rejects.toMatchObject({code:'not_found'});await expect(service.get(user,other,game,session.id)).rejects.toMatchObject({code:'not_found'});await expect(service.list(user,set,game,{cursor:randomUUID()})).rejects.toMatchObject({code:'not_found'});
  const archived=await experience.archive(user,game,{version:1});await expect(service.get(user,set,game,session.id)).rejects.toMatchObject({code:'not_found'});await experience.archive(user,game,{version:archived.version},true);expect((await service.get(user,set,game,session.id)).gameVersion).toBe(1);
  await db.query('INSERT INTO study_set_lifecycle(study_set_id,user_id,version,deleted_at) VALUES($1,$2,1,now())',[set,user]);await expect(service.get(user,set,game,session.id)).rejects.toMatchObject({code:'not_found'});await db.query('DELETE FROM study_set_lifecycle WHERE study_set_id=$1',[set]);
  await db.query('UPDATE users SET deleted_at=now() WHERE id=$1',[user]);await expect(service.get(user,set,game,session.id)).rejects.toMatchObject({code:'unauthorized'});await db.query('DELETE FROM users WHERE id=$1',[user]);expect(await db.query('SELECT id FROM study_match_sessions WHERE id=$1',[session.id])).toEqual([]);
 });
 it('persists immutable initial decks and receipts and rejects malformed direct deck inserts',async()=>{
  const session:any=(await start()).session,original=await deck(session.id),input={clientRequestId:randomUUID(),expectedVersion:1,cardId:original[0].id};await service.action(user,set,game,session.id,input);
  await expect(db.query("UPDATE study_match_sessions SET deck='[]'::jsonb WHERE id=$1",[session.id])).rejects.toThrow(/immutable/);await expect(db.query("UPDATE study_match_actions SET outcome='{}'::jsonb WHERE client_request_id=$1",[input.clientRequestId])).rejects.toThrow(/immutable/);
  for(const change of [(card:any)=>{card.pairIndex=null;card.text=null;},(card:any)=>{delete card.side;},(card:any)=>{card.id=null;},(card:any)=>{card.pairIndex=99;},(card:any)=>{card.text='伪造内容';},(card:any)=>{card.extra='unknown';}]){
   const altered=structuredClone(original);change(altered[0]);await expect(db.query('INSERT INTO study_match_sessions(user_id,study_set_id,game_id,game_version,title,pairs,deck,pair_count,client_request_id,creation_digest,created_at,expires_at) SELECT user_id,study_set_id,game_id,game_version,title,pairs,$2::jsonb,pair_count,$3,creation_digest,created_at,expires_at FROM study_match_sessions WHERE id=$1',[session.id,JSON.stringify(altered),randomUUID()])).rejects.toThrow();
  }
 });
 it('pages only owned session summaries and reports the latest resumable session independently',async()=>{
  for(let index=0;index<22;index++){now++;await start();}const first=await service.list(user,set,game);expect(first.items).toHaveLength(20);expect(first.items[0]).not.toHaveProperty('cards');const second=await service.list(user,set,game,{cursor:first.nextCursor});expect(second.items).toHaveLength(2);expect(new Set([...first.items,...second.items].map(row=>row.id)).size).toBe(22);expect(first.resumeSessionId).toBe(first.items[0]!.id);
 });
 it('guards shared Cookie/CSRF/expected-account and only permits the exact Match HTTP methods',async()=>{
  const csrf='m'.repeat(43),headers={cookie:'__Host-planplan-session='+user,origin:'https://study.clyna.ai','X-PlanPlan-Expected-User':user,'X-CSRF-Token':csrf,'content-type':'application/json'};
  const sessionFetch:typeof fetch=async(_url,init)=>{const id=(new Headers(init?.headers).get('cookie')??'').split('=')[1];return id===user?Response.json({userId:user,csrfToken:csrf}):new Response('{}',{status:401});};
  const app=createApp(db,{releaseId:'match-test',rateLimitSecret:new Uint8Array(32).fill(4),sessionFetch}),root='/v1/study/sets/'+set+'/games/'+game+'/match-sessions';
  expect((await app.request(root)).status).toBe(401);expect((await app.request(root,{method:'POST',headers:{...headers,'X-CSRF-Token':'bad'},body:'{}'})).status).toBe(403);
  const created=await app.request(root,{method:'POST',headers,body:JSON.stringify({clientRequestId:randomUUID(),expectedGameVersion:1})});expect(created.status).toBe(201);expect(created.headers.get('cache-control')).toBe('private, no-store');const body:any=await created.json();expect((await app.request(root+'/'+body.session.id,{method:'PATCH',headers,body:'{}'})).status).toBe(405);
  expect((await app.request(root+'?cursor=x&cursor=y',{headers})).status).toBe(400);expect((await app.request(root+'/'+body.session.id+'/actions/'+randomUUID(),{headers})).status).toBe(200);
 });
});
