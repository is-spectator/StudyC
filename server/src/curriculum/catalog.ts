import {courseIdSchema,type AnswerRule,type CourseDefinition,type CourseId,type CourseVisual,type CourseStepDefinition,type CourseInteraction,type VisualObject,type VisualObjectKind} from './contracts.js';

const objects=(prefix:string,kind:VisualObjectKind,count:number,color:VisualObject['color']='blue',size:VisualObject['size']='medium')=>Array.from({length:count},(_,i)=>({id:`${prefix}${i+1}`,kind,label:`${i+1}`,color,size}));
const group=(id:string,label:string,items:VisualObject[])=>({id,label,objects:items});
const picture=(kind:CourseVisual['kind'],layout:CourseVisual['layout'],groups:CourseVisual['groups'],caption:string):CourseVisual=>({kind,layout,groups,caption});
const choices=(prompt:string,labels:string[]):CourseInteraction=>({kind:'choice',prompt,options:labels.map((label,i)=>({id:['left','right','same'][i]!,label}))});
const number=(prompt:string):CourseInteraction=>({kind:'number',prompt,min:0,max:5});
function task(course:CourseId,name:'try'|'practice'|'sphere'|'transfer',title:string,text:string[],visual:CourseVisual,interaction:CourseInteraction,rule:AnswerRule,P:string,E:string):CourseStepDefinition{
 const id=`${course}:${name}`;return{id,title,phase:name==='transfer'?'check':'practice',text,visual,interaction,rule,help:{P:{id:`${id}:P`,level:'P',text:P},E:{id:`${id}:E`,level:'E',text:E}},teachesStepId:null};
}
function example(course:CourseId,title:string,text:string[],visual:CourseVisual):CourseStepDefinition{return{id:`${course}:example`,title,phase:'instruction',text,visual,interaction:null,rule:null,help:null,teachesStepId:`${course}:try`}}
function finish(course:CourseId,text:string[]):CourseStepDefinition{return{id:`${course}:finish`,title:'这一小课到这里',phase:'finish',text,visual:null,interaction:null,rule:null,help:null,teachesStepId:null}}
function course(id:CourseId,title:string,subtitle:string,coverKind:CourseVisual['kind'],objectives:string[],prerequisites:string[],steps:CourseStepDefinition[]):CourseDefinition{return{summary:{id,version:1,title,subtitle,subject:'math',level:'小学起步',estimatedMinutes:8,topics:objectives,maturity:'reviewed_sample',maturityLabel:'审核样板·试用',coverKind},objectives,prerequisites,selfLearningBoundary:'短句、图形和点选用于自主尝试；需能理解屏幕短句或使用可用的朗读。初次操作可请成人协助启动，题目由系统核对，无需家长批改。遇到持续不理解可保存休息。',steps}}

