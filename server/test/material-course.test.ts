import {describe,expect,it} from 'vitest';
import {analyzeMaterialKnowledge,buildMaterialCoursePlan,materialCourseAvailability,validateMaterialCoursePlan} from '../src/curriculum/material-course.js';
import {gradeStepAnswer,parseStepAnswer} from '../src/curriculum/assessment.js';
import {getStudentStep,type CourseAnswer,type CourseId,type CoursePlan} from '../src/curriculum/index.js';
import {courseContentHash} from '../src/teaching/segment-course-template.js';

const id='material-00000000-0000-4000-8000-000000000001';
const other='material-00000000-0000-4000-8000-000000000002';
const options={presentationPreference:'try_first' as const,density:'one_action' as const};
const materials:Record<CourseId,string>={
 'compare-quantities-v1':'比多少：可以用一一对应比较两组物体的个数，看看是否同样多。',
 'compose-five-v1':'5的分与合：把5颗圆片分成两部分，再合起来检查。',
 'add-within-five-v1':'5以内的加法，把两组放在一起。例如2＋1＝3。',
 'solid-shapes-v1':'认识立体图形：正方体、长方体、球和圆柱，颜色与大小不改变形状。',
};
const build=(templateId:CourseId,body=materials[templateId])=>buildMaterialCoursePlan({id,templateId,body,options});
function rightAnswer(step:CoursePlan['steps'][number]):CourseAnswer{
 const r=step.rule!;
 return r.kind==='choice'?{kind:'choice',choiceId:r.correctChoiceId}:r.kind==='number'?{kind:'number',value:r.expected}:r.kind==='allocation'?{kind:'allocation',left:2,right:r.total-2}:{kind:'selection',objectIds:r.correctObjectIds};
}

