import test from 'node:test';
import assert from 'node:assert/strict';
import {createFlashcardsApi} from './api.ts';
import {authApi,sessionHeaders} from '../../auth/api.ts';
const set='11111111-1111-4111-8111-111111111111',jobId='22222222-2222-4222-8222-222222222222',deckId='33333333-3333-4333-8333-333333333333';
const sample={id:jobId,studySetId:set,kind:'flashcards',status:'succeeded',savedDeckId:deckId,errorCode:null,result:{title:'保存的卡组',cards:[]}};
test('generation records use an authoritative saved output independently from loaded deck pages',async()=>{
 const seen=[],api=createFlashcardsApi(async path=>{seen.push(path);return {items:[sample],nextCursor:null};},set);
 assert.deepEqual(await api.jobs(),[sample]);assert.deepEqual(seen,[`/v1/study/sets/${set}/flashcard-decks?view=generations`]);
});
test('generation records reject missing, invalid or impossible saved output references',async()=>{
 const {savedDeckId,...missing}=sample;
 for(const record of [missing,{...sample,savedDeckId:'external-link'},{...sample,status:'running'},{...sample,studySetId:deckId},{...sample,kind:'quiz'}]){
  const api=createFlashcardsApi(async()=>({items:[record],nextCursor:null}),set);
  await assert.rejects(api.jobs(),{code:'invalid_response'});
 }
 const api=createFlashcardsApi(async()=>({items:[{...sample,savedDeckId:null}],nextCursor:null}),set);
 assert.equal((await api.jobs())[0].savedDeckId,null);
});
test('favorite and unfavorite send JSON through the authenticated transport without client-authored favorite state',async()=>{
 const cardId='44444444-4444-4444-8444-444444444444',calls=[];
 const api=createFlashcardsApi((path,options)=>authApi(path,{...options,headers:sessionHeaders({userId:set,csrfToken:'a'.repeat(43)})},async(path,init)=>{
  calls.push({path,method:init.method});
  assert.equal(init.headers.get('Content-Type'),'application/json');
  assert.equal(init.headers.get('X-PlanPlan-Expected-User'),set);
  assert.equal(init.headers.get('X-CSRF-Token'),'a'.repeat(43));
  assert.equal(init.credentials,'same-origin');
  assert.equal(init.body,'{}');
  return Response.json({cardId,deckId,favorited:init.method==='PUT',...(init.method==='PUT'?{createdAt:'2026-11-25T02:00:00.000Z'}:{})});
 }),set);
 assert.deepEqual(await api.favorite(deckId,cardId,true),{cardId,deckId,favorited:true});
 assert.deepEqual(await api.favorite(deckId,cardId,false),{cardId,deckId,favorited:false});
 assert.deepEqual(calls,[{path:`/v1/study/sets/${set}/flashcard-decks/${deckId}/cards/${cardId}/favorite`,method:'PUT'},{path:`/v1/study/sets/${set}/flashcard-decks/${deckId}/cards/${cardId}/favorite`,method:'DELETE'}]);
});
