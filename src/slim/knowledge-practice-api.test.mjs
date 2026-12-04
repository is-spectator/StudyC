import test from 'node:test';
import assert from 'node:assert/strict';
import { createKnowledgePracticeApi, parseKnowledgePracticeList, parseKnowledgePracticeResult, parsePracticeCandidate } from './knowledge-practice-api.ts';
import { clearPendingPractice, readPendingPractice, savePendingPractice } from './knowledge-practice-local.ts';
import { setStorageAccount } from '../lib/account-storage.ts';
import { AuthApiError } from '../auth/api.ts';
import { ids,time,session } from './lesson-test-fixtures.mjs';

const hash='a'.repeat(64);
const candidate=(overrides={})=>({id:'segment-small-probe',kind:'practice',title:'换一张小图试一试',reason:'保留已有的端点表现，继续观察完整列举。',knowledgeId:'studyc-count-segments',criterionIds:['enumeration.coverage'],questionIds:['G03'],notBefore:null,freshness:'fresh',estimatedMinutes:5,limitation:'方法说明还需要另外验证。',...overrides});
const list=()=>({availability:'ready',sourceDigest:hash,reason:'根据孩子已经留下的答题记录安排。',adultRequired:true,recommendations:[candidate()],items:[]});
const practice=(overrides={})=>({id:ids.event,studySetId:ids.set,sessionId:ids.session,status:'started',candidate:candidate(),createdAt:time,source:'learning_state',...overrides});
const result=()=>({practice:practice(),session:session({stepCount:1,practice:{id:ids.event,title:candidate().title,reason:candidate().reason,kind:'practice',freshness:'fresh'}}),replayed:false});
const start={clientRequestId:ids.request,sourceDigest:hash,candidateId:candidate().id,adultAvailability:'present'};
const pending={schema:1,kind:'recommendation',practiceId:null,input:start};

test('knowledge recommendations retain scoped targets, due times and honest seen-task labeling',()=>{
  const raw=list();raw.recommendations.push(candidate({id:'segment-later-review',kind:'review',questionIds:['R02'],notBefore:'2026-12-05T10:00:00.000Z'}));
  assert.deepEqual(parseKnowledgePracticeList(raw),raw);
  assert.equal(parseKnowledgePracticeList({...list(),availability:'needs_profile',sourceDigest:null,recommendations:[]}).availability,'needs_profile');
  assert.equal(parseKnowledgePracticeResult(result()).session.practice.id,ids.event);
  assert.equal(parsePracticeCandidate(candidate({freshness:'seen'})).freshness,'seen');
});
test('malformed scope, unknown question, leaked answer and duplicated recommendations fail closed',()=>{
  for(const raw of [candidate({knowledgeId:'other-child'}),candidate({questionIds:['future']}),candidate({questionIds:['G01','G02','G03','G04']}),
    candidate({criterionIds:['segment.endpoints']}),candidate({answer:'55'}),candidate({notBefore:'tomorrow'}),candidate({id:'https://other.test'})])assert.throws(()=>parsePracticeCandidate(raw),{code:'invalid_response'});
  for(const raw of [{...list(),sourceDigest:null},{...list(),recommendations:[candidate(),candidate()]},{...list(),items:[practice(),practice()]},
    {...list(),items:[practice({status:'planned'})]},{...list(),items:[practice({sessionId:null})]}])assert.throws(()=>parseKnowledgePracticeList(raw),{code:'invalid_response'});
  for(const raw of [{...result(),practice:practice({id:ids.learner})},{...result(),practice:practice({status:'completed'})},{...result(),session:session()},
    {...result(),replayed:'yes'}])assert.throws(()=>parseKnowledgePracticeResult(raw),{code:'invalid_response'});
});
test('opening a recommendation or saved plan uses only the scoped routes and original request payload',async()=>{
  setStorageAccount(ids.learner);
  const calls=[],api=createKnowledgePracticeApi(async(path,options)=>{calls.push({path,options:structuredClone(options)});return options.method==='POST'?result():list();});
  await api.load();await api.start(start);await api.start(start);
  await api.startSaved(ids.event,{clientRequestId:ids.request,adultAvailability:'present'});
  assert.equal(calls[0].path,'/v1/study/knowledge-practices');
  assert.equal(calls[1].path,'/v1/study/knowledge-practices/start');assert.deepEqual(calls[1],calls[2]);
  assert.equal(calls[3].path,`/v1/study/knowledge-practices/${ids.event}/start`);
  const never=createKnowledgePracticeApi(async()=>assert.fail('invalid input reached transport'));
  await assert.rejects(never.start({...start,questionIds:['D01']}),{code:'invalid_request'});
  await assert.rejects(never.startSaved('other',{clientRequestId:ids.request}),{code:'invalid_request'});
  setStorageAccount(null);
});
test('aborted or changed-account responses do not open the wrong child classroom; conflicts do not auto-retry',async()=>{
  setStorageAccount(ids.learner);
  const controller=new AbortController();controller.abort();
  const never=createKnowledgePracticeApi(async()=>assert.fail('cancelled input reached transport'));
  await assert.rejects(never.load(controller.signal),{name:'AbortError'});
  let calls=0;
  const late=createKnowledgePracticeApi(async()=>{calls++;setStorageAccount(ids.course);return result();});
  await assert.rejects(late.start(start),{name:'AbortError'});assert.equal(calls,1);
  const conflict=createKnowledgePracticeApi(async()=>{calls++;throw new AuthApiError('version_conflict','学情已变化',409);});
  await assert.rejects(conflict.start(start),{status:409});assert.equal(calls,2);setStorageAccount(null);
});
test('uncertain starts persist only in their own account and exact keys survive reload recovery',()=>{
  const records=new Map();globalThis.localStorage={getItem:key=>records.get(key)??null,setItem:(key,value)=>records.set(key,value),removeItem:key=>records.delete(key),key:index=>[...records.keys()][index]??null,get length(){return records.size;}};
  setStorageAccount(ids.learner);assert.equal(savePendingPractice(pending),true);assert.deepEqual(readPendingPractice(),pending);
  clearPendingPractice({...pending,input:{...start,clientRequestId:ids.course}});assert.deepEqual(readPendingPractice(),pending);
  setStorageAccount(ids.course);assert.equal(readPendingPractice(),null);
  setStorageAccount(ids.learner);assert.deepEqual(readPendingPractice(),pending);clearPendingPractice(pending);assert.equal(readPendingPractice(),null);
  setStorageAccount(null);delete globalThis.localStorage;
});
