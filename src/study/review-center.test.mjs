import assert from 'node:assert/strict';
import test from 'node:test';
import { AuthApiError, authApi } from '../auth/api.ts';
import { createReviewCenterApi, parseReviewDeckPage, parseReviewSummary, reviewDeckPath } from './review-center/api.ts';

const setId='a1111111-1111-4111-8111-111111111111',deckId='b2222222-2222-4222-8222-222222222222',sessionId='c3333333-3333-4333-8333-333333333333';
const now='2026-11-25T12:00:00.000Z',future='2026-11-26T12:00:00.000Z';
const summary={enabled:true,serverNow:now,scope:'visible_account',totals:{studySetCount:2,deckCount:4,cardCount:50,newCount:20,dueCount:10,scheduledCount:20,nextDueAt:future,resumableDeckCount:1},
  recent:{windowStart:'2026-11-19T00:00:00.000Z',windowEnd:now,totalReviews:2,ratings:{again:0,hard:0,good:2,easy:0},activeDays:1,
    days:Array.from({length:7},(_,index)=>({date:`2026-11-${19+index}`,count:index===6?2:0}))}};
const deck={studySetId:setId,studySetTitle:'数学',deckId,title:'线段复习',cardCount:3,newCount:1,dueCount:1,scheduledCount:1,nextDueAt:future,lastReviewedAt:now,
  resume:{sessionId,nextIndex:1,total:3,remainingCount:2}};
const page={enabled:true,serverNow:now,items:[deck],nextCursor:'abc_DEF-123'};
const invalid=error=>error instanceof AuthApiError&&error.code==='invalid_response';
const clone=value=>structuredClone(value);

test('global totals are independently validated and never recomputed from one loaded deck page',async()=>{
  const api=createReviewCenterApi(async(path)=>path.includes('/decks?')?page:summary);
  const [global,loaded]=await Promise.all([api.summary(),api.decks({filter:'all'})]);
  assert.equal(global.totals.cardCount,50);assert.equal(loaded.items[0].cardCount,3);assert.equal(global.totals.deckCount,4);assert.equal(loaded.items.length,1);
  const off=clone(summary);off.enabled=false;assert.equal(parseReviewSummary(off).enabled,false);
});

test('summary rejects invented partitions, invalid times and inconsistent actual rating/day totals',()=>{
  for(const change of [
    value=>{value.scope='all_users';},value=>{value.serverNow='2026-99-25T12:00:00.000Z';},
    value=>{value.totals.cardCount++;},value=>{value.totals.newCount=-1;},
    value=>{value.totals.studySetCount=5;},value=>{value.totals.resumableDeckCount=5;},
    value=>{value.totals.nextDueAt=now;},value=>{value.recent.totalReviews++;},
    value=>{value.recent.ratings.good++;},value=>{value.recent.activeDays=2;},
    value=>{value.recent.days[0].date='2026-11-18';},value=>{value.recent.days.pop();},
  ]){const value=clone(summary);change(value);assert.throws(()=>parseReviewSummary(value),invalid);}
});

test('deck pages verify existing pending work, counts, unique identities and requested filter membership',()=>{
  assert.deepEqual(parseReviewDeckPage(page,'actionable'),page);
  assert.deepEqual(parseReviewDeckPage(page,'resumable'),page);
  for(const change of [
    value=>{value.items[0].deckId='../../other';},value=>{value.items.push(value.items[0]);},
    value=>{value.items[0].newCount++;},value=>{value.items[0].resume.remainingCount=3;},
    value=>{value.items[0].resume.nextIndex=3;},value=>{value.items[0].lastReviewedAt=future;},
    value=>{value.items[0].scheduledCount=0;value.items[0].cardCount=2;},
    value=>{value.nextCursor='?user=other';},
  ]){const value=clone(page);change(value);assert.throws(()=>parseReviewDeckPage(value,'all'),invalid);}
  const noResume=clone(page);noResume.items[0].resume=null;assert.throws(()=>parseReviewDeckPage(noResume,'resumable'),invalid);
  const futureOnly=clone(page);Object.assign(futureOnly.items[0],{newCount:0,dueCount:0,scheduledCount:3});assert.throws(()=>parseReviewDeckPage(futureOnly,'actionable'),invalid);
});

test('navigation uses owned server resource IDs and only resumes the exact saved SRS session',()=>{
  assert.equal(reviewDeckPath(deck),`/platform/studyset/${setId}/flashcards?flashcardDeck=${deckId}`);
  assert.equal(reviewDeckPath(deck,true),`/platform/studyset/${setId}/flashcards?flashcardDeck=${deckId}&spacedReviewSession=${sessionId}`);
  assert.throws(()=>reviewDeckPath({...deck,resume:null},true),TypeError);
  assert.throws(()=>reviewDeckPath({...deck,deckId:'bad?job=other'}),TypeError);
});

test('reads remain GET-only with cookie identity, no CSRF mutation body and no automatic review writes',async()=>{
  const calls=[];
  const fetcher=async(path,options)=>{calls.push({path,options});return Response.json(String(path).includes('/decks?')?page:summary);};
  const api=createReviewCenterApi((path,options)=>authApi(path,{...options,headers:{'X-PlanPlan-Expected-User':setId}},fetcher));
  await api.summary();await api.decks({filter:'all',limit:2,cursor:page.nextCursor});
  assert.equal(calls.length,2);assert.equal(calls[1].path,'/v1/study/review-center/decks?filter=all&limit=2&cursor=abc_DEF-123');
  for(const {options} of calls){assert.equal(options.method,'GET');assert.equal(options.credentials,'same-origin');assert.equal(options.body,undefined);assert.equal(options.headers.get('X-PlanPlan-Expected-User'),setId);}
  await assert.rejects(api.decks({filter:'other'}),TypeError);await assert.rejects(api.decks({filter:'all',cursor:'bad&limit=999'}),TypeError);assert.equal(calls.length,2);
});

test('initial and late aborted account reads do not publish results or silently retry failures',async()=>{
  let calls=0;const controller=new AbortController();controller.abort();
  const api=createReviewCenterApi(async()=>{calls++;return summary;});
  await assert.rejects(api.summary(controller.signal),error=>error.name==='AbortError');assert.equal(calls,0);
  const late=new AbortController(),lateApi=createReviewCenterApi(async()=>{late.abort();return page;});
  await assert.rejects(lateApi.decks({filter:'all'},late.signal),error=>error.name==='AbortError');
  const failApi=createReviewCenterApi(async()=>{calls++;throw new AuthApiError('connection_lost','network');});
  await assert.rejects(failApi.summary(),/network/);assert.equal(calls,1);
});
