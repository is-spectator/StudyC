import test from 'node:test';
import assert from 'node:assert/strict';
import { createKnowledgeStatusApi, parseKnowledgeStatuses } from './knowledge-status-api.ts';
import { AuthApiError } from '../auth/api.ts';
import { captureStorageSession, setStorageAccount } from '../lib/account-storage.ts';
import standards from './knowledge-status-registry.json' with {type:'json'};

const pending = {authority:'learning_evidence',evaluation:'not_started',entries:[]};
const legacy = {knowledgeId:'math-2a-u01-04',status:'mastered',version:1,source:'parent',updatedAt:'2026-12-04T08:00:00.000Z'};
const criterion = (id, assessmentCoverage = 'available', required = true) => ({id,label:id,required,assessmentCoverage,status:'unobserved',independentSuccesses:0,incorrectCount:0});
const entry = (knowledgeId, criteria) => ({knowledgeId,status:'unknown',source:'learning_evidence',policyVersion:'ks-002.segment.v1',standardVersion:'ks-001.segment.v1',
  summary:'尚没有可判断的答题记录，未知不代表不会。',reasonCodes:['no_observation'],observedAttempts:0,independentAttempts:0,independentSuccesses:0,latestEvidenceAt:null,reviewNeeded:false,criteria});
const computed = () => ({authority:'learning_evidence',evaluation:'computed',policyVersion:'ks-002.segment.v1',entries:[
  entry('math-2a-u01-04',[criterion('segment.endpoints'),criterion('segment.interior'),criterion('segment.straight_finite','not_assessed'),criterion('segment.distinguish_lines','not_assessed')]),
  entry('studyc-count-segments',[criterion('enumeration.valid_pairs'),criterion('enumeration.coverage'),criterion('enumeration.no_duplicates','partial'),criterion('enumeration.method','not_assessed'),
    criterion('enumeration.group_counts','available',false),criterion('enumeration.total','available',false),criterion('enumeration.addition','available',false)]),
]});
const expanded = () => ({...computed(),entries:[...computed().entries,...Object.entries(standards).filter(([,standard])=>standard.standardVersion==='ks-004.curriculum.v1').map(([id,standard])=>({
  ...entry(id,standard.criteria.map(c=>criterion(c.id,c.assessmentCoverage,c.required))),standardVersion:standard.standardVersion,
}))]});

function withOneIndependentAnswer() {
  const value=computed(), point=value.entries[0];
  Object.assign(point,{status:'needs_practice',summary:'端点已经答对过，其他目标还需要验证。',reasonCodes:['coverage_incomplete'],observedAttempts:1,independentAttempts:1,independentSuccesses:1,latestEvidenceAt:'2026-12-04T08:00:00.000Z'});
  Object.assign(point.criteria[0],{status:'demonstrated',independentSuccesses:1});
  return value;
}

test('the explicit pending evidence response leaves every knowledge point unknown', () => {
  assert.deepEqual(parseKnowledgeStatuses(pending), {});
});

test('legacy parent marks and unevaluated claimed mastery cannot masquerade as learning evidence', () => {
  for (const value of [null, {}, {entries:[]}, {entries:[legacy]}, {...pending,authority:'parent'}, {...pending,evaluation:'complete'},
    {...pending,entries:null}, {...pending,entries:[legacy]}, {...pending,entries:[{...legacy,source:'learning_evidence'}]}]) {
    assert.throws(()=>parseKnowledgeStatuses(value),AuthApiError);
  }
});

test('computed states retain the evidence reason, partial targets and honest missing coverage', () => {
  const value=withOneIndependentAnswer(), parsed=parseKnowledgeStatuses(value);
  assert.deepEqual(parsed['math-2a-u01-04'],value.entries[0]);
  assert.equal(parsed['math-2a-u01-04'].status,'needs_practice');
  assert.equal(parsed['math-2a-u01-04'].criteria[0].status,'demonstrated');
  assert.equal(parsed['math-2a-u01-04'].criteria[2].assessmentCoverage,'not_assessed');
  assert.equal(parsed['studyc-count-segments'].status,'unknown');
  assert.equal(Object.keys(parsed).length,2);
});

test('registered market and material-course observations extend the map without weakening old standards', () => {
  const value=expanded(), point=value.entries.find(item=>item.knowledgeId==='math-1a-u01-05');
  Object.assign(point,{status:'needs_practice',observedAttempts:2,independentAttempts:1,independentSuccesses:1,latestEvidenceAt:'2026-12-04T10:00:00.000Z'});
  Object.assign(point.criteria[0],{status:'demonstrated',independentSuccesses:1});
  const parsed=parseKnowledgeStatuses(value);
  assert.equal(Object.keys(parsed).length,7);assert.deepEqual(parsed[point.knowledgeId],point);
  assert.equal(parsed['math-2a-u01-04'].standardVersion,'ks-001.segment.v1');
  assert.equal(parsed['math-1a-u01-05'].criteria[1].assessmentCoverage,'not_assessed');
  // A partial new projection cannot be mistaken for the complete older server response.
  for(const mutation of [v=>v.entries.pop(),v=>v.entries=v.entries.slice(2,4),v=>v.entries[2].standardVersion='ks-001.segment.v1',
    v=>v.entries[2].criteria[1].assessmentCoverage='available',v=>v.entries[2].criteria[1].required=false,
    v=>v.entries[2].knowledgeId='math-1a-u01-01']) {
    const damaged=structuredClone(value);mutation(damaged);assert.throws(()=>parseKnowledgeStatuses(damaged),AuthApiError);
  }
  const fakeMastery=structuredClone(value);Object.assign(fakeMastery.entries.find(item=>item.knowledgeId===point.knowledgeId),{status:'mastered',observedAttempts:5,independentAttempts:5,independentSuccesses:5});
  assert.throws(()=>parseKnowledgeStatuses(fakeMastery),AuthApiError);
});