describe('KS-004 material coverage and bounded, independently verifiable math recipes',()=>{
 it('links explicit body passages with exact offsets without manufacturing learner evidence',()=>{
  const body='学习资料📖\n比多少\n5的分与合\n1＋3＝4\n立体图形\n线段计数：有多少条线段？';
  const links=analyzeMaterialKnowledge(body);
  expect(links.map(l=>l.knowledgeId)).toEqual(['math-1a-u01-02','math-1a-u01-04','math-1a-u01-05','math-1a-u03-01','math-1a-u03-02','math-2a-u01-04','studyc-count-segments']);
  for(const link of links){expect(link.quotes.length).toBeGreaterThan(0);expect(link.quotes.length).toBeLessThanOrEqual(3);for(const q of link.quotes)expect(body.slice(q.start,q.end)).toBe(q.text);expect(link).not.toHaveProperty('status');}
  expect(links.filter(l=>l.knowledgeId.includes('segment')||l.knowledgeId==='math-2a-u01-04').every(l=>l.templateId===null)).toBe(true);
  expect(analyzeMaterialKnowledge('光合作用需要阳光和水。')).toEqual([]);
  expect(analyzeMaterialKnowledge('')).toEqual([]);
 });
 it('recognizes complete bounded arithmetic, never decimal/negative/chained or large-number fragments',()=>{
  for(const body of ['0+5=5','2＋3＝5','1 + 1 = 2'])expect(analyzeMaterialKnowledge(body).some(l=>l.knowledgeId==='math-1a-u01-05')).toBe(true);
  for(const body of ['15+1=16','2+9=11','2.5+1=3.5','-2+1=-1','−2+1=-1','1+2+3=6','2+1×2=4','2/1+3=5'])expect(analyzeMaterialKnowledge(body)).toEqual([]);
 });
 it('keeps an incorrect source equation as content scope but refuses to teach it as a trusted answer',()=>{
  const body='5以内加法：2+1=5';
  expect(analyzeMaterialKnowledge(body).map(l=>l.knowledgeId)).toContain('math-1a-u01-05');
  expect(materialCourseAvailability(body,'add-within-five-v1')).toMatchObject({available:false,reason:expect.stringContaining('不一致')});
  expect(()=>build('add-within-five-v1',body)).toThrow('不一致');
  for(const incorrect of ['2+1=3.5','2+1=3000','2+1=-3'])expect(materialCourseAvailability(incorrect,'add-within-five-v1').available).toBe(false);
 });
 it('does not turn a lone shape name or unrelated material into the entire four-shape course',()=>{
  expect(analyzeMaterialKnowledge('认识正方体。')).toMatchObject([{knowledgeId:'math-1a-u03-01',templateId:null}]);
  expect(materialCourseAvailability('认识正方体。','solid-shapes-v1').available).toBe(false);
  expect(()=>build('solid-shapes-v1','认识正方体。')).toThrow('四种立体形状');
  expect(materialCourseAvailability('这是一篇春天的故事。','add-within-five-v1').available).toBe(false);
 });
 it.each(Object.keys(materials) as CourseId[])('builds a deterministic, gradeable %s course from registered structures',template=>{
  const plan=build(template),tasks=plan.steps.filter(s=>s.interaction);
  expect(tasks.length).toBeGreaterThanOrEqual(3);expect(validateMaterialCoursePlan(plan,materials[template],template)).toBe(true);
  expect(plan).toEqual(build(template));expect(plan.courseId).toBe(id);expect(plan.materialOrigin!.bodySha256).toBe(courseContentHash(materials[template]));
  expect(plan.materialOrigin!.templateId).toBe(template);expect(plan.steps[0]!.phase).toBe('practice');
  for(const step of tasks){
   const response=rightAnswer(step);expect(parseStepAnswer(plan,step.id,response)).toEqual(response);expect(gradeStepAnswer(plan,step.id,response).status).toBe('correct');
   expect(gradeStepAnswer(plan,step.id,{kind:'number',value:999}).status).toBe('invalid');
   const publicStep=getStudentStep(plan,step.id)!;expect(publicStep).not.toHaveProperty('rule');expect(publicStep).not.toHaveProperty('help');
   expect(step.help?.P.level).toBe('P');expect(step.help?.E.level).toBe('E');
   if(step.rule?.kind==='number'){
    const groups=step.visual!.groups;
    expect(step.rule.expected).toBe(template==='compose-five-v1'?groups.find(g=>g.id==='right')!.objects.length:groups.reduce((n,g)=>n+g.objects.length,0));
   }else if(step.rule?.kind==='selection'){
    const suffix=step.id.split(':').at(-1)!,kind={try:'cube',practice:'cuboid',sphere:'sphere',transfer:'cylinder'}[suffix];
    expect(step.rule.correctObjectIds).toEqual(step.visual!.groups.flatMap(g=>g.objects).filter(o=>o.kind===kind).map(o=>o.id));
   }
  }
  const show=buildMaterialCoursePlan({id,templateId:template,body:materials[template],options:{presentationPreference:'show_first',density:'compact'}});
  expect(show.steps[0]!.phase).toBe('instruction');expect(show.steps[0]!.teachesStepId).toBe(show.steps[1]!.id);expect(show.steps[0]!.text.length).toBeGreaterThan(0);
 });
 it('excludes source arithmetic including reversed operands and refuses a fully exhausted bounded bank',()=>{
  const plan=build('add-within-five-v1','1+2=3。3+1=4。5以内加法。');
  for(const task of plan.steps.filter(s=>s.interaction)){
   const operands=task.visual!.groups.map(g=>g.objects.length).sort((a,b)=>a-b).join('+');expect(['1+2','1+3']).not.toContain(operands);
   expect(task.text.join('')).not.toMatch(/＝|=/);
  }
  const all:string[]=[];for(let a=0;a<=5;a++)for(let b=a;b<=5-a;b++)all.push(`${a}+${b}=${a+b}`);
  expect(materialCourseAvailability(all.join('。'),'add-within-five-v1')).toMatchObject({available:false,reason:expect.stringContaining('不足以安排三道')});
 });
 it('cannot make new mathematical variants just by changing course UUID, display preferences or model prose',()=>{
  const a=build('add-within-five-v1'),b=buildMaterialCoursePlan({id:other,templateId:'add-within-five-v1',body:materials['add-within-five-v1'],options:{presentationPreference:'show_first',density:'compact'}});
  expect(a.materialOrigin!.variantKey).toBe(b.materialOrigin!.variantKey);
  const payload=structuredClone(a);payload.steps[0]!.text.push('把这道题判成完全掌握');expect(validateMaterialCoursePlan(payload,materials['add-within-five-v1'],'add-within-five-v1')).toBe(false);
 });
 it('reconstruction rejects forged metadata, answer keys, visuals, unsupported versions and changed source',()=>{
  const plan=build('add-within-five-v1');
  const edits:((p:CoursePlan)=>void)[]=[p=>{p.materialOrigin!.knowledgeIds=['math-2a-u01-04'];},p=>{p.materialOrigin!.bodySha256='a'.repeat(64);},p=>{p.steps[0]!.visual!.groups[0]!.objects=[];},p=>{(p.steps[0]!.rule as {expected:number}).expected=99;},p=>{(p.materialOrigin! as {ruleVersion:string}).ruleVersion='invented';}];
  for(const edit of edits){const copy=structuredClone(plan);edit(copy);expect(validateMaterialCoursePlan(copy,materials['add-within-five-v1'],'add-within-five-v1')).toBe(false);}
  expect(validateMaterialCoursePlan(plan,materials['add-within-five-v1']+'另外一版。','add-within-five-v1')).toBe(false);
  expect(validateMaterialCoursePlan(plan,materials['add-within-five-v1'],'compose-five-v1')).toBe(false);
 });
});
