import test from 'node:test';
import assert from 'node:assert/strict';
import {AuthApiError} from '../auth/api.ts';
import {createMatchApi,parseMatchSession} from './experience/match-api.ts';
const set='a1111111-1111-4111-8111-111111111111',game='b2222222-2222-4222-8222-222222222222',sessionId='c3333333-3333-4333-8333-333333333333',requestId='d4444444-4444-4444-8444-444444444444';
const cardIds=['e5555555-5555-4555-8555-555555555551','e5555555-5555-4555-8555-555555555552','e5555555-5555-4555-8555-555555555553','e5555555-5555-4555-8555-555555555554'];
const created='2026-12-01T10:00:00.000Z',expires='2026-12-08T10:00:00.000Z';
const root='/v1/study/sets/'+set+'/games/'+game+'/match-sessions';
function ready(){return {id:sessionId,gameId:game,studySetId:set,gameVersion:1,title:'实际云端游戏',status:'ready',version:1,pairCount:2,matchedPairs:0,attempts:0,clicks:0,accuracyPercent:0,elapsedMs:0,createdAt:created,startedAt:null,finishedAt:null,expiresAt:expires,serverNow:created,cards:cardIds.map((id,index)=>({id,text:index<2?'同一术语':'解释 '+index})),matchedCardIds:[],selectedCardId:null,lastOutcome:null};}
function selected(){return {...ready(),status:'playing',version:2,clicks:1,startedAt:created,serverNow:'2026-12-01T10:01:00.000Z',elapsedMs:60000,selectedCardId:cardIds[0],lastOutcome:{type:'selected',cardIds:[cardIds[0]]}};}
function finished(){return {...ready(),status:'completed',version:5,clicks:4,attempts:2,matchedPairs:2,accuracyPercent:100,startedAt:created,finishedAt:'2026-12-01T10:00:04.000Z',serverNow:'2026-12-01T11:00:00.000Z',elapsedMs:4000,matchedCardIds:cardIds,lastOutcome:{type:'completed',cardIds:[cardIds[2],cardIds[3]]}};}
const invalid=error=>error instanceof AuthApiError&&error.code==='invalid_response';
test('cloud Match reads saved order, selected card and elapsed server interval without reconstructing a board',async()=>{
 const value=selected(),calls=[];const api=createMatchApi(async path=>{calls.push(path);return {session:value};},set,game);
 assert.deepEqual(await api.get(sessionId),value);assert.equal(calls[0],root+'/'+sessionId);assert.equal(value.cards[0].text,value.cards[1].text);
 assert.equal(parseMatchSession(finished(),set,game).elapsedMs,4000);
});
test('server-derived counts, timing, selection and ownership must agree before any game state is rendered',async()=>{
 for(const change of [
  value=>{value.studySetId=requestId;},value=>{value.gameId=requestId;},value=>{value.id=requestId;},
  value=>{value.accuracyPercent=100;},value=>{value.clicks=2;},value=>{value.version=3;},
  value=>{value.elapsedMs=0;},value=>{value.cards[1].id=value.cards[0].id;},
  value=>{value.selectedCardId=requestId;},value=>{value.matchedCardIds=[cardIds[0]];},
  value=>{value.lastOutcome={type:'selected',cardIds:[cardIds[1]]};},
  value=>{value.expiresAt='2026-12-09T10:00:00.000Z';},
  value=>{value.serverNow=expires;value.elapsedMs=7*86400000;},
 ]){const altered=selected();change(altered);await assert.rejects(createMatchApi(async()=>({session:altered}),set,game).get(sessionId),invalid);}
});
test('start retries preserve the original request and original game version rather than silently creating another game',async()=>{
 const input={clientRequestId:requestId,expectedGameVersion:1},calls=[];let fail=true;
 const api=createMatchApi(async(path,options)=>{calls.push({path,body:structuredClone(options.body)});if(fail)throw new AuthApiError('connection_lost','unknown response');return {session:ready(),replayed:true};},set,game);
 await assert.rejects(api.start(input),/unknown response/);fail=false;assert.equal((await api.start(input)).replayed,true);
 assert.deepEqual(calls,[{path:root,body:input},{path:root,body:input}]);
 await assert.rejects(createMatchApi(async()=>({session:ready(),replayed:false}),set,game).start({...input,expectedGameVersion:2}),invalid);
});
test('unknown clicks can be checked by their original receipt without using current version as proof',async()=>{
 const click={clientRequestId:requestId,expectedVersion:1,cardId:cardIds[0]},receipt={clientRequestId:requestId,appliedVersion:2,outcome:{type:'selected',cardIds:[cardIds[0]]}},calls=[];
 const api=createMatchApi(async(path,options)=>{calls.push({path,body:options?.body});return {session:selected(),receipt,replayed:true};},set,game);
 const applied=await api.click(sessionId,click);assert.equal(applied.session.selectedCardId,cardIds[0]);assert.equal(applied.receipt.appliedVersion,2);
 assert.deepEqual(calls[0],{path:root+'/'+sessionId+'/actions',body:click});await api.receipt(sessionId,requestId);assert.equal(calls[1].path,root+'/'+sessionId+'/actions/'+requestId);
 const absent=createMatchApi(async()=>({session:selected(),receipt:null}),set,game);assert.equal((await absent.receipt(sessionId,requestId)).receipt,null);
 for(const changed of [{...receipt,clientRequestId:sessionId},{...receipt,appliedVersion:3},{...receipt,outcome:{type:'selected',cardIds:[cardIds[1]]}}])await assert.rejects(createMatchApi(async()=>({session:selected(),receipt:changed,replayed:true}),set,game).click(sessionId,click),invalid);
});
test('replayed old receipts return latest session state and do not roll back later matches',async()=>{
 const receipt={clientRequestId:requestId,appliedVersion:2,outcome:{type:'selected',cardIds:[cardIds[0]]}};
 const response=await createMatchApi(async()=>({session:finished(),receipt,replayed:true}),set,game).click(sessionId,{clientRequestId:requestId,expectedVersion:1,cardId:cardIds[0]});
 assert.equal(response.session.status,'completed');assert.equal(response.session.matchedPairs,2);assert.equal(response.receipt.appliedVersion,2);
});
test('history has truthful loaded pagination and may resume an older session outside the loaded page',async()=>{
 const {cards:_cards,matchedCardIds:_matched,selectedCardId:_selected,lastOutcome:_last,...summary}=ready();
 const api=createMatchApi(async()=>({items:[summary],nextCursor:null,resumeSessionId:requestId}),set,game);assert.equal((await api.list()).resumeSessionId,requestId);
 await assert.rejects(createMatchApi(async()=>({items:[summary,summary],nextCursor:null,resumeSessionId:null}),set,game).list(),invalid);
 await assert.rejects(createMatchApi(async()=>({items:[summary],nextCursor:requestId,resumeSessionId:null}),set,game).list(),invalid);
 await assert.rejects(api.list('x&user=other'),TypeError);
});
test('aborted and failed reads do not become empty history or successful clicks',async()=>{
 for(const write of [false,true]){const controller=new AbortController();const api=createMatchApi(async()=>{controller.abort();return {session:ready(),replayed:false};},set,game);await assert.rejects(write?api.start({clientRequestId:requestId,expectedGameVersion:1},controller.signal):api.get(sessionId,controller.signal),error=>error.name==='AbortError');}
 const failure=new AuthApiError('version_conflict','Another tab updated this session',409);await assert.rejects(createMatchApi(async()=>{throw failure;},set,game).click(sessionId,{clientRequestId:requestId,expectedVersion:1,cardId:cardIds[0]}),error=>error===failure);
 await assert.rejects(createMatchApi(async()=>{throw new AuthApiError('connection_lost','offline');},set,game).list(),/offline/);
});
