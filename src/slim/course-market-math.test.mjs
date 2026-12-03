import test from 'node:test';
import assert from 'node:assert/strict';
import {allocationInventory,answerFitsStep,instructionPages,objectAccessibleName,pairedVisualRows} from './course-market-interaction.ts';
import {cmStep} from './course-market-fixtures.mjs';

// Presentation-only fixtures: catalog mathematics has independent server tests.
const courseIds=['compare-quantities-v1','compose-five-v1','add-within-five-v1','solid-shapes-v1'];
function step(course,name,mode='one_action'){
 const result=cmStep();result.id=`${course}:${name}`;result.presentation.density=mode;
 result.phase=name==='example'?'instruction':name==='transfer'?'check':'practice';
 result.text=name==='example'?['先看这一组。','每个物体只出现一次。','再看另一组。','我们一起核对两部分。']:['先看图里的物体。','留下自己的选择。'];
 if(mode==='compact')result.text=[result.text.join('\n\n')];
 const object=(id,kind='counter',label='1')=>({id,kind,label,color:'blue',size:'medium'});
 const group=(id,count,kind='counter')=>({id,label:id,objects:Array.from({length:count},(_,i)=>object(`${id}${i}`,kind,String(i+1)))});
 if(course==='compare-quantities-v1'){
  const [a,b]=name==='practice'?[4,4]:name==='transfer'?[5,3]:[3,4];result.visual={kind:'animals',layout:'rows',groups:[group('left',a,'rabbit'),group('right',b,'apple')],caption:'两组物体'};
 }else if(course==='compose-five-v1'){
  result.visual={kind:'counters',layout:'groups',groups:name==='practice'?[group('whole',5)]:[group('left',2),group('right',3)],caption:'五颗圆片'};
  result.interaction=name==='practice'?{kind:'allocation',prompt:'分成两部分',total:5,leftLabel:'左边',rightLabel:'右边'}:{kind:'number',prompt:'右边几颗',min:0,max:5};
 }else if(course==='add-within-five-v1')result.visual={kind:'animals',layout:'scene',groups:[group('left',2,'bear'),group('right',1,'bear')],caption:'两组物体'};
 else result.visual={kind:'shapes',layout:'scene',groups:[{id:'all',label:'看形状',objects:['cube','cuboid','sphere','cylinder'].map((kind,i)=>object(String(i),kind,name==='example'?['正方体','长方体','球','圆柱'][i]:String.fromCharCode(65+i)))}],caption:'立体物体'};
 return result;
}
test('every legal intermediate allocation conserves the original five unique tokens, including 0+5 and 2+3',()=>{
 const s=step('compose-five-v1','practice'),original=s.visual.groups.flatMap(g=>g.objects.map(o=>o.id)).sort();
 for(let left=0;left<=5;left++)for(let right=0;right<=5-left;right++){
  const answer={kind:'allocation',left,right},view=allocationInventory(s,answer),all=[...view.left,...view.right,...view.tray].map(o=>o.id);
  assert.equal(view.valid,true);assert.equal(view.left.length,left);assert.equal(view.right.length,right);assert.equal(view.tray.length,5-left-right);
  assert.equal(all.length,5);assert.equal(new Set(all).size,5);assert.deepEqual(all.sort(),original);assert.equal(answerFitsStep(s,answer),true);
 }
 for(const answer of [{kind:'allocation',left:0,right:5},{kind:'allocation',left:2,right:3}])assert.equal(allocationInventory(s,answer).tray.length,0);
});
test('placing and taking back changes ownership without cloning or losing a token',()=>{
 const s=step('compose-five-v1','practice');
 const states=[null,{kind:'allocation',left:1,right:0},{kind:'allocation',left:2,right:0},{kind:'allocation',left:2,right:3},{kind:'allocation',left:1,right:3},{kind:'allocation',left:0,right:5}];
 for(const answer of states){const v=allocationInventory(s,answer);assert.equal(v.left.length+v.right.length+v.tray.length,5)}
 assert.equal(allocationInventory(s,states[3]).left.length,2);assert.equal(allocationInventory(s,states[3]).right.length,3);
 assert.equal(allocationInventory(s,states[4]).tray.length,1);
});
test('invalid restored allocations cannot create extra or negative visible objects, and are marked for review',()=>{
 const s=step('compose-five-v1','practice');
 for(const answer of [{kind:'allocation',left:4,right:3},{kind:'allocation',left:-1,right:5},{kind:'allocation',left:1.5,right:2}]){
  const v=allocationInventory(s,answer);assert.equal(v.valid,false);assert.equal(v.tray.length,5);assert.equal(v.left.length+v.right.length,0);assert.equal(answerFitsStep(s,answer),false);
 }
 assert.equal(allocationInventory(step('add-within-five-v1','try'),null),null);
});
test('comparison rows align matching indices and represent the unmatched object as an object, not a hidden count',()=>{
 for(const name of ['try','practice','transfer']){
  const visual=step('compare-quantities-v1',name).visual,paired=pairedVisualRows(visual);
  assert.equal(paired.rows.length,2);assert.equal(paired.rows[0].slots.length,paired.columns);assert.equal(paired.rows[1].slots.length,paired.columns);
  paired.rows.forEach((row,index)=>{assert.deepEqual(row.slots.filter(Boolean).map(o=>o.id),visual.groups[index].objects.map(o=>o.id))});
  assert.equal(paired.rows.flatMap(r=>r.slots).filter(Boolean).length,visual.groups.reduce((n,g)=>n+g.objects.length,0));
 }
 const example=pairedVisualRows(step('compare-quantities-v1','example').visual);
 assert.equal(example.rows[0].slots[3],null);assert.equal(example.rows[1].slots[3].kind,'apple');
 assert.equal(pairedVisualRows(step('solid-shapes-v1','try').visual),null);
});
test('quantity objects have neutral accessible names, while shapes retain letters and teaching names',()=>{
 for(const id of courseIds)for(const name of ['try','example','practice','transfer']){
  const s=step(id,name);for(const object of s.visual.groups.flatMap(g=>g.objects)){
   const label=objectAccessibleName(object,s.visual.kind);
   if(s.visual.kind==='shapes')assert.equal(label,object.label);else {assert.doesNotMatch(label,/\d/);assert.notEqual(label,object.id);assert.ok(label.length>0)}
  }
 }
});
test('short task prompts remain complete and persistent, regardless of density',()=>{
 for(const id of courseIds)for(const name of ['try','practice','transfer']){
  const s=step(id,name);assert.deepEqual(instructionPages(s),[s.text.join('\n\n')]);
 }
});
test('only substantial teaching is paginated, in coherent pairs of clauses without changing or losing content',()=>{
 for(const id of courseIds){
  const s=step(id,'example'),pages=instructionPages(s);assert.ok(pages.length>1);assert.equal(pages.join('\n\n'),s.text.join('\n\n'));
  assert.ok(pages.every(page=>page.split('\n\n').length<=2));
  const compact=step(id,'example','compact');assert.deepEqual(instructionPages(compact),[compact.text.join('\n\n')]);
 }
 const short=step('compare-quantities-v1','example');short.text=['看这两组物体。','我们一起配一配。'];assert.equal(instructionPages(short).length,1);
});
