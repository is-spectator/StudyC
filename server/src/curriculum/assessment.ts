import {courseAnswerSchema,type AnswerGrade,type CourseAnswer,type CoursePlan,type CourseStepDefinition} from './contracts.js';

function current(plan:CoursePlan,id:string):CourseStepDefinition{const step=plan.steps.find(s=>s.id===id);if(!step)throw Error('course_step_not_found');return step}
/** Strict parsing uses the frozen interaction, never the live catalog. */
export function parseStepAnswer(plan:CoursePlan,stepId:string,raw:unknown):CourseAnswer|null{
 const step=current(plan,stepId);if(!step.interaction||!step.rule)throw Error('course_step_has_no_answer');
 if(raw===null||raw===undefined||typeof raw==='object'&&!Array.isArray(raw)&&Object.keys(raw as object).length===0)return null;
 const answer=courseAnswerSchema.parse(raw),i=step.interaction;if(answer.kind!==i.kind)throw Error('course_answer_kind_mismatch');
 if(answer.kind==='choice'&&i.kind==='choice'&&!i.options.some(o=>o.id===answer.choiceId))throw Error('course_answer_unknown_choice');
 if(answer.kind==='number'&&i.kind==='number'&&(answer.value<i.min||answer.value>i.max))throw Error('course_answer_out_of_range');
 if(answer.kind==='allocation'&&i.kind==='allocation'&&(answer.left>i.total||answer.right>i.total))throw Error('course_answer_out_of_range');
 if(answer.kind==='selection'&&i.kind==='selection'&&(new Set(answer.objectIds).size!==answer.objectIds.length||answer.objectIds.some(id=>!i.selectableIds.includes(id))))throw Error('course_answer_unknown_selection');
 return structuredClone(answer);
}
const invalid=():AnswerGrade=>({status:'invalid',checks:{response:'invalid'},feedback:'这个记录还不能核对。请按本题的按钮或数字方式重新留下答案。',misconception:null,remediationId:null,advanceAllowed:false});
export function gradeStepAnswer(plan:CoursePlan,stepId:string,raw:unknown):AnswerGrade{
 let answer:CourseAnswer|null;try{answer=parseStepAnswer(plan,stepId,raw)}catch{return invalid()}
 if(answer===null||answer.kind==='selection'&&answer.objectIds.length===0)return{status:'unanswered',checks:{response:'unobserved'},feedback:'还没有留下答案。可以自己试，也可以选择一个帮助。',misconception:null,remediationId:null,advanceAllowed:false};
 const step=current(plan,stepId),rule=step.rule!;
 const correct=rule.kind==='choice'&&answer.kind==='choice'?answer.choiceId===rule.correctChoiceId:rule.kind==='number'&&answer.kind==='number'?answer.value===rule.expected:rule.kind==='allocation'&&answer.kind==='allocation'?answer.left+answer.right===rule.total:rule.kind==='selection'&&answer.kind==='selection'?answer.objectIds.length===rule.correctObjectIds.length&&rule.correctObjectIds.every(id=>answer.objectIds.includes(id)):false;
 return correct?{status:'correct',checks:{response:'correct'},feedback:'这一题的答案对上了。用过的帮助会单独保留，可以继续下一小步。',misconception:null,remediationId:null,advanceAllowed:true}:{status:'incorrect',checks:{response:'incorrect'},feedback:'这一题还没有对上。可以保留这次尝试，再选一个方法帮助。',misconception:rule.misconception,remediationId:step.help?.P.id??null,advanceAllowed:false};
}
