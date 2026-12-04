import {z} from 'zod';
import {buildCoursePlan} from './index.js';
import {courseIdSchema,type CourseId,type CourseOptions,type CoursePlan,type CourseStepDefinition,type CourseVisual,type CourseInteraction,type AnswerRule,type VisualObject,type VisualObjectKind} from './contracts.js';
import {courseContentHash} from '../teaching/segment-course-template.js';

export const MATERIAL_COURSE_RULE_VERSION='ks-004.material.v1' as const;
export interface MaterialQuote {start:number;end:number;text:string}
export interface MaterialKnowledgeLink {knowledgeId:string;title:string;reason:string;quotes:MaterialQuote[];templateId:CourseId|null}
const titles={
 'math-1a-u01-02':'比大小（=、>、<）','math-1a-u01-04':'2～5各数的分与合','math-1a-u01-05':'加法的初步认识',
 'math-1a-u03-01':'初识长方体与正方体','math-1a-u03-02':'初识圆柱与球',
 'math-2a-u01-04':'认识线段','studyc-count-segments':'有序数线段',
} as const;
type KnownId=keyof typeof titles;
const targetIds:Record<CourseId,KnownId[]>={
 'compare-quantities-v1':['math-1a-u01-02'],'compose-five-v1':['math-1a-u01-04'],'add-within-five-v1':['math-1a-u01-05'],
 'solid-shapes-v1':['math-1a-u03-01','math-1a-u03-02'],
};
const validBody=(body:unknown):body is string=>typeof body==='string'&&body.length>0&&body.length<=1048576&&!body.includes('\0');
const comparison=/比多少|比较(?:两组)?(?:物体的)?(?:数量|个数)|一一对应|同样多|比大小/g;
const composition=/(?:5|五)的(?:分与合|分解|组成)|把(?:5|五)(?:个|颗)?[^。\n]{0,12}分成|(?:5|五)可以分成/g;
const addition=/(?:5|五)以内(?:的)?加法/g;
const solidDomain=/立体图形|立体形状/g;
function locations(body:string,pattern:RegExp):{start:number;end:number}[]{return [...body.matchAll(pattern)].slice(0,3).map(m=>({start:m.index!,end:m.index!+m[0].length}));}
function quote(body:string,range:{start:number;end:number}):MaterialQuote {
 const start=Math.max(0,range.start-25),end=Math.min(body.length,range.end+40);
 return{start,end,text:body.slice(start,end)};
}
interface SumSource {a:number;b:number;result:number|null;start:number;end:number}
function sums(body:string):SumSource[]{
 const result:SumSource[]=[];
 // Whole unsigned integer tokens only: no accidental suffix of 15, decimal,
 // negative number, chained arithmetic, multiplication or exponent expression.
 const re=/(?<![\d.\-−+＋×*÷/^])([0-9]{1,3})\s*[+＋]\s*([0-9]{1,3})(?![\d.×*÷/^])/g;
 for(const m of body.matchAll(re)){
  const after=body.slice(m.index!+m[0].length),before=body.slice(Math.max(0,m.index!-4),m.index!);
  if(/^\s*[+＋×*÷/^]/.test(after)||/[\d.\-−+＋×*÷/^]\s*$/.test(before))continue;
  const rhs=/^\s*[=＝]\s*([\-−]?\d+(?:\.\d+)?)/.exec(after);
  if(rhs&&/^\s*[+＋×*÷/^]/.test(after.slice(rhs[0].length)))continue;
  result.push({a:Number(m[1]),b:Number(m[2]),result:rhs?Number(rhs[1]!.replace('−','-')):null,start:m.index!,end:m.index!+m[0].length+(rhs?.[0].length??0)});
 }
 return result;
}
const bounded=(s:SumSource)=>s.a<=5&&s.b<=5&&s.a+s.b<=5;
const pairKey=(a:number,b:number)=>[a,b].sort((x,y)=>x-y).join('+');
function shapesScope(body:string){return locations(body,solidDomain).length>0||['正方体','长方体','球','圆柱'].every(word=>body.includes(word));}

/** Relates only explicit body passages. This is content coverage, never child
 * evidence, and does not assert that a statement in the source is correct. */
