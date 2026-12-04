import {z} from 'zod';

export const COURSE_MARKET_VERSION='course-market-v1' as const;
export const courseIdSchema=z.enum(['compare-quantities-v1','compose-five-v1','add-within-five-v1','solid-shapes-v1']);
export type CourseId=z.infer<typeof courseIdSchema>;
export type CoursePhase='instruction'|'practice'|'check'|'finish';
export type CourseDensity='one_action'|'compact';
export interface CourseOptions {presentationPreference:'show_first'|'try_first';density:CourseDensity}
export type VisualObjectKind='rabbit'|'bear'|'apple'|'pear'|'counter'|'cube'|'cuboid'|'sphere'|'cylinder';
export interface VisualObject {id:string;kind:VisualObjectKind;label:string;color:'blue'|'orange'|'green'|'purple'|'red';size:'small'|'medium'|'large'}
export interface CourseVisual {kind:'animals'|'fruits'|'counters'|'shapes';layout:'rows'|'groups'|'scene';groups:{id:string;label:string;objects:VisualObject[]}[];caption:string}
export type CourseInteraction=
 |{kind:'choice';prompt:string;options:{id:string;label:string}[]}
 |{kind:'number';prompt:string;min:number;max:number}
 |{kind:'allocation';prompt:string;total:number;leftLabel:string;rightLabel:string}
 |{kind:'selection';prompt:string;selectableIds:string[]};
export const courseAnswerSchema=z.discriminatedUnion('kind',[
 z.object({kind:z.literal('choice'),choiceId:z.string().min(1).max(80)}).strict(),
 z.object({kind:z.literal('number'),value:z.number().int().min(0).max(100)}).strict(),
 z.object({kind:z.literal('allocation'),left:z.number().int().min(0).max(100),right:z.number().int().min(0).max(100)}).strict(),
 z.object({kind:z.literal('selection'),objectIds:z.array(z.string().min(1).max(80)).max(30)}).strict(),
]);
export type CourseAnswer=z.infer<typeof courseAnswerSchema>;
export interface CourseSummary {id:CourseId;version:1;title:string;subtitle:string;subject:'math';level:'小学起步';estimatedMinutes:number;topics:string[];maturity:'reviewed_sample';maturityLabel:'审核样板·试用';coverKind:CourseVisual['kind']}
export interface CourseDetail extends CourseSummary {objectives:string[];prerequisites:string[];selfLearningBoundary:string;stepPreviews:{id:string;title:string;phase:CoursePhase}[]}
export interface StudentStep {id:string;title:string;phase:CoursePhase;text:string[];visual:CourseVisual|null;interaction:CourseInteraction|null;presentation:{density:CourseDensity;expression:'point_or_number'};notice:string}
export interface StepHelp {id:string;level:'P'|'E';text:string;visual?:CourseVisual}
export type MisconceptionCode='quantity_comparison'|'part_whole'|'addition'|'shape_identification';
/** Private rules stay in the frozen server snapshot, never in StudentStep. */
export type AnswerRule=
 |{kind:'choice';correctChoiceId:string;misconception:MisconceptionCode}
 |{kind:'number';expected:number;misconception:MisconceptionCode}
 |{kind:'allocation';total:number;misconception:MisconceptionCode}
 |{kind:'selection';correctObjectIds:string[];misconception:MisconceptionCode};
export interface CourseStepDefinition {id:string;title:string;phase:CoursePhase;text:string[];visual:CourseVisual|null;interaction:CourseInteraction|null;rule:AnswerRule|null;help:{P:StepHelp;E:StepHelp}|null;teachesStepId:string|null}
export interface CourseDefinition {summary:CourseSummary;objectives:string[];prerequisites:string[];selfLearningBoundary:string;steps:CourseStepDefinition[]}
/** Entire JSON is PRIVATE. Persist this snapshot, then project one step. */
export interface MaterialCourseOrigin {ruleVersion:'ks-004.material.v1';templateId:CourseId;bodySha256:string;recipeVersion:'reviewed-variants.v1';variantKey:string;knowledgeIds:string[]}
export interface CoursePlan extends CourseOptions {schemaVersion:1;catalogVersion:typeof COURSE_MARKET_VERSION;courseId:string;courseVersion:1;summary:CourseSummary;objectives:string[];prerequisites:string[];selfLearningBoundary:string;steps:CourseStepDefinition[];materialOrigin?:MaterialCourseOrigin}
export interface AnswerGrade {status:'correct'|'incorrect'|'unanswered'|'invalid';checks:{response:'correct'|'incorrect'|'unobserved'|'invalid'};feedback:string;misconception:MisconceptionCode|null;remediationId:string|null;advanceAllowed:boolean}
