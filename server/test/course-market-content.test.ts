import {describe,expect,it} from 'vitest';
import {buildCoursePlan,courseDefinitions,getCourseDefinition,getCourseDetail,getStepHelp,getStudentStep,gradeAnswer,gradeStepAnswer,listCourseSummaries,parseStepAnswer,type CourseAnswer,type CoursePlan,type CourseId} from '../src/curriculum/index.js';

const plan=(id:CourseId,mode:'try_first'|'show_first'='try_first',density:'one_action'|'compact'='one_action')=>buildCoursePlan(id,{presentationPreference:mode,density});
const get=(p:CoursePlan,name:string)=>p.steps.find(s=>s.id===`${p.courseId}:${name}`)!;
const grade=(p:CoursePlan,name:string,answer:unknown)=>gradeStepAnswer(p,`${p.courseId}:${name}`,answer);

describe('four original, bounded sample courses',()=>{
 it('offers only the four versioned reviewed samples, each with a complete independent lesson sequence',()=>{
  expect(listCourseSummaries().map(c=>c.id)).toEqual(['compare-quantities-v1','compose-five-v1','add-within-five-v1','solid-shapes-v1']);
  for(const c of courseDefinitions()){
   expect(c.summary.maturity).toBe('reviewed_sample');expect(c.summary.maturityLabel).toBe('审核样板·试用');
   expect(c.steps.length).toBeGreaterThanOrEqual(3);expect(c.steps.length).toBeLessThanOrEqual(6);
   expect(c.steps.filter(s=>s.phase==='instruction')).toHaveLength(1);expect(c.steps.some(s=>s.phase==='check')).toBe(true);expect(c.steps.at(-1)!.phase).toBe('finish');
   expect(c.steps.every(s=>s.text.length>0&&s.text.every(t=>t.trim().length>0))).toBe(true);
   expect(new Set(c.steps.map(s=>s.id)).size).toBe(c.steps.length);
   for(const s of c.steps){expect(!!s.rule).toBe(!!s.interaction);expect(!!s.help).toBe(!!s.interaction);if(s.visual){const ids=s.visual.groups.flatMap(g=>g.objects.map(o=>o.id));expect(new Set(ids).size).toBe(ids.length)}}
  }
  expect(getCourseDefinition('segment-counting-v1')).toBeNull();expect(getCourseDetail('unknown')).toBeNull();expect(()=>plan('unknown' as CourseId)).toThrow('course_not_found');
 });
 it('changes actual instructional order, not just labels, for show-first versus try-first',()=>{
  for(const c of listCourseSummaries()){
   const trying=plan(c.id),shown=plan(c.id,'show_first');
   expect(trying.steps[0]!.id).toBe(`${c.id}:try`);expect(shown.steps[0]!.id).toBe(`${c.id}:example`);
   expect(shown.steps[0]!.teachesStepId).toBe(`${c.id}:try`);expect(get(shown,'transfer').teachesStepId).toBeNull();
   expect(trying.steps.slice(2)).toEqual(shown.steps.slice(2));
  }
 });
 it('reduces actual reading density while preserving the mathematics and pointing/numeric expression',()=>{
  const a=plan('add-within-five-v1'),b=plan('add-within-five-v1','try_first','compact');
  const short=getStudentStep(a,`${a.courseId}:example`)!,long=getStudentStep(b,`${b.courseId}:example`)!;
  expect(short.text.length).toBeGreaterThan(1);expect(long.text).toHaveLength(1);expect(short.text.join('\n\n')).toBe(long.text[0]);
  expect(short.visual).toEqual(long.visual);expect(short.interaction).toEqual(long.interaction);expect(short.presentation.expression).toBe('point_or_number');
  expect(a.steps.map(s=>s.rule)).toEqual(b.steps.map(s=>s.rule));
  expect(()=>buildCoursePlan(a.courseId,{presentationPreference:'show_first',density:'one_action',age:6} as any)).toThrow();
 });
 it('never places private answers, future hints or adult grading rules in student projection or course metadata',()=>{
  for(const c of listCourseSummaries()){
   const p=plan(c.id);const detail=getCourseDetail(c.id)!;
   expect(JSON.stringify(detail)).not.toMatch(/correctChoiceId|correctObjectIds|"expected"|"help"|"rule"/);
   for(const s of p.steps){const dto=getStudentStep(p,s.id)!;expect(JSON.stringify(dto)).not.toMatch(/correctChoiceId|correctObjectIds|"expected"|"help"|"rule"|teachesStepId/);expect(dto).not.toHaveProperty('steps')}
   expect(getStudentStep(p,'foreign:try')).toBeNull();
  }
 });
 it('returns only the requested current help level with bounded strategy and explicit worked solution, without leaking other levels',()=>{
  for(const c of listCourseSummaries())for(const s of plan(c.id).steps.filter(s=>s.rule)){
   const p=plan(c.id),P=getStepHelp(p,s.id,'P')!,E=getStepHelp(p,s.id,'E')!;
   expect(P.id).toBe(`${s.id}:P`);expect(P.level).toBe('P');expect(E.level).toBe('E');expect(P.text).not.toBe(E.text);expect(P).not.toHaveProperty('E');expect(E).not.toHaveProperty('P');
  }
  const p=plan('compose-five-v1');expect(getStepHelp(p,`${p.courseId}:example`,'P')).toBeNull();expect(()=>getStepHelp(p,`${p.courseId}:try`,'none' as any)).toThrow();
 });
 it('returns fresh copies so projections and later catalog edits cannot mutate a stored plan or earlier snapshot',()=>{
  const p=plan('compare-quantities-v1');const original=structuredClone(p),dto=getStudentStep(p,p.steps[0]!.id)!;
  dto.text[0]='改写';dto.visual!.groups[0]!.objects.pop();dto.interaction=null;
  getStepHelp(p,p.steps[0]!.id,'E')!.text='改写';getCourseDefinition(p.courseId)!.steps[0]!.text=['改写'];
  expect(p).toEqual(original);expect(plan(p.courseId)).toEqual(original);
 });
});

