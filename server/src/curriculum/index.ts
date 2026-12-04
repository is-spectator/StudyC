import {z} from 'zod';
import {COURSE_MARKET_VERSION,type CourseId,type CourseDetail,type CourseOptions,type CoursePlan,type CourseSummary,type StudentStep,type StepHelp} from './contracts.js';
import {courseDefinitions,getCourseDefinition} from './catalog.js';
import {gradeStepAnswer} from './assessment.js';
export * from './contracts.js';
export {getCourseDefinition,courseDefinitions} from './catalog.js';
export {gradeStepAnswer,parseStepAnswer} from './assessment.js';

export function listCourseSummaries():CourseSummary[]{return courseDefinitions().map(c=>structuredClone(c.summary))}
export function getCourseDetail(id:string):CourseDetail|null{const c=getCourseDefinition(id);return c?{...c.summary,objectives:c.objectives,prerequisites:c.prerequisites,selfLearningBoundary:c.selfLearningBoundary,stepPreviews:c.steps.map(s=>({id:s.id,title:s.title,phase:s.phase}))}:null}
export function buildCoursePlan(id:string,raw:CourseOptions):CoursePlan & {courseId:CourseId}{
 const options=z.object({presentationPreference:z.enum(['show_first','try_first']),density:z.enum(['one_action','compact'])}).strict().parse(raw),c=getCourseDefinition(id);if(!c)throw Error('course_not_found');
 const follow=c.steps.filter(s=>!['try','example'].some(name=>s.id===`${id}:${name}`));
 const order=options.presentationPreference==='show_first'?['example','try']:['try','example'];
 return{schemaVersion:1,catalogVersion:COURSE_MARKET_VERSION,courseId:c.summary.id,courseVersion:c.summary.version,...options,summary:c.summary,objectives:c.objectives,prerequisites:c.prerequisites,selfLearningBoundary:c.selfLearningBoundary,steps:[...order.map(name=>c.steps.find(s=>s.id===`${id}:${name}`)!),...follow]};
}
/** Only the requested current step is projected; service owns cursor checks. */
export function getStudentStep(plan:CoursePlan,stepId:string):StudentStep|null{
 const s=plan.steps.find(s=>s.id===stepId);if(!s)return null;
 return{id:s.id,title:s.title,phase:s.phase,text:plan.density==='one_action'?[...s.text]:[s.text.join('\n\n')],visual:structuredClone(s.visual),interaction:structuredClone(s.interaction),presentation:{density:plan.density,expression:'point_or_number'},notice:s.phase==='instruction'?'这是学习示范，看过后再试同题会保留示范记录。':s.phase==='check'?'先留下自己的选择；需要帮助可以点，帮助会如实记录。':'可以按自己的想法试；太累时可以保存休息。'};
}
export function getStepHelp(plan:CoursePlan,stepId:string,level:'P'|'E'):StepHelp|null{
 if(level!=='P'&&level!=='E')throw Error('course_help_level_invalid');const step=plan.steps.find(s=>s.id===stepId);return step?.help?structuredClone(step.help[level]):null;
}
/** Convenience for content inspection only; persisted sessions grade their plan. */
export function gradeAnswer(courseId:string,stepId:string,raw:unknown){return gradeStepAnswer(buildCoursePlan(courseId,{presentationPreference:'try_first',density:'one_action'}),stepId,raw)}
