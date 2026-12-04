import test from 'node:test';
import assert from 'node:assert/strict';
import { AuthApiError } from '../auth/api.ts';
import { requestWithSession } from '../auth/session-state.ts';
import { setStorageAccount } from '../lib/account-storage.ts';
import { isDefiniteStudyMutationRejection } from './pending-operation-errors.ts';
import { createKnowledgePracticeApi } from './knowledge-practice-api.ts';
import { savePendingPractice, readPendingPractice, clearPendingPractice } from './knowledge-practice-local.ts';
import { createLessonTeachingApi } from './lesson-teaching-api.ts';
import { saveTeachingOperation, readTeachingOperation, clearTeachingOperation } from './lesson-teaching-local.ts';
import { ids, time, session } from './lesson-test-fixtures.mjs';

const candidate={id:'segment-small-probe',kind:'practice',title:'小图练习',reason:'核对完整列举',knowledgeId:'studyc-count-segments',criterionIds:['enumeration.coverage'],questionIds:['G03'],notBefore:null,freshness:'fresh',estimatedMinutes:5,limitation:'尚未验证方法说明'};
const practiceInput={clientRequestId:ids.request,sourceDigest:'a'.repeat(64),candidateId:candidate.id,adultAvailability:'present'};
const practiceResult={practice:{id:ids.event,studySetId:ids.set,sessionId:ids.session,status:'started',candidate,createdAt:time,source:'learning_state'},session:session({stepCount:1,practice:{id:ids.event,title:candidate.title,reason:candidate.reason,kind:'practice',freshness:'fresh'}}),replayed:false};
const teachingInput={clientRequestId:ids.request,expectedSessionVersion:1};
const teachingResult={turn:{id:ids.event,jobId:ids.attempt,sessionId:ids.session,sessionVersion:1,stepId:'D01',status:'queued',disposition:'active',suggestsPause:false,deliveryId:null,deliveredSessionVersion:null,errorCode:null,createdAt:time,updatedAt:time},replayed:false};

for(const kind of ['practice','teaching'])test(`${kind}: a committed POST discarded by same-account revalidation retains and replays its exact request`,async()=>{
  const records=new Map();globalThis.localStorage={getItem:key=>records.get(key)??null,setItem:(key,value)=>records.set(key,value),removeItem:key=>records.delete(key),key:index=>[...records.keys()][index]??null,get length(){return records.size;}};
  setStorageAccount(ids.learner);
  try{
    const state={session:{current:{userId:ids.learner,csrfToken:'s'.repeat(43)}},epoch:{current:1},preview:{current:false},mounted:{current:true},clearIdentity(){assert.fail('same account must remain available');},reverify(){}};
    const input=kind==='practice'?practiceInput:teachingInput;
    const operation=kind==='practice'?{schema:1,kind:'recommendation',practiceId:null,input}:{schema:1,sessionId:ids.session,stepId:'D01',kind:'create',clientRequestId:input.clientRequestId,expectedSessionVersion:input.expectedSessionVersion,turnId:null};
    const save=kind==='practice'?savePendingPractice:saveTeachingOperation;
    const read=()=>kind==='practice'?readPendingPractice():readTeachingOperation(ids.session);
    const clear=kind==='practice'?clearPendingPractice:clearTeachingOperation;
    assert.equal(save(operation),true);
    const committed=new Map(),calls=[];
    const transport=async(_path,options)=>{
      calls.push(structuredClone(options.body));
      const old=committed.get(options.body.clientRequestId);
      if(old)return{...old,replayed:true};
      const result=kind==='practice'?practiceResult:teachingResult;
      committed.set(options.body.clientRequestId,result);
      // The POST has completed, but the same signed-in user's focus refresh
      // changes the authentication epoch before its response is returned.
      state.epoch.current++;
      return result;
    };
    const request=(path,options)=>requestWithSession(path,options,state,transport);
    const api=kind==='practice'?createKnowledgePracticeApi(request):createLessonTeachingApi(request,ids.set,ids.session);
    const send=()=>kind==='practice'?api.start(input):api.create(input);
    await assert.rejects(send(),error=>{
      assert.equal(error.code,'account_mismatch');assert.equal(error.status,409);
      if(isDefiniteStudyMutationRejection(error))clear(operation);
      return true;
    });
    assert.equal(committed.size,1);assert.deepEqual(read(),operation,'the original operation survives reload recovery');
    const replay=await send();if(kind==='practice')assert.equal(replay.replayed,true);else assert.equal(replay.turn.id,teachingResult.turn.id);assert.equal(committed.size,1);assert.deepEqual(calls[1],calls[0]);
    clear(operation);assert.equal(read(),null);
  }finally{setStorageAccount(null);delete globalThis.localStorage;}
});

test('only known rejection codes with matching status may discard pending mutations',()=>{
  for(const [code,status] of [['invalid_input',400],['invalid_input',422],['not_found',404],['csrf_invalid',403],['version_conflict',409],['idempotency_conflict',409],['job_conflict',409],['payload_too_large',413]])assert.equal(isDefiniteStudyMutationRejection(new AuthApiError(code,'rejected',status)),true);
  for(const [code,status] of [['account_mismatch',409],['unknown_conflict',409],['invalid_response',0],['connection_lost',0],['service_unavailable',503],['version_conflict',503],['unauthorized',401]])assert.equal(isDefiniteStudyMutationRejection(new AuthApiError(code,'uncertain',status)),false);
});