describe('quantity comparison checks quantity rather than picture size or left/right habit',()=>{
 it('validates all answers against actual independent object counts, including equality and swapped winner',()=>{
  const p=plan('compare-quantities-v1');
  for(const name of ['try','practice','transfer']){
   const s=get(p,name),left=s.visual!.groups[0]!.objects.length,right=s.visual!.groups[1]!.objects.length;
   const expected=left>right?'left':right>left?'right':'same';
   for(const choiceId of ['left','right','same'])expect(grade(p,name,{kind:'choice',choiceId}).status).toBe(choiceId===expected?'correct':'incorrect');
  }
  const first=get(p,'try').visual!,last=get(p,'transfer').visual!;
  expect(first.groups[0]!.objects[0]!.size).toBe('large');expect(first.groups[1]!.objects[0]!.size).toBe('small');
  expect(last.groups[0]!.objects.length).toBeGreaterThan(last.groups[1]!.objects.length);expect(last.groups[0]!.objects[0]!.size).toBe('small');
 });
 it('does not infer a precise misconception from one wrong or blank choice',()=>{
  const p=plan('compare-quantities-v1'),wrong=grade(p,'try',{kind:'choice',choiceId:'left'});
  expect(wrong).toMatchObject({status:'incorrect',misconception:'quantity_comparison'});expect(wrong.feedback).not.toMatch(/只看大小|不会|掌握|剩1|苹果更多/);
  expect(grade(p,'try',null)).toMatchObject({status:'unanswered',misconception:null});
 });
});