test('independent supporting arithmetic can be recorded without claiming a core knowledge observation', () => {
  const value=computed(), point=value.entries[1];
  Object.assign(point,{observedAttempts:1,independentAttempts:1,latestEvidenceAt:'2026-12-04T08:00:00.000Z',reasonCodes:['supporting_only']});
  Object.assign(point.criteria.at(-1),{status:'demonstrated',independentSuccesses:1});
  const parsed=parseKnowledgeStatuses(value)[point.knowledgeId];
  assert.equal(parsed.status,'unknown');
  assert.equal(parsed.independentAttempts,1);
  assert.equal(parsed.independentSuccesses,0);
  assert.equal(parsed.criteria.at(-1).independentSuccesses,1);
});

test('incomplete, duplicated, foreign or incompatible projections fail closed', () => {
  const mutations=[
    value=>{value.entries.pop();}, value=>{value.entries[1]=value.entries[0];},
    value=>{value.entries[0].knowledgeId='math-3a-u09-02';}, value=>{value.entries[0].knowledgeId='__proto__';},
    value=>{value.policyVersion='ks-002.segment.v2';}, value=>{value.entries[0].standardVersion='ks-000';},
    value=>{value.entries[0].source='parent';}, value=>{value.entries[0].summary='';},
    value=>{value.entries[0].criteria.pop();}, value=>{value.entries[0].criteria[1]=value.entries[0].criteria[0];},
    value=>{value.entries[0].criteria[0].id='enumeration.valid_pairs';}, value=>{value.entries[0].criteria[2].required=false;},
    value=>{value.entries[0].criteria[2].assessmentCoverage='available';}, value=>{value.entries[0].reasonCodes=['same','same'];},
  ];
  for (const mutate of mutations) {const value=withOneIndependentAnswer();mutate(value);assert.throws(()=>parseKnowledgeStatuses(value),AuthApiError);}
});

test('impossible counts and claimed mastery without required goals never color the map', () => {
  const mutations=[
    point=>{point.observedAttempts=-1;}, point=>{point.observedAttempts=0.5;}, point=>{point.independentAttempts=2;},
    point=>{point.independentSuccesses=2;}, point=>{point.latestEvidenceAt=null;}, point=>{point.latestEvidenceAt='yesterday';},
    point=>{point.criteria[0].independentSuccesses=2;}, point=>{point.criteria[0].incorrectCount=2;},
    point=>{point.criteria[0].independentSuccesses=0;}, point=>{point.criteria[1].independentSuccesses=1;},
    point=>{point.status='mastered';point.observedAttempts=3;point.independentAttempts=3;point.independentSuccesses=3;},
  ];
  for (const mutate of mutations) {const value=withOneIndependentAnswer();mutate(value.entries[0]);assert.throws(()=>parseKnowledgeStatuses(value),AuthApiError);}
});

test('the public client has only an authenticated read operation, never a status writer', async () => {
  const calls=[];
  const api=createKnowledgeStatusApi(async(path,options)=>{calls.push({path,options});return pending;});
  assert.deepEqual(Object.keys(api),['load']);
  assert.deepEqual(await api.load(),{});
  assert.equal(calls[0].path,'/v1/study/knowledge-statuses');
  assert.equal(calls[0].options.method,undefined);
  assert.equal(calls[0].options.body,undefined);
});

test('cancelled reads cannot commit a late status response', async () => {
  let calls=0;
  const api=createKnowledgeStatusApi(async()=>{calls++;return pending;});
  const early=new AbortController();early.abort();
  await assert.rejects(api.load(early.signal),{name:'AbortError'});
  assert.equal(calls,0);
  const late=new AbortController();
  const cancelling=createKnowledgeStatusApi(async()=>{late.abort();return pending;});
  await assert.rejects(cancelling.load(late.signal),{name:'AbortError'});
});

test('account changes discard in-flight evidence and prevent stale-account refreshes', async () => {
  const a='11111111-1111-4111-8111-111111111111',b='22222222-2222-4222-8222-222222222222';
  setStorageAccount(a);
  const current=captureStorageSession();
  let resolve;
  let calls=0;
  const api=createKnowledgeStatusApi(async()=>{calls++;return new Promise(done=>{resolve=done;});});
  const loading=api.load(undefined,current);
  setStorageAccount(b);
  resolve(withOneIndependentAnswer());
  await assert.rejects(loading,{name:'AbortError'});
  await assert.rejects(api.load(undefined,current),{name:'AbortError'});
  assert.equal(calls,1);
  setStorageAccount(null);
});

test('failed reads stay errors rather than returning a fabricated unknown map', async () => {
  const api=createKnowledgeStatusApi(async()=>{throw new AuthApiError('unavailable','读取失败',503);});
  await assert.rejects(api.load(),error=>error.status===503);
});
