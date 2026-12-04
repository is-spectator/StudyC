import type { CourseId, CoursePlan } from '../curriculum/contracts.js';
import { courseContentHash } from './segment-course-template.js';
import type { KnowledgeObjectiveDefinition } from './knowledge-objectives.js';

export const CURRICULUM_KNOWLEDGE_STANDARD_VERSION = 'ks-004.curriculum.v1' as const;
export const CURRICULUM_EVIDENCE_ADAPTER_VERSION = 'ks-004.curriculum-reader.v1' as const;
export const CURRICULUM_KNOWLEDGE_IDS = ['math-1a-u01-02','math-1a-u01-04','math-1a-u01-05','math-1a-u03-01','math-1a-u03-02'] as const;
const criterion=(id:string,label:string,available:boolean,limitation:string)=>({id,label,observableTarget:label,required:true,assessmentCoverage:available?'available' as const:'not_assessed' as const,limitation});
export const CURRICULUM_KNOWLEDGE_OBJECTIVES:readonly KnowledgeObjectiveDefinition[] = [
 {knowledgeId:'math-1a-u01-02',title:'比大小（=、>、<）',standardVersion:CURRICULUM_KNOWLEDGE_STANDARD_VERSION,criteria:[
  criterion('quantity.compare','比较两组数量',true,'只核对本次比较结论，不从选择正确推断使用了一一对应。'),
  criterion('quantity.correspondence','用一一对应说明比较',false,'现有选择题没有记录实际配对或可评分的比较过程。'),
  criterion('quantity.symbols','使用比较符号',false,'本题库未让孩子选择或书写等号、大于号和小于号。'),
 ]},
 {knowledgeId:'math-1a-u01-04',title:'2～5各数的分与合',standardVersion:CURRICULUM_KNOWLEDGE_STANDARD_VERSION,criteria:[
  criterion('part_whole.missing_part','确定5的另一部分',true,'仅记录总数为5时的部分数量。'),
  criterion('part_whole.compose_five','将两个部分合成5',true,'一次有效分法不代表能理解或列出全部不同分法。'),
  criterion('part_whole.range_two_four','理解2～4的分与合',false,'目前审核任务只覆盖5，不能把范围扩成2～5。'),
  criterion('part_whole.different_partitions','比较不同分法',false,'当前评分只核对两部分之和，不判断不同分法之间的联系。'),
 ]},
 {knowledgeId:'math-1a-u01-05',title:'加法的初步认识',standardVersion:CURRICULUM_KNOWLEDGE_STANDARD_VERSION,criteria:[
  criterion('addition.combine_quantity','确定合并后的数量',true,'结果正确只证明本次数量核对，不证明列式和符号理解。'),
  criterion('addition.write_equation','根据情境列加法算式',false,'当前数字框不记录完整算式。'),
  criterion('addition.explain_meaning','解释加号与数的含义',false,'当前未对数学含义进行可靠评分。'),
 ]},
 {knowledgeId:'math-1a-u03-01',title:'初识长方体与正方体',standardVersion:CURRICULUM_KNOWLEDGE_STANDARD_VERSION,criteria:[
  criterion('solids.cube','辨认图示中的正方体',true,'只观察审核示意图，不扩展成所有实物辨认。'),
  criterion('solids.cuboid','辨认图示中的长方体',true,'本题辨认长长的纸盒形状，不测试正方体与长方体的包含关系。'),
  criterion('solids.cube_cuboid_reason','说明实物辨认依据',false,'图上选择没有记录实物观察和判断理由。'),
 ]},
 {knowledgeId:'math-1a-u03-02',title:'初识圆柱与球',standardVersion:CURRICULUM_KNOWLEDGE_STANDARD_VERSION,criteria:[
  criterion('solids.sphere','辨认图示中的球',true,'只观察图示选择，不从答案推断对曲面的解释。'),
  criterion('solids.cylinder','辨认图示中的圆柱',true,'只观察图示选择，不以会滚动作为判定依据。'),
  criterion('solids.sphere_cylinder_reason','说明圆柱与球的区别',false,'当前尚未核对平面、曲面及实物性质的说明。'),
 ]},
];

export interface CurriculumTaskDefinition {knowledgeId:string;criterionId:string;questionFingerprint:string;variationFingerprint:string;family:string;intrinsicHelp:'I'|'P'}
/** Verify the mathematics from the frozen visual/interaction. A model's answer
 * key or a structurally valid JSON question alone never passes this gate. */
