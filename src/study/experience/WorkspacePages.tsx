import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Archive, ArrowLeft, ArrowRight, BookOpen, Check, FileText, Highlighter, Layers, Plus, RotateCcw, Save, Search, Settings, UserRound } from 'lucide-react';
import { useAuth } from '../../auth/AuthProvider';
import { createStudyApi, type MaterialSummary, type TextMaterial } from '../api';
import { createExperienceApi, type Experience, type ExperienceInput, type ExperienceKind } from './api';
import SafeMarkdown from '../notes/SafeMarkdown';
import { materialPath, studySetPath } from '../routes';
import { useDraftGuard } from '../organization/useDraftGuard';
import { confirmStudyLeave } from '../navigation';
import './workspace-pages.css';
import ReadingGenerator from './ReadingGenerator';

// Hide only duplicate wrapper headings; retain the original saved text and snapshots.
function readingDisplay(body:string) {
  return body.replace(/(^|\n)(#[ \t]+([^\r\n]+))\r?\n(?:[ \t]*\r?\n)+#[ \t]+\3(?=\r?\n|$)/g,'$1$2');
}

const failure=(reason:unknown)=>reason instanceof Error ? reason.message:'这次操作未完成，请重试。';
const data=(item:Experience)=>item.data as Record<string,any>;
const stamp=(value:string)=>new Date(value).toLocaleDateString('zh-CN');
const isAbort=(reason:unknown)=>reason instanceof Error && reason.name === 'AbortError';
const uncertain=(reason:unknown)=>!isAbort(reason) && (!(reason as {status?:number})?.status || Number((reason as {status?:number}).status) >= 500);

/** Every rendered entity/page owns its writes; an older page cannot fill a newer one. */
function useEntries(kind:ExperienceKind,studySetId?:string,itemId?:string|null,pageKey='',archived=false) {
  const auth=useAuth(),api=useMemo(()=>createExperienceApi(auth.request),[auth.request]);
  const key=JSON.stringify([auth.user?.id,kind,studySetId,itemId,pageKey,archived]);
  const latestKey=useRef(key);latestKey.current=key;
  const lifetime=useRef(new AbortController()),lock=useRef(false);
  const [items,setItems]=useState<Experience[]>([]),[current,setCurrent]=useState<Experience|null>(null),[cursor,setCursor]=useState<string|null>(null),[loadedKey,setLoadedKey]=useState(key);
  const [loading,setLoading]=useState(true),[busy,setBusy]=useState(false),[error,setError]=useState(''),[revision,setRevision]=useState(0);
  const currentScope=()=>latestKey.current === key && !lifetime.current.signal.aborted;
  const signal=()=>latestKey.current === key ? lifetime.current.signal:AbortSignal.abort();
  useEffect(()=>{
    const controller=new AbortController();lifetime.current=controller;lock.current=false;setBusy(false);
    return()=>controller.abort();
  },[key]);
  useEffect(()=>{
    const controller=new AbortController();setLoadedKey(key);setLoading(true);setError('');setItems([]);setCurrent(null);setCursor(null);
    void Promise.all([api.list({kind,studySetId,archived},controller.signal),itemId ? api.get(itemId,controller.signal):Promise.resolve(null)]).then(([page,record])=>{
      if(controller.signal.aborted || latestKey.current !== key)return;
      if(record && (record.kind !== kind || record.studySetId !== (studySetId??null)))throw new Error('这个记录不属于当前页面。');
      setItems(page.items);setCursor(page.nextCursor);setCurrent(record);
    }).catch(reason=>{if(!controller.signal.aborted && latestKey.current === key && !isAbort(reason))setError(failure(reason));}).finally(()=>{if(!controller.signal.aborted && latestKey.current === key)setLoading(false);});
    return()=>controller.abort();
  },[api,key,kind,studySetId,itemId,archived,revision]);
  async function run(work:()=>Promise<void>) {
    if(lock.current || !currentScope() || auth.status !== 'authenticated')return;
    const controller=lifetime.current;
    lock.current=true;setBusy(true);setError('');
    const valid=()=>latestKey.current === key && lifetime.current === controller && !controller.signal.aborted;
    try {await work();}catch(reason){if(valid() && !isAbort(reason))setError(failure(reason));}finally{if(valid()){lock.current=false;setBusy(false);}}
  }
  const guardedCurrent=(value:Experience)=>{if(currentScope())setCurrent(value);};
  const upsert=(value:Experience)=>{if(currentScope())setItems(old=>[value,...old.filter(item=>item.id !== value.id)]);};
  const visible=loadedKey === key;
  return {api,items:visible ? items:[],current:visible ? current:null,cursor:visible ? cursor:null,loading:!visible || loading,busy:visible && busy,error:visible ? error:'',setError:(message:string)=>{if(currentScope())setError(message);},setCurrent:guardedCurrent,upsert,reload:()=>{if(currentScope())setRevision(value=>value+1);},run,signal,isCurrent:currentScope,scopeKey:key,
    loadMore:()=>run(async()=>{const page=await api.list({kind,studySetId,archived,cursor:cursor??undefined},signal());if(currentScope()){setItems(old=>[...old,...page.items.filter(item=>!old.some(previous=>previous.id === item.id))]);setCursor(page.nextCursor);}})};
}
type Entries=ReturnType<typeof useEntries>;

/** A lost response replays exactly the same input, not just its request ID. */
function useFrozenCreation(state:Entries) {
  const intent=useRef<ExperienceInput|null>(null),[pending,setPending]=useState(false);
  useEffect(()=>{intent.current=null;setPending(false);},[state.scopeKey]);
  async function submit(input:ExperienceInput|null,onSaved:(item:Experience)=>void) {
    if(state.busy)return;
    intent.current??=input;
    const captured=intent.current;if(!captured)return;
    await state.run(async()=>{
      try {
        const item=await state.api.create(captured,state.signal());
        if(!state.isCurrent())return;
        intent.current=null;setPending(false);onSaved(item);
      } catch(reason) {
        if(state.isCurrent()){
          const unknown=uncertain(reason);setPending(unknown);
          if(!unknown)intent.current=null;
        }
        throw reason;
      }
    });
  }
  return {pending,submit};
}
function Status({state,onRetry}:{state:Entries;onRetry?:()=>void}) {
  return <>{state.error ? <div className="cloud-error" role="alert"><p>{state.error}</p><button className="btn" disabled={state.busy} onClick={onRetry??state.reload}>{onRetry ? '核对云端版本':'重新读取'}</button></div>:null}{state.loading ? <p className="cloud-loading" role="status">正在读取…</p>:null}</>;
}
function PendingCreation({pending,busy,onRetry}:{pending:boolean;busy:boolean;onRetry:()=>void}) {
  return pending ? <div className="cloud-error" role="status"><p>上次保存结果尚未确认，草稿已保留。请先核对上次保存，期间不能修改这次请求的内容。</p><button className="btn" disabled={busy} onClick={onRetry}>核对上次保存</button></div>:null;
}
function SourcePicker({materials,selected,onChange}:{materials:MaterialSummary[];selected:string[];onChange:(ids:string[])=>void}) {
  return <fieldset className="experience-sources"><legend>选择学习资料（最多5份）</legend>{materials.map(item=><label key={item.id}><input type="checkbox" checked={selected.includes(item.id)} disabled={!selected.includes(item.id) && selected.length >= 5} onChange={event=>onChange(event.target.checked ? [...selected,item.id]:selected.filter(id=>id !== item.id))}/><span>{item.title}<small>版本 {item.version}</small></span></label>)}{!materials.length ? <p>先为这个学习集添加资料。</p>:null}</fieldset>;
}
function EntryGrid({items,open,empty}:{items:Experience[];open:(item:Experience)=>void;empty:string}) {
  return items.length ? <div className="experience-grid">{items.map(item=><button className="experience-paper" key={item.id} onClick={()=>open(item)}><span><FileText size={28}/></span><h2>{item.title}</h2><p>{stamp(item.updatedAt)} · {item.sources.length} 份来源</p><ArrowRight size={16}/></button>)}</div>:<div className="experience-empty"><img src="/assets/studyc/xiaoc-avatar.svg" alt="小C"/><h2>{empty}</h2></div>;
}

export function ReadingPage({studySetId,materials,path,onNavigate}:{studySetId:string;materials:MaterialSummary[];path:string;onNavigate:(path:string)=>boolean}) {
  if(new URLSearchParams(path.split('?')[1]).get('view') === 'generate')return <ReadingGenerator studySetId={studySetId} materials={materials} path={path} onNavigate={onNavigate}/>;
  return <SavedReadingPage studySetId={studySetId} materials={materials} path={path} onNavigate={onNavigate}/>;
}
function SavedReadingPage({studySetId,materials,path,onNavigate}:{studySetId:string;materials:MaterialSummary[];path:string;onNavigate:(path:string)=>boolean}) {
  const base=studySetPath(studySetId)+'/read',params=new URLSearchParams(path.split('?')[1]),id=params.get('item'),creating=params.get('view') === 'create';
  const state=useEntries('reading',studySetId,id,path),creation=useFrozenCreation(state);
  const [title,setTitle]=useState(''),[selected,setSelected]=useState<string[]>([]),[query,setQuery]=useState(''),[position,setPosition]=useState(0);
  const scroll=useRef<HTMLDivElement>(null),clearGuard=useDraftGuard(creating && !!(title || selected.length));
  useEffect(()=>{if(creating){setTitle('');setSelected([]);}},[path]);
  useEffect(()=>{setPosition(state.current ? (Number(data(state.current).position)||0)/Math.max(1,String(data(state.current).body??'').length):0);},[state.current?.id,state.current?.version]);
  useEffect(()=>{const node=scroll.current;if(node && state.current)node.scrollTop=((Number(data(state.current).position)||0)/Math.max(1,String(data(state.current).body??'').length))*Math.max(0,node.scrollHeight-node.clientHeight);},[state.current?.id]);
  const current=state.current;
  const created=(item:Experience)=>{setTitle('');setSelected([]);clearGuard();onNavigate(base+'?item='+item.id);};
  function create(event:FormEvent) {event.preventDefault();void creation.submit({clientRequestId:crypto.randomUUID(),kind:'reading',studySetId,title,sourceMaterialIds:[...selected],data:{position:0}},created);}
  function savePosition(read=false) {
    if(!current)return;
    const length=String(data(current).body??'').length,next=read ? length:Math.round(position*length);
    void state.run(async()=>{
      const updated=await state.api.update(current.id,{version:current.version,data:{...data(current),position:next}},state.signal());
      if(!state.isCurrent())return;
      state.setCurrent(updated);
      if(read){setPosition(1);scroll.current?.scrollTo({top:scroll.current.scrollHeight,behavior:'smooth'});}
    });
  }
  return <section className="experience-page reading-page"><header className="experience-heading"><span className="experience-heading-icon"><BookOpen size={27}/></span><h1>{creating ? '原文汇编':current ? current.title:'阅读'}</h1><div>{current || creating ? <button className="btn" onClick={()=>onNavigate(base)}><ArrowLeft size={15}/>返回阅读</button>:<><button className="btn" onClick={()=>onNavigate(base+'?view=create')}><Plus size={16}/>原文汇编</button><button className="btn btn-black" onClick={()=>onNavigate(base+'?view=generate')}><BookOpen size={16}/>AI 生成阅读</button></>}</div></header><Status state={state}/>
    <PendingCreation pending={creation.pending} busy={state.busy} onRetry={()=>void creation.submit(null,created)}/>
    {creating ? <form className="experience-form" onSubmit={create}><fieldset className="experience-form" disabled={state.loading || state.busy || creation.pending} style={{border:0,padding:0,margin:0,minWidth:0}}><div className="reading-create-mode"><div><strong>想读一篇重新讲解的文章？</strong><p>AI Read 会基于资料生成有逐段引用的文章。</p></div><button type="button" className="btn btn-black" onClick={()=>onNavigate(base+'?view=generate')}>使用 AI 生成<ArrowRight size={15}/></button></div><h2>保存资料原文汇编</h2><p>保存你选中的资料原文和来源版本，读到哪里，下次接着读。</p><label>阅读名称<input required maxLength={120} value={title} onChange={event=>setTitle(event.target.value)}/></label><SourcePicker materials={materials} selected={selected} onChange={setSelected}/><button className="btn btn-black" disabled={!title.trim() || !selected.length}><BookOpen size={16}/>{state.busy ? '正在保存…':'保存并阅读'}</button></fieldset></form>:current ? <><div className="reading-controls"><span>{Math.round(position*100)}% 阅读位置</span><button className="btn" disabled={state.busy} onClick={()=>savePosition()}><Save size={15}/>保存进度</button><button className="btn btn-black" disabled={state.busy} onClick={()=>savePosition(true)}><Check size={15}/>标记已读</button></div><div className="reading-progress"><span style={{width:`${position*100}%`}}/></div><div ref={scroll} className="reading-article" role="region" aria-label="阅读正文" tabIndex={0} onScroll={event=>{const node=event.currentTarget,max=node.scrollHeight-node.clientHeight;setPosition(max>0 ? Math.min(1,node.scrollTop/max):0);}}><SafeMarkdown body={readingDisplay(String(data(current).body??current.sources.map(source=>`## ${source.title}\n\n${source.body}`).join('\n\n')))}/></div><footer className="experience-source-footer">{current.sources.map(source=><details key={source.materialId}><summary>{source.title} · 保存时的版本 {source.version}</summary><pre style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{source.body}</pre><a href={materialPath(studySetId,source.materialId)} onClick={event=>{if(!event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey && event.button === 0){event.preventDefault();onNavigate(materialPath(studySetId,source.materialId));}}}>打开当前资料<ArrowRight size={13}/></a></details>)}</footer></>:!state.loading && !state.error ? <><label className="experience-search"><Search size={16}/><input aria-label="搜索阅读" placeholder="搜索阅读…" value={query} onChange={event=>setQuery(event.target.value)}/></label><EntryGrid items={state.items.filter(item=>item.title.includes(query))} open={item=>onNavigate(base+'?item='+item.id)} empty={query ? '已加载阅读中暂无匹配':'从一份资料开始阅读'}/>{state.cursor ? <button className="btn" disabled={state.busy} onClick={()=>void state.loadMore()}>加载更多</button>:null}</>:null}
  </section>;
}

export function HighlightsPage({studySetId,materials,path,onNavigate}:{studySetId:string;materials:MaterialSummary[];path:string;onNavigate:(path:string)=>boolean}) {
  const auth=useAuth(),sourceApi=useMemo(()=>createStudyApi(auth.request),[auth.request]),base=studySetPath(studySetId)+'/highlights';
  const view=new URLSearchParams(path.split('?')[1]).get('view'),creating=view === 'create',archived=view === 'archived';
  const state=useEntries('highlight',studySetId,undefined,path,archived),creation=useFrozenCreation(state);
  const [query,setQuery]=useState(''),[filter,setFilter]=useState('all'),[color,setColor]=useState('yellow'),[note,setNote]=useState(''),[materialId,setMaterialId]=useState(''),[material,setMaterial]=useState<TextMaterial|null>(null),[selection,setSelection]=useState<{start:number;end:number;quote:string}|null>(null),[picked,setPicked]=useState<string[]>([]),[notice,setNotice]=useState(''),[undo,setUndo]=useState<Experience[]>([]);
  const text=useRef<HTMLTextAreaElement>(null),clearGuard=useDraftGuard(creating && !!(materialId || note || selection));
  useEffect(()=>{setPicked([]);setNotice('');if(creating){setMaterialId('');setMaterial(null);setSelection(null);setNote('');setColor('yellow');}},[path]);
  useEffect(()=>{
    if(state.loading)return;
    setPicked(old=>{const next=old.filter(id=>state.items.some(item=>item.id === id));return next.length === old.length ? old:next;});
    if(!archived)setUndo(old=>{const next=old.filter(item=>!state.items.some(current=>current.id === item.id));return next.length === old.length ? old:next;});
  },[state.items,state.loading,archived]);
  useEffect(()=>{const controller=new AbortController();setMaterial(null);setSelection(null);if(materialId)void sourceApi.getMaterial(studySetId,materialId,controller.signal).then(item=>{if(!controller.signal.aborted)setMaterial(item);}).catch(reason=>{if(!controller.signal.aborted)state.setError(failure(reason));});return()=>controller.abort();},[materialId,sourceApi,studySetId,path]);
  function capture(){const node=text.current;if(!node)return;const start=node.selectionStart,end=node.selectionEnd;setSelection(end>start ? {start,end,quote:node.value.slice(start,end)}:null);}
  const visible=state.items.filter(item=>(filter === 'all' || data(item).color === filter) && (item.title+' '+data(item).quote+' '+(data(item).note??'')).includes(query));
  const created=()=>{setMaterialId('');setSelection(null);setNote('');clearGuard();onNavigate(base);};
  async function recolor(next:string) {
    await state.run(async()=>{
      const targets=state.items.filter(item=>picked.includes(item.id)),results=await Promise.allSettled(targets.map(item=>state.api.update(item.id,{version:item.version,data:{...data(item),color:next}},state.signal())));
      if(!state.isCurrent())return;
      const failed=results.flatMap((result,index)=>result.status === 'rejected' ? [targets[index]!.id]:[]);
      setPicked(failed);setNotice(failed.length ? `${results.length-failed.length} 条已更新，${failed.length} 条未完成；已重新读取，请核对后继续。`:`已更新 ${results.length} 条高亮。`);state.reload();
    });
  }
  async function archiveEntries(restore=false,targets=state.items.filter(item=>picked.includes(item.id))) {
    await state.run(async()=>{
      const results=await Promise.allSettled(targets.map(item=>restore ? state.api.restore(item.id,{version:item.version},state.signal()):state.api.archive(item.id,{version:item.version},state.signal())));
      if(!state.isCurrent())return;
      const done=results.flatMap(result=>result.status === 'fulfilled' ? [result.value]:[]),failed=results.flatMap((result,index)=>result.status === 'rejected' ? [targets[index]!.id]:[]);
      setPicked(failed);
      if(!restore)setUndo(done);else setUndo(old=>old.filter(item=>!done.some(value=>value.id === item.id)));
      setNotice(failed.length ? `${done.length} 条已${restore ? '恢复':'归档'}，${failed.length} 条未完成；已重新读取，请核对后继续。`:`已${restore ? '恢复':'归档'} ${done.length} 条高亮。`);
      state.reload();
    });
  }
  function create(event:FormEvent) {
    event.preventDefault();if(!selection || !material)return;
    if(new TextEncoder().encode(selection.quote).byteLength > 8192){state.setError('选中的原文过长，请选择更短的一段后保存。');return;}
    void creation.submit({clientRequestId:crypto.randomUUID(),kind:'highlight',studySetId,title:material.title,sourceMaterialIds:[material.id],data:{materialId:material.id,...selection,color,note}},created);
  }
  return <section className="experience-page"><header className="experience-heading"><span className="experience-heading-icon tone-yellow"><Highlighter size={27}/></span><h1>{archived ? '已归档高亮':'高亮'}</h1><div>{!creating ? <button className="btn" disabled={state.busy} onClick={()=>onNavigate(archived ? base:base+'?view=archived')}><Archive size={15}/>{archived ? '全部高亮':'已归档'}</button>:null}<button className="btn btn-black" onClick={()=>onNavigate(creating ? base:base+'?view=create')}>{creating ? <ArrowLeft size={16}/>:<Plus size={16}/>} {creating ? '返回高亮':'添加高亮'}</button></div></header><Status state={state}/>
    {notice ? <p role="status" className="experience-success">{notice}</p>:null}
    {undo.length ? <div className="highlight-selection"><span>上次归档 {undo.length} 条高亮</span><button className="btn" disabled={state.busy || state.loading} onClick={()=>void archiveEntries(true,undo)}><RotateCcw size={14}/>撤销上次归档</button></div>:null}
    <PendingCreation pending={creation.pending} busy={state.busy} onRetry={()=>void creation.submit(null,created)}/>
    {creating ? <form className="experience-form highlight-form" onSubmit={create}><fieldset className="experience-form" disabled={state.loading || state.busy || creation.pending} style={{border:0,padding:0,margin:0,minWidth:0}}><h2>选中值得记住的一段</h2><label>来源资料<select required value={materialId} onChange={event=>setMaterialId(event.target.value)}><option value="">选择一份资料</option>{materials.map(item=><option key={item.id} value={item.id}>{item.title}</option>)}</select></label>{material ? <><p className="experience-muted">在原文中拖选片段，再保存高亮。来源版本 v{material.version}。</p><textarea ref={text} className="highlight-source-text" aria-label="选择高亮原文" readOnly value={material.body} onSelect={capture}/>{selection ? <blockquote className={'highlight-quote color-'+color}>{selection.quote}</blockquote>:<p>尚未选中片段。</p>}</>:null}<div className="highlight-colors" aria-label="高亮颜色">{['yellow','green','blue','pink'].map(value=><button key={value} type="button" className={'color-'+value} aria-label={{yellow:'黄色',green:'绿色',blue:'蓝色',pink:'粉色'}[value]} aria-pressed={color === value} onClick={()=>setColor(value)}><Check size={15} style={{opacity:color === value ? 1:0}}/></button>)}</div><label>我的笔记<textarea value={note} maxLength={2000} onChange={event=>setNote(event.target.value)} rows={3}/></label><button className="btn btn-black" disabled={!selection}>保存高亮</button></fieldset></form>:<><div className="experience-filterbar"><label className="experience-search"><Search size={16}/><input aria-label="搜索高亮" placeholder="搜索高亮…" value={query} onChange={event=>setQuery(event.target.value)}/></label><select aria-label="筛选高亮颜色" value={filter} onChange={event=>setFilter(event.target.value)}><option value="all">所有颜色</option><option value="yellow">黄色</option><option value="green">绿色</option><option value="blue">蓝色</option><option value="pink">粉色</option></select></div>{picked.length ? <div className="highlight-selection"><span>已选择 {picked.length} 条</span>{!archived ? ['yellow','green','blue','pink'].map(value=><button className={'color-'+value} key={value} disabled={state.busy || state.loading} onClick={()=>void recolor(value)} aria-label={'批量改为'+({yellow:'黄色',green:'绿色',blue:'蓝色',pink:'粉色'}[value])}/>):null}<button className="btn" disabled={state.busy || state.loading} onClick={()=>void archiveEntries(archived)}><Archive size={14}/>{archived ? '恢复所选高亮':'归档所选高亮'}</button><button className="btn" disabled={state.busy} onClick={()=>setPicked([])}>取消选择</button></div>:null}<div className="highlight-list">{visible.map(item=><article key={item.id}><label className="highlight-pick"><input type="checkbox" aria-label={'选择高亮：'+item.title} disabled={state.busy || state.loading} checked={picked.includes(item.id)} onChange={event=>setPicked(old=>event.target.checked ? [...old,item.id]:old.filter(id=>id !== item.id))}/><span>{item.title} · {stamp(item.createdAt)}</span></label><blockquote className={'highlight-quote color-'+data(item).color}>{data(item).quote}</blockquote>{data(item).note ? <p>{data(item).note}</p>:null}{item.sources.map(source=><details key={source.materialId}><summary>查看保存时的原文 · v{source.version}</summary><pre style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere',maxHeight:300,overflow:'auto'}}>{source.body}</pre></details>)}<button className="trial-text-link" onClick={()=>onNavigate(materialPath(studySetId,String(data(item).materialId)))}>打开当前资料<ArrowRight size={14}/></button></article>)}</div>{!state.loading && !state.error && !visible.length ? <div className="experience-empty"><Highlighter size={40}/><h2>{archived ? '没有匹配的已归档高亮':query || filter !== 'all' ? '已加载高亮中暂无匹配':'把重点留在这里'}</h2><p>{archived ? '归档的高亮可以在这里恢复。':'选中资料原文，保存颜色和自己的理解。'}</p></div>:null}{state.cursor ? <button className="btn" disabled={state.busy} onClick={()=>void state.loadMore()}>加载更多高亮</button>:null}</>}
  </section>;
}

type ProfileForm={displayName:string;username:string;bio:string;avatar:'c'|'mascot'};
const blankProfile=():ProfileForm=>({displayName:'',username:'',bio:'',avatar:'c'});
function profileForm(item:Experience|null):ProfileForm {return item ? {displayName:String(data(item).displayName??''),username:String(data(item).username??''),bio:String(data(item).bio??''),avatar:data(item).avatar === 'mascot' ? 'mascot':'c'}:blankProfile();}
type Usage={day:string;requests:number;tokens:number;limits:{requests:number;tokens:number};activeJobs:number};
function validUsage(value:unknown):value is Usage {
  if(!value || typeof value !== 'object')return false;
  const result=value as Usage,integer=(n:unknown)=>Number.isSafeInteger(n) && Number(n)>=0;
  return typeof result.day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(result.day) && integer(result.requests) && integer(result.tokens) && !!result.limits && integer(result.limits.requests) && integer(result.limits.tokens) && integer(result.activeJobs);
}
export function SettingsPage({onNavigate}:{onNavigate:(path:string)=>boolean}) {
  const auth=useAuth(),state=useEntries('profile'),creation=useFrozenCreation(state);
  const [tab,setTab]=useState('profile'),[form,setForm]=useState<ProfileForm>(blankProfile),[baseline,setBaseline]=useState(()=>JSON.stringify(blankProfile())),[ready,setReady]=useState(false),[savedRecord,setSavedRecord]=useState<Experience|null>(null),[cloudRecord,setCloudRecord]=useState<Experience|null>(null),[notice,setNotice]=useState('');
  const [usage,setUsage]=useState<Usage|null>(null),[usageError,setUsageError]=useState(''),[pendingUpdate,setPendingUpdate]=useState(false);
  const updateIntent=useRef<{id:string;version:number;title:string;data:Record<string,unknown>}|null>(null);
  const dirty=JSON.stringify(form) !== baseline,clearGuard=useDraftGuard(dirty),locked=!ready || state.loading || state.busy || creation.pending || pendingUpdate;
  const patch=(value:Partial<ProfileForm>)=>setForm(old=>({...old,...value}));
  useEffect(()=>{
    if(ready || state.loading || state.error)return;
    const item=state.items[0]??null,next=profileForm(item);
    setSavedRecord(item);setForm(next);setBaseline(JSON.stringify(next));setReady(true);
  },[ready,state.loading,state.error,state.items]);
  useEffect(()=>{
    if(tab !== 'usage')return;
    const controller=new AbortController();setUsageError('');setUsage(null);
    void auth.request<unknown>('/v1/study/generation-usage',{signal:controller.signal}).then(value=>{if(controller.signal.aborted)return;if(!validUsage(value))throw new Error('用量服务返回的数据格式不正确，请稍后重试。');setUsage(value);}).catch(reason=>{if(!controller.signal.aborted)setUsageError(failure(reason));});
    return()=>controller.abort();
  },[tab,auth.request]);
  function applyProfile(item:Experience) {
    const next=profileForm(item);setSavedRecord(item);state.upsert(item);setForm(next);setBaseline(JSON.stringify(next));setCloudRecord(null);setPendingUpdate(false);updateIntent.current=null;clearGuard();setNotice('个人资料已保存。');
  }
  function save(event:FormEvent) {
    event.preventDefault();if(locked || !form.displayName.trim())return;
    const next={...form,theme:savedRecord ? data(savedRecord).theme:'light'};
    if(!savedRecord){void creation.submit({clientRequestId:crypto.randomUUID(),kind:'profile',title:form.displayName,sourceMaterialIds:[],data:next},applyProfile);return;}
    const captured={id:savedRecord.id,version:savedRecord.version,title:form.displayName,data:next};updateIntent.current=captured;
    void state.run(async()=>{
      try {const item=await state.api.update(captured.id,{version:captured.version,title:captured.title,data:captured.data},state.signal());if(state.isCurrent())applyProfile(item);}
      catch(reason){if(state.isCurrent())setPendingUpdate(uncertain(reason));throw reason;}
    });
  }
  async function inspectProfile() {
    if(!savedRecord){state.reload();return;}
    await state.run(async()=>{
      const item=await state.api.get(savedRecord.id,state.signal());if(!state.isCurrent())return;
      if(item.kind !== 'profile' || item.studySetId !== null)throw new Error('这个记录不属于个人资料。');
      const attempted=updateIntent.current;
      if(attempted && item.title.trim() === attempted.title.trim() && JSON.stringify(profileForm(item)) === JSON.stringify({displayName:String(attempted.data.displayName??'').trim(),username:String(attempted.data.username??'').trim(),bio:String(attempted.data.bio??''),avatar:attempted.data.avatar === 'mascot' ? 'mascot':'c'})){
        applyProfile(item);setNotice('已核对：云端内容与这次修改一致。');
      } else {setCloudRecord(item);setNotice('云端版本已读取，你的未保存内容仍然保留。');}
    });
  }
  function useCloud() {
    if(!cloudRecord)return;
    const next=profileForm(cloudRecord);setSavedRecord(cloudRecord);state.upsert(cloudRecord);setForm(next);setBaseline(JSON.stringify(next));setCloudRecord(null);setPendingUpdate(false);updateIntent.current=null;state.setError('');clearGuard();setNotice('已使用云端版本。');
  }
  function retainDraft() {
    if(!cloudRecord)return;
    setSavedRecord(cloudRecord);state.upsert(cloudRecord);setBaseline(JSON.stringify(profileForm(cloudRecord)));setCloudRecord(null);setPendingUpdate(false);updateIntent.current=null;state.setError('');setNotice('已保留你的修改，核对后请再次保存。');
  }
  return <section className="experience-page settings-page"><header className="experience-heading"><span className="experience-heading-icon"><Settings size={26}/></span><h1>设置</h1></header><nav className="experience-tabs" aria-label="设置分类">{[['profile','个人资料'],['usage','用量'],['privacy','隐私与数据']].map(([key,label])=><button key={key} className={tab === key ? 'selected':''} onClick={()=>{setTab(key);setNotice('');}}>{label}</button>)}</nav><Status state={state} onRetry={savedRecord ? ()=>void inspectProfile():undefined}/>{notice ? <p className="experience-success" role="status">{notice}</p>:null}
    <PendingCreation pending={creation.pending} busy={state.busy} onRetry={()=>void creation.submit(null,applyProfile)}/>
    {pendingUpdate ? <div className="cloud-error" role="status"><p>上次修改结果尚未确认，输入已保留。核对云端后再继续编辑。</p><button className="btn" disabled={state.busy} onClick={()=>void inspectProfile()}>核对上次保存</button></div>:null}
    {cloudRecord ? <section className="cloud-error" aria-label="个人资料版本核对"><h2>云端版本 {cloudRecord.version}</h2><p>名字：{profileForm(cloudRecord).displayName}<br/>用户名：{profileForm(cloudRecord).username || '未填写'}<br/>头像：{profileForm(cloudRecord).avatar === 'mascot' ? '小C':'C'}</p><details><summary>查看云端个人简介</summary><p style={{whiteSpace:'pre-wrap'}}>{profileForm(cloudRecord).bio || '未填写'}</p></details><div><button className="btn" disabled={state.busy} onClick={useCloud}>使用云端版本</button><button className="btn" disabled={state.busy} onClick={retainDraft}>保留我的修改继续编辑</button></div></section>:null}
    {tab === 'profile' ? <form className="settings-form" onSubmit={save}><fieldset className="settings-form" disabled={locked} style={{border:0,padding:0,margin:0,minWidth:0}}><h2>头像</h2><div className="settings-avatars"><button type="button" className={form.avatar === 'c' ? 'selected':''} aria-label="选择C头像" onClick={()=>patch({avatar:'c'})}><strong>C</strong></button><button type="button" className={form.avatar === 'mascot' ? 'selected':''} aria-label="选择小C头像" onClick={()=>patch({avatar:'mascot'})}><img src="/assets/studyc/xiaoc-avatar.svg" alt="小C"/></button></div><div className="settings-fields"><label>你的名字<input required maxLength={60} value={form.displayName} onChange={event=>patch({displayName:event.target.value})}/></label><label>用户名<input maxLength={40} value={form.username} onChange={event=>patch({username:event.target.value})}/></label></div><label>个人简介<textarea maxLength={1000} rows={4} value={form.bio} onChange={event=>patch({bio:event.target.value})}/></label><p className="experience-muted">登录与注册由 Clyna 账户管理。这里保存你在 StudyC 的个人资料。</p><button className="btn btn-black" disabled={!form.displayName.trim() || !dirty}><Save size={16}/>保存资料</button></fieldset></form>:tab === 'usage' ? <section className="settings-usage"><h2>今天的生成用量</h2>{usageError ? <p role="alert">{usageError}</p>:usage ? <><p className="experience-muted">统计日期 {usage.day}（UTC）</p><dl><div><dt>请求次数</dt><dd>{usage.requests} / {usage.limits.requests}</dd></div><div><dt>计入额度的 Token</dt><dd>{usage.tokens.toLocaleString()} / {usage.limits.tokens.toLocaleString()}</dd></div><div><dt>正在处理的任务</dt><dd>{usage.activeJobs}</dd></div></dl><p>计入额度包括已报告、待完成预留和用量尚未确认的请求。</p></>:<p role="status">正在读取用量…</p>}</section>:<section className="settings-privacy"><h2>你的学习资料</h2><p>学习集、资料和学习记录按账户保存在 StudyC。本机尚未同步的草稿和旧数据可单独查看与导出。</p><button className="btn" onClick={()=>onNavigate('/platform/local-data')}><FileText size={16}/>查看本机数据</button><button className="btn" onClick={()=>onNavigate('/platform/trash')}>打开回收站</button><button className="btn" onClick={()=>{if(confirmStudyLeave())void auth.logout();}}>退出登录</button></section>}
  </section>;
}