describe('five as a whole, not a memorized single decomposition',()=>{
 it('accepts all six ordered splits, including zero and reversed parts; rejects omitted or invented counters',()=>{
  const p=plan('compose-five-v1');let accepted=0;
  for(let left=0;left<=5;left++)for(let right=0;right<=5;right++){
   const result=grade(p,'practice',{kind:'allocation',left,right});expect(result.status).toBe(left+right===5?'correct':'incorrect');if(result.status==='correct')accepted++;
  }
  expect(accepted).toBe(6);expect(grade(p,'practice',{kind:'allocation',left:2,right:3}).status).toBe('correct');expect(grade(p,'practice',{kind:'allocation',left:3,right:2}).status).toBe('correct');
 });
 it('independently verifies the missing part and transfer diagram each still contains five distinct objects',()=>{
  const p=plan('compose-five-v1');
  for(const name of ['try','transfer']){
   const s=get(p,name),left=s.visual!.groups[0]!.objects.length,right=s.visual!.groups[1]!.objects.length;
   expect(left+right).toBe(5);expect(new Set(s.visual!.groups.flatMap(g=>g.objects.map(o=>o.id))).size).toBe(5);
   for(let value=0;value<=5;value++)expect(grade(p,name,{kind:'number',value}).status).toBe(value===5-left?'correct':'incorrect');
  }
  expect(get(p,'example').text.join()).toContain('0');expect(get(p,'practice').text.join()).toContain('一边也可以没有');
 });
});

describe('addition within five uses disjoint groups and preserves a new situation',()=>{
 it('checks all possible numeric answers against union counts, never only the first or second group',()=>{
  const p=plan('add-within-five-v1');
  for(const name of ['try','practice','transfer']){
   const groups=get(p,name).visual!.groups,all=groups.flatMap(g=>g.objects);expect(new Set(all.map(o=>o.id)).size).toBe(all.length);expect(all.length).toBeLessThanOrEqual(5);
   for(let value=0;value<=5;value++)expect(grade(p,name,{kind:'number',value}).status).toBe(value===all.length?'correct':'incorrect');
   for(const group of groups)expect(grade(p,name,{kind:'number',value:group.objects.length}).status).toBe('incorrect');
  }
  expect(get(p,'transfer').visual!.kind).toBe('counters');expect(get(p,'try').visual!.kind).toBe('animals');
 });
 it('gives a result-only grade, without an arithmetic-process or permanent mastery claim',()=>{
  const p=plan('add-within-five-v1'),r=grade(p,'transfer',{kind:'number',value:5});expect(r.checks).toEqual({response:'correct'});expect(JSON.stringify(r)).not.toMatch(/independent|mastered|加法已掌握|计算过程正确/);
 });
});

describe('solid identification distinguishes actual 3D categories, size, color and rolling',()=>{
 it('checks every subset for each shape task, so omitted targets, extras, size/color shortcuts fail',()=>{
  const p=plan('solid-shapes-v1');
  const targetKinds={try:'cube',practice:'cuboid',sphere:'sphere',transfer:'cylinder'};
  for(const [name,targetKind] of Object.entries(targetKinds)){
   const s=get(p,name),items=s.visual!.groups.flatMap(g=>g.objects),expected=items.filter(o=>o.kind===targetKind).map(o=>o.id);
   for(let mask=0;mask<2**items.length;mask++){
    const selected=items.filter((_,i)=>mask&(1<<i)).map(o=>o.id),r=grade(p,name,{kind:'selection',objectIds:selected});
    const match=selected.length===expected.length&&expected.every(id=>selected.includes(id));expect(r.status).toBe(!selected.length?'unanswered':match?'correct':'incorrect');
   }
   if(expected.length>1)expect(grade(p,name,{kind:'selection',objectIds:[...expected].reverse()}).status).toBe('correct');
  }
 });
 it('uses neutral labels on questions, explicit names only in teaching, and rejects rolling as an exclusive identifier',()=>{
  const p=plan('solid-shapes-v1');for(const s of p.steps.filter(s=>s.rule))for(const o of s.visual!.groups.flatMap(g=>g.objects))expect(o.label).toMatch(/^[A-Z]$/);
  expect(get(p,'example').visual!.groups[0]!.objects.map(o=>o.label)).toEqual(['正方体','长方体','球','圆柱']);
  const transfer=get(p,'transfer'),sphere=transfer.visual!.groups[0]!.objects.find(o=>o.kind==='sphere')!;
  expect(grade(p,'transfer',{kind:'selection',objectIds:[sphere.id]}).status).toBe('incorrect');expect(transfer.help!.P.text).toContain('不能只靠会不会滚');
  expect(transfer.visual!.groups[0]!.objects.filter(o=>o.kind==='cylinder').map(o=>o.size)).toEqual(['small','large']);
 });
});

