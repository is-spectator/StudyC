import test from 'node:test';
import assert from 'node:assert/strict';
import {parseMaterialKnowledge,materialStartDefinitelyRejected,validMaterialCourseStart,createMaterialKnowledgeApi} from './material-knowledge-api.ts';
import {parseClassroomSession,validClassroomAction} from './course-market-api.ts';
import {setStorageAccount} from '../lib/account-storage.ts';
import {cmIds,cmSession,cmStep} from './course-market-fixtures.mjs';
const body='5以内加法：2+1=3。',hash='a'.repeat(64);
const value=()=>({materialId:cmIds.other,materialVersion:2,sourceSha256:hash,ruleVersion:'ks-004.material.v1',links:[{knowledgeId:'math-1a-u01-05',title:'加法的初步认识',reason:'资料包含合并数量',quotes:[{start:0,end:5,text:body.slice(0,5)}],templateId:'add-within-five-v1'}],courses:[{templateId:'add-within-five-v1',title:'加法小课',available:true,reason:'经过核验'}],sessions:[],notice:'上传不点亮知识'});
const input=()=>({clientRequestId:cmIds.request,materialVersion:2,sourceSha256:hash,templateId:'add-within-five-v1',presentationPreference:'try_first'});
test('material citations must match the saved source and cannot add unsupported knowledge or unrelated courses',()=>{
 assert.equal(parseMaterialKnowledge(value(),cmIds.other,body).links.length,1);
 for(const mutate of [v=>v.links[0].quotes[0].text='伪造引文!',v=>v.links[0].knowledgeId='anything',v=>v.links.push(v.links[0]),v=>v.courses[0].templateId='solid-shapes-v1',v=>v.materialId=cmIds.session,v=>v.sessions.push({sessionId:cmIds.session,materialVersion:3,title:'错版',status:'active'})]){const v=value();mutate(v);assert.throws(()=>parseMaterialKnowledge(v,cmIds.other,body));}
});
test('course start binds the material version and permits neither scoring claims nor client answer keys',()=>{
 assert.equal(validMaterialCourseStart(input()),true);
 for(const change of [{materialVersion:0},{sourceSha256:'bad'},{answerKey:3},{mastered:true},{templateId:'arbitrary-model-course'}])assert.equal(validMaterialCourseStart({...input(),...change}),false);
});
test('material classroom projections accept reviewed template steps while rejecting arbitrary courses and step families',()=>{
 const v={...cmSession(),courseId:`material-${cmIds.other}`};assert.equal(parseClassroomSession(v).currentStep.id,cmStep().id);
 assert.throws(()=>parseClassroomSession({...v,courseId:'material-fake'}));
 assert.throws(()=>parseClassroomSession({...v,currentStep:{...v.currentStep,id:'unreviewed:try'}}));
 assert.throws(()=>parseClassroomSession({...cmSession(),currentStep:{...v.currentStep,id:'add-within-five-v1:try'}}));
});
test('help declarations are accepted only on answer or pause and old payloads remain unknown-compatible',()=>{
 const base={clientRequestId:cmIds.request,expectedVersion:1,stepId:cmStep().id};
 for(const adultHelp of ['none','access_only','math_hint','answer','unknown']){
 assert(validClassroomAction({...base,action:'submit',answer:{kind:'number',value:3},adultHelp}));
 assert(validClassroomAction({...base,action:'pause',draft:null,adultHelp}));
 assert.equal(validClassroomAction({...base,action:'next',adultHelp}),false);
 }
 assert.equal(validClassroomAction({...base,action:'submit',answer:{kind:'number',value:3},adultHelp:'independent'}),false);
});
test('transport discards account-switched responses, preserves replay identity and blocks aborted writes',async()=>{
 setStorageAccount(cmIds.user);let finish;
 const api=createMaterialKnowledgeApi(()=>new Promise(resolve=>{finish=resolve;}),cmIds.session,cmIds.other);
 const loading=api.load(body);setStorageAccount(cmIds.other);finish(value());await assert.rejects(loading,{name:'AbortError'});
 setStorageAccount(cmIds.user);let captured;
 const replayApi=createMaterialKnowledgeApi(async(path,options)=>{captured={path,options};return{session:{...cmSession(),courseId:`material-${cmIds.other}`},replayed:true};},cmIds.session,cmIds.other);
 assert.equal((await replayApi.start(input())).replayed,true);assert.deepEqual(captured.options.body,input());assert(captured.path.endsWith('/knowledge/courses'));
 const abort=new AbortController();abort.abort();await assert.rejects(replayApi.start(input(),abort.signal),{name:'AbortError'});
 setStorageAccount(null);
});

 test('a same-account revalidation after POST must not erase the original replay request',async()=>{
 const {requestWithSession}=await import('../auth/session-state.ts');
 const {AuthApiError}=await import('../auth/api.ts');
 const state={session:{current:{userId:cmIds.user,csrfToken:'s'.repeat(43)}},epoch:{current:1},preview:{current:false},mounted:{current:true},clearIdentity(){},reverify(){}};
 let committed=false;
 try{await requestWithSession('/course',{method:'POST',body:input()},state,async()=>{committed=true;state.epoch.current++;return{ok:true};});assert.fail('expected discarded response');}
 catch(error){assert(committed);assert.equal(error.code,'account_mismatch');assert.equal(materialStartDefinitelyRejected(error),false);}
 assert.equal(materialStartDefinitelyRejected(new AuthApiError('version_conflict','source changed',409)),true);
 assert.equal(materialStartDefinitelyRejected(new AuthApiError('service_unavailable','retry',503)),false);
 });