function comparison():CourseDefinition{
 const id='compare-quantities-v1' as const;
 const first=picture('animals','rows',[group('left','小兔',objects('r','rabbit',3,'purple','large')),group('right','苹果',objects('a','apple',4,'red','small'))],'两行物体；每个图案表示一个物体。');
 const equal=picture('animals','rows',[group('left','小熊',objects('b','bear',4,'orange')),group('right','苹果',objects('p','apple',4,'red'))],'两行物体；比较个数，不比较占了多大的地方。');
 const transfer=picture('fruits','rows',[group('left','梨',objects('t','pear',5,'green','small')),group('right','苹果',objects('s','apple',3,'red','large'))],'换一组物体，再比较个数。');
 return course(id,'比多少','给小动物分水果，用一一对应比较个数。','animals',['把两组物体一个对一个配起来','区分更多、更少和同样多'],['能逐个指出少量物体'],[
  task(id,'try','你先比一比',['哪一组的个数更多？','点选你的答案。不确定时可以选择帮助。'],first,choices('哪一组更多？',['小兔更多','苹果更多','同样多']),{kind:'choice',correctChoiceId:'right',misconception:'quantity_comparison'},'让每只小兔找一个苹果。看看哪一边还有没配到的。','3只小兔分别配3个苹果，苹果还剩1个。所以苹果更多。大小不同不改变个数。'),
  example(id,'一个对一个来看',['让每只小兔找一个苹果。','3只小兔都配到了，苹果还剩1个。','有剩下的这一组更多，所以苹果更多。','比较的是个数，不是物体画得多大。'],first),
  task(id,'practice','有没有剩下的',['每只小熊分一个苹果。','哪一组的个数更多？也可以选同样多。'],equal,choices('选出你的判断。',['小熊更多','苹果更多','同样多']),{kind:'choice',correctChoiceId:'same',misconception:'quantity_comparison'},'一个小熊配一个苹果。两边有没有哪一个没有配到？','4只小熊和4个苹果一个对一个配好，两边都没有剩下，所以同样多。'),
  task(id,'transfer','换成梨再试一次',['这次换了物体，大小也不同。','哪一组的个数更多？先留下自己的选择。'],transfer,choices('哪一组更多？',['梨更多','苹果更多','同样多']),{kind:'choice',correctChoiceId:'left',misconception:'quantity_comparison'},'可以仍然一个对一个配。不要只看谁画得大。','5个梨与3个苹果配对后，梨还剩2个，所以梨更多。苹果画得大，也不会变成个数多。'),
  finish(id,['这一课到这里。','以后遇到两组东西，可以试试一个对一个配。','做过的题和用过的帮助会分别保存；需要时还可以换图再试。']),
 ]);
}
function composition():CourseDefinition{
 const id='compose-five-v1' as const;
 const first=picture('counters','groups',[group('left','左边',objects('l','counter',2,'blue')),group('right','右边',objects('r','counter',3,'orange'))],'这5颗圆片分在两边，每颗只出现一次。');
 const practice=picture('counters','groups',[group('whole','待分的5颗',objects('w','counter',5,'purple'))],'把这一组5颗分到左右两边；没有放圆片的一边用0表示。');
 const transfer=picture('fruits','groups',[group('left','左边',objects('l','pear',1,'green')),group('right','右边',objects('r','pear',4,'green'))],'梨一共5个，已经分在左右两边。');
 return course(id,'5的分与合','分开还是5颗，把部分与整体连起来。','counters',['把5分成两个部分','检查两个部分合起来仍是5'],['能逐个数到5'],[
  task(id,'try','右边有几颗',['一共有5颗圆片。','左边放了2颗，其余在右边。','右边有几颗？可以点着数。'],first,number('右边有几颗？'),{kind:'number',expected:3,misconception:'part_whole'},'只数右边这一部分，再看看两边合起来有没有漏掉。','左边2颗，右边3颗。两边合起来是5颗，所以右边填3。'),
  example(id,'分开了，总数不变',['先看这一组5颗圆片。','分到左边2颗、右边3颗，每颗只放一次。','2颗和3颗合起来，还是原来的5颗。','一边没有圆片时，用0表示；0颗和5颗合起来也是5颗。'],first),
  task(id,'practice','你来分这5颗',['把5颗圆片分成两部分。','你决定左边和右边各有几颗。','每颗只用一次，不能漏掉；一边也可以没有。'],practice,{kind:'allocation',prompt:'给左右两边选数量。',total:5,leftLabel:'左边',rightLabel:'右边'},{kind:'allocation',total:5,misconception:'part_whole'},'先数左边，再接着数右边。合起来是不是仍和原来一样多？','一种分法是左边2颗、右边3颗；也能左边1颗、右边4颗。只要两边合起来恰好5颗、没有多用或漏掉，就是一种分法。'),
  task(id,'transfer','换成梨来核对',['一共有5个梨。','左边有1个，其余在右边。','右边有几个？先留下自己的答案。'],transfer,number('右边有几个梨？'),{kind:'number',expected:4,misconception:'part_whole'},'看看一共的梨分成了哪两部分。可以点着数右边。','左边1个，右边4个。1和4合起来是5，所以右边填4。'),
  finish(id,['这一小课结束了。','分开后，可以再合起来检查有没有多用或漏掉。','不同的分法可以都成立；记录只描述你这次的作答。']),
 ]);
}
function addition():CourseDefinition{
 const id='add-within-five-v1' as const;
 const first=picture('animals','scene',[group('before','原来',objects('b','bear',2,'orange')),group('join','又来',objects('j','bear',1,'purple'))],'原来的一组和又来的一组没有重复的物体。');
 const practice=picture('fruits','groups',[group('before','原来',objects('p','apple',1,'red')),group('join','又放入',objects('q','apple',3,'green'))],'把两组苹果合起来，每个只数一次。');
 const transfer=picture('counters','groups',[group('before','蓝圆片',objects('u','counter',3,'blue')),group('join','橙圆片',objects('v','counter',2,'orange'))],'两组圆片放到一起。颜色不会改变个数。');
 return course(id,'5以内加法','两组放在一起，从图连接到加法。','fruits',['把两个部分合起来确定总数','读懂加号表示合起来'],['能逐个数到5'],[
  task(id,'try','一共来了几只',['原来有2只小熊，又来了1只。','现在一共有几只？'],first,number('现在一共有几只小熊？'),{kind:'number',expected:3,misconception:'addition'},'把原来的一组和又来的一组看成一大组。每只只数一次。','原来2只，又来1只，合起来是3只。可以记成2＋1＝3。'),
  example(id,'合起来，用加号',['原来2只，又来1只。','把两组放在一起数：1、2、3。','一共3只，可以写成2＋1＝3。','加号表示合起来，等号两边表示同样多。'],first),
  task(id,'practice','苹果合起来',['原来有1个苹果，又放进3个。','现在一共有几个？'],practice,number('一共有几个苹果？'),{kind:'number',expected:4,misconception:'addition'},'指过一边后，再把另一边接着数进去。不要漏掉其中一组。','原来1个，再放进3个，合起来是4个。可以记成1＋3＝4。'),
  task(id,'transfer','颜色变了，仍然合起来',['有3颗蓝圆片和2颗橙圆片。','放到一起，一共有几颗？先留下自己的答案。'],transfer,number('合起来一共有几颗？'),{kind:'number',expected:5,misconception:'addition'},'颜色分成两组，但求的是合起来的个数。可以从一边接着数。','3颗蓝圆片和2颗橙圆片合起来是5颗。可以记成3＋2＝5。'),
  finish(id,['这一小课到这里。','以后看到“合起来一共”，可以想想两组怎样组成一个大组。','数值正确只说明这一题的结果对上了；需要时还会留下操作过程。']),
 ]);
}
function solids():CourseDefinition{
 const id='solid-shapes-v1' as const;
 const shape=(id:string,kind:VisualObjectKind,color:VisualObject['color'],size:VisualObject['size']='medium'):VisualObject=>({id,kind,color,size,label:id.toUpperCase()});
 const first=picture('shapes','scene',[group('objects','看形状',[shape('a','cube','blue'),shape('b','cuboid','orange'),shape('c','sphere','green'),shape('d','cylinder','purple')])],'画的是立体物体，可以看到它们的形状；不是只看平面轮廓。');
 const teaching=structuredClone(first);for(const o of teaching.groups[0]!.objects)o.label=({cube:'正方体',cuboid:'长方体',sphere:'球',cylinder:'圆柱'} as Record<string,string>)[o.kind]!;
 const practice=picture('shapes','scene',[group('objects','找同类',[shape('e','cube','green','small'),shape('f','sphere','red'),shape('g','cuboid','blue'),shape('h','cube','purple','large')])],'颜色和大小不同，可以仍是同一种形状。');
 const spheres=picture('shapes','scene',[group('objects','找圆鼓鼓的球',[shape('p','sphere','blue','small'),shape('q','cube','green'),shape('r','cylinder','red'),shape('s','sphere','orange','large')])],'球的大小和颜色不同；观察整体形状。');
 const transfer=picture('shapes','scene',[group('objects','再认一组',[shape('j','cylinder','green','small'),shape('k','sphere','orange','large'),shape('m','cube','red'),shape('n','cylinder','blue','large')])],'大小和颜色各不相同的立体物体。');
 const selection=(prompt:string,v:CourseVisual):CourseInteraction=>({kind:'selection',prompt,selectableIds:v.groups.flatMap(g=>g.objects.map(o=>o.id))});
 return course(id,'认识常见立体图形','观察正方体、长方体、球和圆柱。','shapes',['从立体外形认出正方体、长方体、球和圆柱','不让颜色、大小代替形状判断'],['能点选屏幕上的物体'],[
  task(id,'try','先找正方体',['看这些立体物体。','点出所有正方体。可以点选，也可以取消再选。'],first,selection('选出所有正方体。',first),{kind:'selection',correctObjectIds:['a'],misconception:'shape_identification'},'看物体的整体形状。像方方的骰子那样，各个方向一样长的，属于这里要找的形状。','A是正方体。B画成长长的长方体，C是球，D是圆柱。这道题选A。'),
  example(id,'认识这四种形状',['正方体像方方的骰子。','长方体可以像长长的纸盒。','球像皮球，表面圆鼓鼓的。','圆柱像直直的罐子，上下各有一个平平的圆。','这里分别认识这些名称；颜色和大小不能代替形状。'],teaching),
  task(id,'practice','找长长的纸盒形状',['这组物体里，哪个像长长的纸盒？','点出那个画成长长的长方体。'],practice,selection('选出像长长纸盒的那一个。',practice),{kind:'selection',correctObjectIds:['g'],misconception:'shape_identification'},'不只看颜色或正面。看整个物体，哪一个画得长长的，像例子中的纸盒？','G画成长长的长方体，像长长的纸盒。E和H画成各个方向一样长的正方体，F是球。这道题选G。'),
  task(id,'sphere','找出所有球',['球也有大有小，颜色也可以不同。','点出所有球。'],spheres,selection('选出所有球。',spheres),{kind:'selection',correctObjectIds:['p','s'],misconception:'shape_identification'},'球的表面圆鼓鼓的，没有圆柱那样上下平平的圆。看整体，不只看一个圆形轮廓。','P和S都是球。Q是正方体，R是圆柱。这道题选P和S。'),
  task(id,'transfer','这次找圆柱',['换一个目标。','点出所有圆柱。先留下自己的选择。'],transfer,selection('选出所有圆柱。',transfer),{kind:'selection',correctObjectIds:['j','n'],misconception:'shape_identification'},'圆柱上下各有一个平平的圆。球也可能滚动，所以不能只靠会不会滚判断。','J和N都是圆柱。K是球，M是正方体。大小和颜色不同，不改变J和N的圆柱形状。'),
  finish(id,['这一课到这里。','下次可以观察身边物体的整体形状。','屏幕里的图是示意图；不清楚时可以保存，换一个看得清的例子再观察。']),
 ]);
}

const factories:Record<CourseId,()=>CourseDefinition>={'compare-quantities-v1':comparison,'compose-five-v1':composition,'add-within-five-v1':addition,'solid-shapes-v1':solids};
export function getCourseDefinition(id:string):CourseDefinition|null{const parsed=courseIdSchema.safeParse(id);return parsed.success?factories[parsed.data]():null}
export function courseDefinitions():CourseDefinition[]{return Object.values(factories).map(factory=>factory())}