describe('safe frozen-plan parsing, feedback and failure cases',()=>{
 it('rejects malformed, cross-kind, foreign-id, duplicate-id and out-of-bounds submissions without calling them learning errors',()=>{
  const count=plan('add-within-five-v1'),shapes=plan('solid-shapes-v1'),split=plan('compose-five-v1');
  const wrong:[CoursePlan,string,unknown][]=[
   [count,'try',{kind:'number',value:-1}],[count,'try',{kind:'number',value:2.5}],[count,'try',{kind:'number',value:6}],[count,'try',{kind:'number',value:'3'}],[count,'try',{kind:'number',value:3,correct:true}],[count,'try',{kind:'choice',choiceId:'left'}],
   [shapes,'try',{kind:'selection',objectIds:['a','a']}],[shapes,'try',{kind:'selection',objectIds:['foreign']}],
   [split,'practice',{kind:'allocation',left:6,right:0}],[split,'practice',{kind:'allocation',left:-1,right:6}],
  ];
  for(const [p,name,raw] of wrong){const r=grade(p,name,raw);expect(r).toMatchObject({status:'invalid',misconception:null,remediationId:null,advanceAllowed:false});expect(()=>parseStepAnswer(p,`${p.courseId}:${name}`,raw)).toThrow()}
  expect(gradeAnswer(count.courseId,'foreign:try',{kind:'number',value:3}).status).toBe('invalid');
 });
 it('distinguishes no response from zero and a legal wrong value, without grading instruction acknowledgement as mathematics',()=>{
  const p=plan('add-within-five-v1');for(const raw of [null,undefined,{}])expect(grade(p,'try',raw).status).toBe('unanswered');
  expect(grade(p,'try',{kind:'number',value:0}).status).toBe('incorrect');expect(grade(p,'example',{}).status).toBe('invalid');expect(grade(p,'finish',{}).status).toBe('invalid');
 });
 it('grades only the private persisted rule and never silently replaces it with a newer catalog value',()=>{
  const stored=plan('add-within-five-v1');const frozenRule=get(stored,'try').rule!;if(frozenRule.kind!=='number')throw Error('fixture');frozenRule.expected=4;
  expect(grade(stored,'try',{kind:'number',value:4}).status).toBe('correct');expect(grade(stored,'try',{kind:'number',value:3}).status).toBe('incorrect');
  expect(gradeAnswer(stored.courseId,`${stored.courseId}:try`,{kind:'number',value:3}).status).toBe('correct');
 });
 it('never returns the expected answer in an incorrect grade; help is an explicit separate disclosure',()=>{
  const p=plan('add-within-five-v1');const r=grade(p,'transfer',{kind:'number',value:4});
  expect(r).toMatchObject({status:'incorrect',remediationId:`${p.courseId}:transfer:P`});expect(JSON.stringify(r)).not.toMatch(/expected|correctAnswer|3＋2|5颗/);
  expect(getStepHelp(p,`${p.courseId}:transfer`,'E')!.text).toContain('3＋2＝5');
 });
 it('parses a valid response into a copy so history remains immutable when the caller reuses an input object',()=>{
  const p=plan('solid-shapes-v1'),raw:CourseAnswer={kind:'selection',objectIds:['a']},parsed=parseStepAnswer(p,`${p.courseId}:try`,raw)!;
  raw.objectIds.push('b');expect(parsed).toEqual({kind:'selection',objectIds:['a']});
 });
});