export function analyzeMaterialKnowledge(body:string):MaterialKnowledgeLink[]{
 if(!validBody(body))return[];
 const links:MaterialKnowledgeLink[]=[];
 function add(id:KnownId,ranges:{start:number;end:number}[],templateId:CourseId|null,reason:string){
  if(!ranges.length)return;
  const seen=new Set<string>(),quotes=ranges.map(r=>quote(body,r)).filter(q=>{const key=q.start+':'+q.end;if(seen.has(key))return false;seen.add(key);return true;}).slice(0,3);
  links.push({knowledgeId:id,title:titles[id],reason,quotes,templateId});
 }
 add('math-1a-u01-02',locations(body,comparison),'compare-quantities-v1','正文明确涉及两组个数或大小的比较；这只是资料关联，不代表孩子已经会比较。');
 add('math-1a-u01-04',locations(body,composition),'compose-five-v1','正文涉及5的分与合；该资料不能替代整个2～5分与合目标的学习验证。');
 const expressions=sums(body).filter(bounded);
 add('math-1a-u01-05',[...locations(body,addition),...expressions],'add-within-five-v1','正文涉及5以内加法；资料中的答案与讲解不作为孩子的独立作答。');
 const domain=locations(body,solidDomain),template=shapesScope(body)?'solid-shapes-v1' as const:null;
 add('math-1a-u03-01',[...domain,...locations(body,/长方体|正方体/g)],template,'正文涉及立体形状；是否能辨认，仍需要孩子实际观察与作答。');
 add('math-1a-u03-02',[...domain,...locations(body,/圆柱|球体|球形|(?:认识|辨认|识别|找出|所有|是|和|与|、|，|,|及|的)球/g)],template,'正文涉及圆柱或球的形状；内容出现不产生掌握证据。');
 add('math-2a-u01-04',locations(body,/线段/g),null,'正文提到线段；仅凭文字或OCR不能可靠恢复题图，暂不自动生成几何判断题。');
 add('studyc-count-segments',locations(body,/线段计数|(?:有序)?数线段|(?:多少|几|\d+)条线段|线段(?:的)?(?:总条数|条数|总数)/g),null,'正文涉及线段计数；来源图形和解析不能直接充当新的独立验证。');
 return links;
}

const pairs:[number,number][]=[];for(let a=0;a<=5;a++)for(let b=a;b<=5-a;b++)pairs.push([a,b]);
function additionRecipes(body:string):[number,number][]{
 const used=new Set(sums(body).filter(bounded).map(s=>pairKey(s.a,s.b))),available=pairs.filter(([a,b])=>a+b>0&&!used.has(pairKey(a,b)));
 return available;
}
export function materialCourseAvailability(body:string,templateId:CourseId):{available:boolean;reason:string}{
 if(!validBody(body))return{available:false,reason:'资料正文暂时无法可靠读取，请先核对文字。'};
 if(!courseIdSchema.safeParse(templateId).success)return{available:false,reason:'这类知识还没有可核对答案的课程。'};
 const linked=analyzeMaterialKnowledge(body);
 if(!targetIds[templateId].every(id=>linked.some(l=>l.knowledgeId===id&&l.templateId===templateId)))return{available:false,reason:templateId==='solid-shapes-v1'?'资料尚未明确覆盖这节课的四种立体形状，可先核对或补充相关内容。':'资料还没有明确覆盖这门小课的数学范围，可先核对或补充正文。'};
 if(templateId==='add-within-five-v1'){
  if(sums(body).filter(bounded).some(s=>s.result!==null&&s.result!==s.a+s.b))return{available:false,reason:'资料中的5以内加法等式存在不一致，请先核对原文，再生成课程。'};
  if(additionRecipes(body).length<3)return{available:false,reason:'这份资料已包含当前可用的加法题型，暂时不足以安排三道不同的后续题。'};
 }
 return{available:true,reason:'可按资料涉及的数学范围，组合已审核的图形与操作题。有限题型可能与之前学过的相同，实际答题和帮助会分别记录。'};
}