export function curriculumTaskDefinition(plan:CoursePlan,templateId:CourseId,stepId:string):CurriculumTaskDefinition|null {
 const step=plan.steps.find(s=>s.id===stepId);
 if(!step||!stepId.startsWith(templateId+':')||!step.rule||!step.interaction)return null;
 const suffix=stepId.slice(templateId.length+1);
 if(!['try','practice','sphere','transfer'].includes(suffix))return null;
 const objects=step.visual?.groups.flatMap(group=>group.objects)??[];
 if(!step.visual||!objects.length||new Set(objects.map(o=>o.id)).size!==objects.length)throw Error('unverifiable_curriculum_visual');
 const groups=step.visual.groups;
 let knowledgeId:string,criterionId:string,math:unknown,family:string;
 if(templateId==='compare-quantities-v1'){
  if(groups.length!==2||step.rule.kind!=='choice'||step.interaction.kind!=='choice'||suffix==='sphere')throw Error('unverifiable_comparison');
  const left=groups[0]!.objects.length,right=groups[1]!.objects.length,expected=left===right?'same':left>right?'left':'right';
  if(step.rule.correctChoiceId!==expected||step.interaction.options.length!==3||!['left','right','same'].every(id=>(step.interaction as {options:{id:string}[]}).options.some(o=>o.id===id)))throw Error('invalid_comparison_key');
  knowledgeId='math-1a-u01-02';criterionId='quantity.compare';family='compare_two_quantities';math={family,counts:[left,right].sort((a,b)=>a-b)};
 }else if(templateId==='compose-five-v1'){
  knowledgeId='math-1a-u01-04';
  if(suffix==='practice'){
   if(step.rule.kind!=='allocation'||step.interaction.kind!=='allocation'||step.rule.total!==5||step.interaction.total!==5||objects.length!==5)throw Error('invalid_composition_key');
   criterionId='part_whole.compose_five';family='partition_whole';math={family,total:5};
  }else{
   const left=groups.find(g=>g.id==='left')?.objects.length,right=groups.find(g=>g.id==='right')?.objects.length;
   if(!['try','transfer'].includes(suffix)||groups.length!==2||left===undefined||right===undefined||left+right!==5||step.rule.kind!=='number'||step.interaction.kind!=='number'||step.rule.expected!==right)throw Error('invalid_missing_part_key');
   criterionId='part_whole.missing_part';family='find_part_of_five';math={family,total:5,parts:[left,right].sort((a,b)=>a-b)};
  }
 }else if(templateId==='add-within-five-v1'){
  if(!['try','practice','transfer'].includes(suffix)||groups.length!==2||objects.length>5||step.rule.kind!=='number'||step.interaction.kind!=='number'||step.rule.expected!==objects.length)throw Error('invalid_addition_key');
  knowledgeId='math-1a-u01-05';criterionId='addition.combine_quantity';family='combine_quantities';math={family,parts:groups.map(g=>g.objects.length).sort((a,b)=>a-b)};
 }else{
  const targets={try:'cube',practice:'cuboid',sphere:'sphere',transfer:'cylinder'} as const,target=targets[suffix as keyof typeof targets];
  if(!target||step.rule.kind!=='selection'||step.interaction.kind!=='selection')throw Error('invalid_shape_question');
  const expected=objects.filter(o=>o.kind===target).map(o=>o.id).sort(),key=[...step.rule.correctObjectIds].sort();
  if(!expected.length||courseContentHash(expected)!==courseContentHash(key)||courseContentHash([...step.interaction.selectableIds].sort())!==courseContentHash(objects.map(o=>o.id).sort()))throw Error('invalid_shape_key');
  knowledgeId=['cube','cuboid'].includes(target)?'math-1a-u03-01':'math-1a-u03-02';criterionId='solids.'+target;family='identify_solid';math={family,target,objects:objects.map(o=>o.kind).sort()};
 }
 const questionFingerprint=courseContentHash({ruleVersion:CURRICULUM_KNOWLEDGE_STANDARD_VERSION,math});
 return {knowledgeId,criterionId,family,questionFingerprint,variationFingerprint:questionFingerprint,intrinsicHelp:plan.materialOrigin&&templateId==='compare-quantities-v1'?'P':'I'};
}

export function curriculumTemplateId(plan:CoursePlan):CourseId|null {
 const id=plan.materialOrigin?.templateId??plan.courseId;
 return ['compare-quantities-v1','compose-five-v1','add-within-five-v1','solid-shapes-v1'].includes(id)?id as CourseId:null;
}

/** The shape example names every illustrated solid, not just the task linked by
 * teachesStepId. Reusing that same illustration in another course is exposure. */
export function curriculumInstructionExposes(instructionPlan:CoursePlan,instructionId:string,targetPlan:CoursePlan,targetId:string,sameSession:boolean):boolean {
 if(curriculumTemplateId(instructionPlan)!=='solid-shapes-v1'||curriculumTemplateId(targetPlan)!=='solid-shapes-v1'||instructionId!=='solid-shapes-v1:example')return false;
 const instruction=instructionPlan.steps.find(step=>step.id===instructionId),target=targetPlan.steps.find(step=>step.id===targetId);
 if(instruction?.phase!=='instruction'||target?.rule?.kind!=='selection')return false;
 if(sameSession)return true;
 const shapes=(step:NonNullable<typeof instruction>)=>step.visual?.groups.flatMap(g=>g.objects.map(o=>o.kind)).sort();
 const demonstrated=shapes(instruction),asked=shapes(target);
 return !!demonstrated?.length&&!!asked?.length&&courseContentHash(demonstrated)===courseContentHash(asked);
}
