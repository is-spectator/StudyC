import assert from 'node:assert/strict';
import test from 'node:test';
import { AuthApiError } from '../auth/api.ts';
import { createAssignmentApi } from './experience/assignment-api.ts';
const setId='a1111111-1111-4111-8111-111111111111',assignmentId='b2222222-2222-4222-8222-222222222222',materialId='c3333333-3333-4333-8333-333333333333',jobId='d4444444-4444-4444-8444-444444444444',submissionId='e5555555-5555-4555-8555-555555555555',clientRequestId='f6666666-6666-4666-8666-666666666666';
const time='2026-11-25T14:00:00.000Z',body='两个端点。',quote='两个不同的端点可以确定一条线段。';
const rubric=[{id:'c1',description:'回答需要几个端点',maxPoints:10}];
const source={sourceId:'s1',materialId,version:2,title:'线段与端点',body:quote,pages:[],pageProvenance:'plain_text'};
const result={schemaVersion:1,items:[{id:'c1',score:8,feedback:'说明了两个端点，可以补上端点不同这一条件。',submissionEvidence:{quote:body,start:0,end:body.length},citations:[]}],totalScore:8,maxScore:10,summary:'主要概念正确，条件还可以写得更完整。'};
const job={id:jobId,studySetId:setId,kind:'assignment_grade',status:'succeeded',errorCode:null,attemptCount:1,result,inputSnapshot:{sources:[source],config:{submission:body,rubric}}};
const detail={id:submissionId,assignmentId,studySetId:setId,assignmentVersion:3,title:'线段作业',submittedAt:time,jobId,status:'succeeded',errorCode:null,attemptCount:1,maxScore:10,totalScore:8,body,rubric,sourceSnapshots:[source],job};
const input={clientRequestId,expectedVersion:3,language:'zh-CN',rubric,sources:[{materialId,version:2}]};
const clone=value=>structuredClone(value),invalid=error=>error instanceof AuthApiError&&error.code==='invalid_response';
const root=`/v1/study/sets/${setId}/assignments/${assignmentId}/submissions`;

test('a successful grade accepts exact short-answer evidence and optional reference citations',async()=>{
 assert.deepEqual(await createAssignmentApi(async()=>({submission:detail}),setId,assignmentId).get(submissionId),detail);
 const cited=clone(detail);cited.job.result.items[0].citations=[{sourceId:'s1',materialId,version:2,quote,start:0,end:quote.length,page:null}];
 assert.equal((await createAssignmentApi(async()=>({submission:cited}),setId,assignmentId).get(submissionId)).job.result.items[0].citations.length,1);
});

test('grades cannot invent scores, totals, criteria, submission evidence or reference quotes',async()=>{
 for(const change of [
  value=>{value.job.result.totalScore=9;value.totalScore=9;},
  value=>{value.job.result.items[0].score=11;value.job.result.totalScore=11;value.totalScore=11;},
  value=>{value.job.result.maxScore=100;value.maxScore=100;},
  value=>{value.job.result.items[0].id='invented';},
  value=>{value.job.result.items[0].submissionEvidence.quote='三个端点。';},
  value=>{value.job.result.items[0].submissionEvidence.start=1;},
  value=>{value.job.result.items[0].citations=[{sourceId:'s1',materialId,version:1,quote,start:0,end:quote.length,page:null}];},
  value=>{value.job.result.generatedHtml='<script>alert(1)</script>';},
 ]){const changed=clone(detail);change(changed);await assert.rejects(createAssignmentApi(async()=>({submission:changed}),setId,assignmentId).get(submissionId),invalid);}
});

test('queued and failed jobs carry no scores or successful result and source snapshots stay truthful',async()=>{
 for(const status of ['queued','failed','cancelled','interrupted']){const changed=clone(detail);changed.status=status;changed.totalScore=null;changed.job.status=status;changed.job.result=null;assert.equal((await createAssignmentApi(async()=>({submission:changed}),setId,assignmentId).get(submissionId)).totalScore,null);changed.totalScore=0;await assert.rejects(createAssignmentApi(async()=>({submission:changed}),setId,assignmentId).get(submissionId),invalid);}
 const changed=clone(detail);changed.job.inputSnapshot.config.submission='被换过的正文';await assert.rejects(createAssignmentApi(async()=>({submission:changed}),setId,assignmentId).get(submissionId),invalid);
});

test('submission creation preserves expected draft version, explicit rubric, source versions and idempotency key',async()=>{
 const calls=[];let fail=true;const api=createAssignmentApi(async(path,options)=>{calls.push({path,body:clone(options.body)});if(fail)throw new AuthApiError('connection_lost','timeout');return {submission:detail,replayed:true};},setId,assignmentId);
 await assert.rejects(api.submit(input),/timeout/);assert.equal(calls.length,1);fail=false;await api.submit(input);assert.deepEqual(calls,[{path:root,body:input},{path:root,body:input}]);assert.equal('body' in calls[0].body,false);
 for(const mismatch of [{...input,expectedVersion:2},{...input,rubric:[{...rubric[0],description:'另一个标准'}]},{...input,sources:[{materialId,version:1}]}])await assert.rejects(createAssignmentApi(async()=>({submission:detail,replayed:false}),setId,assignmentId).submit(mismatch),invalid);
 let transported=false;await assert.rejects(createAssignmentApi(async()=>{transported=true;},setId,assignmentId).submit({...input,rubric:[{...rubric[0],description:'含空字符\u0000'}]}),error=>error instanceof AuthApiError&&error.status===400);assert.equal(transported,false);
});

test('list and detail responses cannot cross assignment, study set or submission identities',async()=>{
 const calls=[];const {body:_body,rubric:_rubric,sourceSnapshots:_sources,job:_job,...summary}=detail;
 const api=createAssignmentApi(async(path)=>{calls.push(path);return {items:[summary],nextCursor:null};},setId,assignmentId);
 assert.equal((await api.list(submissionId)).items[0].totalScore,8);assert.equal(calls[0],root+'?cursor='+submissionId);
 for(const changed of [{...detail,id:clientRequestId},{...detail,assignmentId:clientRequestId},{...detail,studySetId:clientRequestId},{...detail,job:{...job,kind:'mini_app'}}])await assert.rejects(createAssignmentApi(async()=>({submission:changed}),setId,assignmentId).get(submissionId),invalid);
 await assert.rejects(api.list('bad&assignmentId='+assignmentId),TypeError);
});

test('cancel and retry target the original grading job and late aborted reads and writes are rejected',async()=>{
 const calls=[];const api=createAssignmentApi(async(path,options)=>{calls.push({path,options});return path.startsWith(root)?{submission:detail}:{job};},setId,assignmentId);
 await api.retry(submissionId,jobId,clientRequestId);assert.equal(calls[0].path,`/v1/study/sets/${setId}/generations/${jobId}/retry`);assert.deepEqual(calls[0].options.body,{clientRequestId});assert.equal(calls[1].path,root+'/'+submissionId);
 await api.cancel(submissionId,jobId);assert.equal(calls[2].path,`/v1/study/sets/${setId}/generations/${jobId}/cancel`);
 for(const write of [false,true]){const controller=new AbortController();const late=createAssignmentApi(async()=>{controller.abort();return {submission:detail,replayed:false};},setId,assignmentId);await assert.rejects(write?late.submit(input,controller.signal):late.get(submissionId,controller.signal),error=>error.name==='AbortError');}
});