const objects=(prefix:string,kind:VisualObjectKind,count:number,color:VisualObject['color']='blue',size:VisualObject['size']='medium'):VisualObject[]=>Array.from({length:count},(_,i)=>({id:`${prefix}${i+1}`,kind,label:String(i+1),color,size}));
const group=(id:string,label:string,items:VisualObject[])=>({id,label,objects:items});
const visual=(kind:CourseVisual['kind'],layout:CourseVisual['layout'],groups:CourseVisual['groups'],caption:string):CourseVisual=>({kind,layout,groups,caption});
const number=(prompt:string):CourseInteraction=>({kind:'number',prompt,min:0,max:5});
function task(template:CourseId,suffix:string,title:string,text:string[],v:CourseVisual,interaction:CourseInteraction,rule:AnswerRule,P:string,E:string):CourseStepDefinition{
 const id=`${template}:${suffix}`;return{id,title,phase:suffix==='transfer'?'check':'practice',text,visual:v,interaction,rule,help:{P:{id:id+':P',level:'P',text:P},E:{id:id+':E',level:'E',text:E}},teachesStepId:null};
}
function numericPlans(template:Exclude<CourseId,'solid-shapes-v1'>,seed:number,body:string):CourseStepDefinition[]{
 if(template==='add-within-five-v1'){
  const bank=additionRecipes(body),ordered=[...bank.slice(seed%bank.length),...bank.slice(0,seed%bank.length)];
  return ['try','practice','transfer'].map((suffix,index)=>{
   const [a,b]=ordered[index]!,kind=(['bear','apple','counter'] as const)[index]!,noun=['只小熊','个苹果','颗圆片'][index]!;
   const v=visual(index===0?'animals':index===1?'fruits':'counters','groups',[group('before','原来',objects('b',kind,a,'blue')),group('join','又来',objects('j',kind,b,'orange'))],'两组互不重叠；没有物体的一组表示0。');
   return task(template,suffix,index===0?'两组放到一起':index===1?'换一组再算一算':'再看一个合起来的问题',[`原来有${a}${noun}，又来了${b}${noun}。`,'合起来一共有多少？先留下自己的想法。'],v,number(`合起来一共有多少${noun.startsWith('只')?'只':noun.startsWith('个')?'个':'颗'}？`),{kind:'number',expected:a+b,misconception:'addition'},'把两组看作一整组，每个物体只数一次；空的一组没有增加物体。',`原来${a}，又来${b}，合起来是${a+b}。可以记成${a}＋${b}＝${a+b}。`);
  });
 }
 if(template==='compare-quantities-v1'){
  const banks:[number,number][][]=[[[2,5],[3,3],[4,1]],[[4,2],[2,2],[1,3]],[[1,4],[5,5],[3,2]]];
  return banks[seed%banks.length]!.map(([a,b],index)=>{
   const left=index===1?'小熊':'梨',kind=index===1?'bear':'pear',correct=a===b?'same':a>b?'left':'right';
   const v=visual(index===1?'animals':'fruits','rows',[group('left',left,objects('l',kind,a,'green',index===2?'large':'small')),group('right','苹果',objects('r','apple',b,'red',index===2?'small':'large'))],'每个图案表示一个物体；比较个数，不比较大小。');
   return task(template,['try','practice','transfer'][index]!,index===0?'哪一边的个数多':index===1?'有没有哪边剩下':'换一组继续比较',['把两组一个对一个配起来。','哪一组的个数更多？也可以选同样多。'],v,{kind:'choice',prompt:'请选择你的判断。',options:[{id:'left',label:left+'更多'},{id:'right',label:'苹果更多'},{id:'same',label:'同样多'}]},{kind:'choice',correctChoiceId:correct,misconception:'quantity_comparison'},'一个左边的物体配一个右边的物体。看看哪边还有没有配到的。',`左边${a}个，右边${b}个。${a===b?'一一配好后两边都没有剩下，所以同样多。':a>b?`左边还剩${a-b}个，所以${left}更多。`:`右边还剩${b-a}个，所以苹果更多。`}画得大或小不改变个数。`);
  });
 }
 const lefts=[1,3,4,0],a=lefts[seed%lefts.length]!,b=lefts[(seed+1)%lefts.length]!;
 return ['try','practice','transfer'].map((suffix,index)=>{
  if(index===1){const v=visual('counters','groups',[group('whole','待分的5颗',objects('w','counter',5,'purple'))],'把5颗圆片分在左右两边，每颗只用一次。');return task(template,suffix,'你来分成两部分',['把5颗圆片分到两边。','每颗只用一次；没有圆片的一边用0表示。'],v,{kind:'allocation',prompt:'左右两边各放几颗？',total:5,leftLabel:'左边',rightLabel:'右边'},{kind:'allocation',total:5,misconception:'part_whole'},'先数一边，再把另一边接着数完，合起来是不是仍然5颗？','例如左边1颗、右边4颗，也可以左边3颗、右边2颗。两边合起来恰好5颗，没有多用或漏掉，就是一种分法。');}
  const left=index===0?a:b,right=5-left,kind=index===0?'counter':'pear',noun=index===0?'颗圆片':'个梨';
  const v=visual(index===0?'counters':'fruits','groups',[group('left','左边',objects('l',kind,left,'blue')),group('right','右边',objects('r',kind,right,'orange'))],'一共5个，分在左右两边；每个只出现一次。');
  return task(template,suffix,index===0?'找出另一部分':'换成梨再看看',[`一共有5${noun}，左边有${left}${noun}。`,'其余在右边，右边有多少？'],v,number('右边有多少？'),{kind:'number',expected:right,misconception:'part_whole'},'只看右边这一部分；再合起来检查有没有多用或漏掉。',`左边${left}，右边${right}，合起来是5。所以右边填${right}。`);
 });
}
function shapePlans(seed:number):CourseStepDefinition[]{
 const template='solid-shapes-v1' as const,targets=['cube','cuboid','sphere','cylinder'] as const,names={cube:'正方体',cuboid:'长方体',sphere:'球',cylinder:'圆柱'},hints={cube:'观察整体形状，找各个方向一样长、像方方骰子的物体。',cuboid:'观察整体，找画得长长的、像纸盒的物体。',sphere:'找表面圆鼓鼓的球，不是上下有两个平面圆的圆柱。',cylinder:'找上下各有一个平平圆面的形状，不只看能不能滚。'};
 return ['try','practice','sphere','transfer'].map((suffix,index)=>{
  const target=targets[index]!,order=[...targets.slice(seed%4),...targets.slice(0,seed%4)];
  const kinds=[...order,...(index>1?[target]:[])];
  const items=kinds.map((kind,i):VisualObject=>({id:'s'+(i+1),kind,label:String.fromCharCode(65+i),color:(['blue','orange','green','purple','red'] as const)[i]!,size:i%2?'small':'large'}));
  const v=visual('shapes','scene',[group('objects','观察整体形状',items)],'大小与颜色不同，不改变立体形状；字母只用于选择。'),correct=items.filter(o=>o.kind===target);
  return task(template,suffix,`找出所有${names[target]}`,['观察这些立体物体。',`点出所有${names[target]}，可以取消再选。`],v,{kind:'selection',prompt:`选出所有${names[target]}。`,selectableIds:items.map(o=>o.id)},{kind:'selection',correctObjectIds:correct.map(o=>o.id),misconception:'shape_identification'},hints[target],`${correct.map(o=>o.label).join('、')}画的是${names[target]}。${hints[target]}这道题选${correct.map(o=>o.label).join('和')}。`);
 });
}

