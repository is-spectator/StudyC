import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { parseReviewedSession, parseReviewedResult, validReviewedDraft, validReviewedAction, createReviewedClassroomApi } from './reviewed-classroom-api.ts';
import { createCourseAiApi } from './course-ai-api.ts';
import { setStorageAccount, captureStorageSession } from '../lib/account-storage.ts';
import { sameDraft, saveReviewedDraft, restoreReviewedDraft, saveReviewedAction, readReviewedAction, clearReviewedAction, backupReviewedDraft, readReviewedBackup } from './reviewed-classroom-local.ts';
const opening=JSON.parse(readFileSync(new URL('./fixtures/reviewed-classroom-opening.json',import.meta.url),'utf8'));
const s=()=>structuredClone(opening);
const step=()=>({...s(),stepIndex:1,version:2,currentStep:{id:'fraction-garden:check',name:'check',phase:'tasks',title:opening.title,task:{id:'check',title:'起点检查',prompt:'第二次是在哪部分平均分？',kind:'reference_choice',wholePortion:{numerator:3,denominator:4},partPortion:{numerator:1,denominator:2},options:[{id:'whole',label:'整块地'},{id:'base',label:'蔬菜地'},{id:'outside',label:'未种菜'}]}}});
const action=()=>({clientRequestId:randomUUID(),expectedVersion:2,stepId:'fraction-garden:check',action:'save_draft',draftRevision:0,answer:{kind:'reference_choice',choiceId:'base'}});
const result=(input)=>({session:{...step(),version:3,draft:{revision:1,answer:input.answer}},receipt:{clientRequestId:input.clientRequestId,action:input.action,sessionVersion:3,appliedAt:opening.createdAt},replayed:false});
test('parse real server opening and current-only question without accepting hidden teacher payload',()=>{
 assert.equal(parseReviewedSession(s()).currentStep.name,'opening'); assert.equal(parseReviewedSession(step()).currentStep.task.id,'check');
 for(const mutate of [v=>v.privateContext={},v=>v.currentStep.tasks=[],v=>v.currentStep.task.hints=['secret'],v=>v.currentStep.task.correct=true,v=>v.currentStep.name='transfer',v=>v.stepIndex=4,v=>v.source.version=2,v=>v.capabilities.canNext='true',v=>v.draft.answer={kind:'reference_choice',choiceId:'unknown'}]){const v=step();mutate(v);assert.throws(()=>parseReviewedSession(v),/不完整/)}
 assert.throws(()=>parseReviewedSession(s(),randomUUID()));
});
test('all public phase shapes are distinct; geometry cannot refer outside the grid',()=>{
 const base=step(),t={...base.currentStep.task};delete t.options;
 const p={...base,stepIndex:3,currentStep:{id:'fraction-garden:practice',name:'practice',phase:'tasks',title:base.title,task:{...t,id:'practice',kind:'area_fraction',diagram:{rows:2,columns:3,indexing:'row_major',baseCells:[0,1,3,4],figures:[{id:'A',label:'图A',selectedCells:[0,1]},{id:'B',label:'图B',selectedCells:[0,1,3,4]},{id:'C',label:'图C',selectedCells:[0,1,2]}]}}}};
 assert.equal(parseReviewedSession(p).currentStep.task.diagram.columns,3);
 p.currentStep.task.diagram.figures[0].selectedCells=[9];assert.throws(()=>parseReviewedSession(p));
 const teach={...base,stepIndex:2,currentStep:{id:'fraction-garden:teaching',name:'teaching',phase:'teaching',title:base.title,teaching:{example:{wholePortion:{numerator:3,denominator:4},partPortion:{numerator:1,denominator:2}},text:['只讲当前审核内容']}}};assert.equal(parseReviewedSession(teach).currentStep.name,'teaching');
 const report={...base,stepIndex:5,currentStep:{id:'fraction-garden:report',name:'report',phase:'report',title:base.title,notice:'完成不等于掌握'}};assert.equal(parseReviewedSession(report).currentStep.name,'report');
 assert.equal(parseReviewedSession({...report,status:'completed',stepIndex:6,currentStep:null,completedAt:base.createdAt}).status,'completed');
});
test('incomplete and invalid numeric drafts survive locally but forged actions do not pass',()=>{
 for(const text of ['', '0', '2/', '001','1.5'])assert.equal(validReviewedDraft({kind:'area_fraction',figureId:null,numerator:text,denominator:''}),true);
 for(const text of ['x'.repeat(17),'\u0000'])assert.equal(validReviewedDraft({kind:'area_fraction',figureId:null,numerator:text,denominator:'6'}),false);
 const i=action();assert.equal(validReviewedAction(i),true);assert.equal(validReviewedAction({...i,correct:true}),false);assert.equal(validReviewedAction({...i,adultHelp:'none'}),false);assert.equal(validReviewedAction({...i,draftRevision:-1}),false);
});
test('command receipts match the exact request and a current or newer session, not stale UI assumptions',async()=>{
 const i=action(),r=result(i);assert.equal(parseReviewedResult(r,opening.id,i).receipt.action,'save_draft');
 for(const changed of [{clientRequestId:randomUUID()},{action:'submit'},{sessionVersion:2},{sessionVersion:4}])assert.throws(()=>parseReviewedResult({...r,receipt:{...r.receipt,...changed}},opening.id,i));
 let calls=0;const api=createReviewedClassroomApi(async(_path,o)=>{calls++;assert.deepEqual(o.body,i);return r});await api.act(opening.id,i);assert.equal(calls,1);await assert.rejects(api.act(opening.id,{...i,correct:true}));assert.equal(calls,1);
 const newer={...r,session:{...r.session,version:9}};assert.equal(parseReviewedResult(newer,opening.id,i).session.version,9);
});
test('shared AI API validates the reviewed runtime on apply while retaining request_help receipts',async()=>{
 const r=result(action());r.receipt.action='request_help';r.session.deliveries=[{id:randomUUID(),helpId:'model:'+randomUUID(),ordinal:null,level:'E',text:'先想想范围。',status:'issued',source:'model',createdAt:opening.createdAt,acknowledgedAt:null}];
 const api=createCourseAiApi(async()=>r,opening.id,parseReviewedResult);assert.equal((await api.apply(randomUUID())).session.deliveries[0].ordinal,null);
 r.session.deliveries[0].ordinal=4;await assert.rejects(api.apply(randomUUID()));
});
const storage=new Map();let full=false;
Object.defineProperty(globalThis,'localStorage',{configurable:true,value:{getItem:k=>storage.get(k)??null,setItem:(k,v)=>{if(full)throw Error('quota');storage.set(k,v)},removeItem:k=>storage.delete(k),key:i=>[...storage.keys()][i]??null,get length(){return storage.size}}});
test('unsent drafts survive refresh and changes from another tab require explicit reconciliation',()=>{
 setStorageAccount('a1111111-1111-4111-8111-111111111111');const current=step(),draft={kind:'reference_choice',choiceId:'whole'};
 assert.equal(saveReviewedDraft(current,draft),true);assert.deepEqual(restoreReviewedDraft(current),{answer:draft,conflict:false,edited:false});
 assert.equal(restoreReviewedDraft({...current,version:3,draft:{revision:1,answer:{kind:'reference_choice',choiceId:'base'}}}).conflict,true);
 assert.deepEqual(restoreReviewedDraft({...current,version:3,draft:{revision:1,answer:draft}}),{answer:draft,conflict:false,edited:false});
 assert.equal(backupReviewedDraft(current,draft),true);assert.deepEqual(readReviewedBackup(current.id).answer,draft);
});
test('durable actions keep the same body; account switches and quota errors cannot fake a save',()=>{
 setStorageAccount('a1111111-1111-4111-8111-111111111111');const i=action(),owner=captureStorageSession();assert.equal(saveReviewedAction(opening.id,i),true);assert.equal(saveReviewedAction(opening.id,{...i,expectedVersion:3}),false);
 setStorageAccount('b2222222-2222-4222-8222-222222222222');assert.equal(owner(),false);assert.equal(readReviewedAction(opening.id),null);assert.equal(readReviewedBackup(opening.id),null);assert.equal(restoreReviewedDraft(step()).answer,null);
 setStorageAccount('a1111111-1111-4111-8111-111111111111');assert.deepEqual(readReviewedAction(opening.id),i);clearReviewedAction(opening.id,{...i,clientRequestId:randomUUID()});assert.deepEqual(readReviewedAction(opening.id),i);clearReviewedAction(opening.id,i);assert.equal(readReviewedAction(opening.id),null);
 full=true;assert.equal(saveReviewedAction(opening.id,i),false);assert.equal(saveReviewedDraft(step(),i.answer),false);full=false;
});

test('JSONB key ordering never turns a confirmed fraction save back into a dirty draft',()=>{
 const a={kind:'formula_fraction',operation:'multiply',numerator:'6',denominator:'15'};
 const b={kind:'formula_fraction',numerator:'6',operation:'multiply',denominator:'15'};
 assert.equal(sameDraft(a,b),true);assert.equal(sameDraft(a,{...b,denominator:'015'}),false);
 const c={kind:'area_fraction',figureId:'A',numerator:'4',denominator:'12'};
 assert.equal(sameDraft(c,{denominator:'12',numerator:'4',kind:'area_fraction',figureId:'A'}),true);
});

test('editing back to the submitted value remains dirty across refresh until a new revision is confirmed',()=>{
 setStorageAccount('a1111111-1111-4111-8111-111111111111');const answer={kind:'reference_choice',choiceId:'base'},current={...step(),draft:{revision:1,answer}};
 assert.equal(saveReviewedDraft(current,answer,true),true);assert.deepEqual(restoreReviewedDraft(current),{answer,conflict:false,edited:true});
 assert.deepEqual(restoreReviewedDraft({...current,version:4,draft:{revision:2,answer}}),{answer,conflict:false,edited:false});
});