/** Bounded, versioned composition from reviewed structures. No model-produced
 * answer keys or executable content enter the resulting course. */
export function buildMaterialCoursePlan(input:{id:string;templateId:CourseId;body:string;options:CourseOptions}):CoursePlan{
 if(!/^material-[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(input.id))throw Error('material_course_id_invalid');
 const templateId=courseIdSchema.parse(input.templateId),available=materialCourseAvailability(input.body,templateId);if(!available.available)throw Error(available.reason);
 const base=buildCoursePlan(templateId,input.options),bodySha256=courseContentHash(input.body),seed=parseInt(bodySha256.slice(0,8),16),tasks=templateId==='solid-shapes-v1'?shapePlans(seed):numericPlans(templateId,seed,input.body);
 const first=tasks[0]!,originalExample=base.steps.find(s=>s.phase==='instruction')!;
 const example:CourseStepDefinition=templateId==='solid-shapes-v1'?{...originalExample,teachesStepId:first.id}:{...originalExample,text:[first.help!.P.text,first.help!.E.text],visual:structuredClone(first.visual),teachesStepId:first.id};
 const finish:CourseStepDefinition={id:templateId+':finish',title:'这一小课到这里',phase:'finish',text:['本次作答与用过的帮助已经分别保存。','这些题来自有限的审核配方；做过或看过的题会按实际记录处理，不因为换了一份资料就算新的独立验证。'],visual:null,interaction:null,rule:null,help:null,teachesStepId:null};
 const firstSteps=input.options.presentationPreference==='show_first'?[example,first]:[first,example],title=({'compare-quantities-v1':'资料里的比多少小课','compose-five-v1':'资料里的5的分与合','add-within-five-v1':'资料里的加法小课','solid-shapes-v1':'资料里的立体形状小课'})[templateId];
 const plan:CoursePlan={...base,courseId:input.id,summary:{...base.summary,title,subtitle:'根据资料涉及的知识，练一组可以核对答案的小题。'},steps:[...firstSteps,...tasks.slice(1),finish],materialOrigin:{ruleVersion:MATERIAL_COURSE_RULE_VERSION,templateId,bodySha256,recipeVersion:'reviewed-variants.v1',variantKey:courseContentHash(tasks.map(s=>({id:s.id,visual:s.visual,rule:s.rule}))),knowledgeIds:[...targetIds[templateId]]}};
 return structuredClone(plan);
}
/** Complete reconstruction rejects even well-shaped but changed text, visuals,
 * options, mappings, private answer keys, or self-reported origin metadata. */
export function validateMaterialCoursePlan(plan:unknown,body:string,templateId:CourseId):plan is CoursePlan{
 try{
  const header=z.object({courseId:z.string(),presentationPreference:z.enum(['show_first','try_first']),density:z.enum(['one_action','compact'])}).passthrough().parse(plan);
  const expected=buildMaterialCoursePlan({id:header.courseId,templateId,body,options:{presentationPreference:header.presentationPreference,density:header.density}});
  return courseContentHash(expected)===courseContentHash(plan);
 }catch{return false;}
}
