import { useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react';
import { ArrowLeft, ArrowRight, BookOpen, Check, CheckCircle2, ChevronDown, Clock3, FileText, Headphones, Handshake, LoaderCircle, Mic, Pencil, Plus, RotateCcw, Save, Search, Settings2, ShieldCheck, Upload, Video, X } from 'lucide-react';
import { useAuth } from '../../auth/AuthProvider';
import type { MaterialSummary } from '../api';
import { useDraftGuard } from '../organization/useDraftGuard';
import { createExperienceApi, type Experience } from './api';
import AssignmentReview from './AssignmentReview';
import './media-pages.css';

type Kind = 'audio' | 'video' | 'assignment' | 'recording';
type Props = { kind: Kind; studySetId: string; materials: MaterialSummary[]; path: string; onNavigate: (path: string) => boolean };
type AudioFormat = 'summary' | 'lecture' | 'podcast' | 'story';
type Draft = { title: string; sourceMaterialIds: string[]; format: AudioFormat; language: 'zh-CN' | 'en'; speed: number; style: 'animated' | 'slides'; durationSeconds: number; rubric: string; submission: string; notes: string; consent: boolean };
type Write = { mode: 'create'; body: { clientRequestId: string; kind: Kind; studySetId: string; title: string; sourceMaterialIds: string[]; data: Record<string, unknown> } } | { mode: 'update'; id: string; body: { version: number; title: string; data: Record<string, unknown> } };
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const formats: Record<AudioFormat, {label:string;description:string}> = {
  summary:{label:'总结',description:'抓住核心概念，快速回顾。'}, lecture:{label:'讲座',description:'按顺序展开内容与知识脉络。'}, podcast:{label:'播客',description:'用对话方式串起关键问题。'}, story:{label:'故事',description:'用叙事方式组织学习内容。'},
};
const meta = {
  audio:{title:'音频回顾',create:'新建音频回顾',empty:'回听你学过的内容',emptyDescription:'先选好资料和声音设置，收好你的复习想法。',asset:'pictogram-audio-recap.svg',mascot:'xiaoc-default.svg',service:'语音服务',icon:Headphones},
  video:{title:'视频讲解',create:'创建视频草稿',empty:'创建你的第一个视频讲解',emptyDescription:'选好资料、呈现方式和目标时长，保存你的讲解设置。',asset:'pictogram-explainers.svg',mascot:'xiaoc-default.svg',service:'视频服务',icon:Video},
  assignment:{title:'作业批改',create:'新建作业',empty:'暂无作业',emptyDescription:'保存作业正文和自己的评分标准，从这里开始。',asset:'assignment-grading.svg',mascot:'xiaoc-hero.svg',service:'批改服务',icon:ClipboardIcon},
  recording:{title:'课堂录音',create:'新建课堂会话',empty:'暂无课堂会话',emptyDescription:'为一堂课建好会话，先记下重点和自己的问题。',asset:'live-lecture.svg',mascot:'xiaoc-default.svg',service:'录音服务',icon:Mic},
};
function ClipboardIcon({size=24}:{size?:number}) { return <FileText size={size}/>; }
function fresh(): Draft { return {title:'',sourceMaterialIds:[],format:'summary',language:'zh-CN',speed:1,style:'slides',durationSeconds:60,rubric:'',submission:'',notes:'',consent:false}; }
function fromRecord(item: Experience): Draft {
  const data = item.data as Record<string,unknown>;
  return { ...fresh(), title:item.title, sourceMaterialIds:item.sources.map(source=>source.materialId),
    format: typeof data.format === 'string' && data.format in formats ? data.format as AudioFormat : 'summary', language:data.language === 'en' ? 'en':'zh-CN',
    speed:typeof data.speed === 'number' ? data.speed:1, style:data.style === 'animated' ? 'animated':'slides', durationSeconds:typeof data.durationSeconds === 'number' ? data.durationSeconds:60,
    rubric:typeof data.rubric === 'string' ? data.rubric:'', submission:typeof data.submission === 'string' ? data.submission:'', notes:typeof data.notes === 'string' ? data.notes:'', consent:data.consent === true };
}
function dataFor(kind:Kind,draft:Draft): Record<string,unknown> {
  if (kind === 'audio') return {status:'pending_configuration',format:draft.format,language:draft.language,speed:draft.speed};
  if (kind === 'video') return {status:'pending_configuration',style:draft.style,durationSeconds:draft.durationSeconds,language:draft.language};
  if (kind === 'assignment') return {status:'draft',rubric:draft.rubric,submission:draft.submission};
  return {status:'pending_configuration',notes:draft.notes,consent:draft.consent};
}
const signature = (kind:Kind,draft:Draft) => JSON.stringify({title:draft.title,sourceMaterialIds:draft.sourceMaterialIds,data:dataFor(kind,draft)});
const message = (reason:unknown) => reason instanceof Error ? reason.message:'保存没有完成，请重试。';
const statusOf = (reason:unknown) => Number((reason as {status?:number})?.status ?? 0);
function sameData(a:unknown,b:unknown):boolean {
  if (Object.is(a,b)) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return false;
  const left=a as Record<string,unknown>,right=b as Record<string,unknown>,keys=Object.keys(left);
  return keys.length === Object.keys(right).length && keys.every(key=>Object.hasOwn(right,key) && sameData(left[key],right[key]));
}
function counts(value:string) { const text=value.trim(); return {characters:Array.from(text.replace(/\s/g,'')).length,paragraphs:text ? text.split(/\n\s*\n/).filter(part=>part.trim()).length:0}; }

export default function MediaPages(props:Props) {
  const auth=useAuth();
  return <MediaWorkspace key={`${auth.user?.id}:${props.studySetId}:${props.kind}`} {...props}/>;
}
function MediaWorkspace({kind,studySetId,materials,path,onNavigate}:Props) {
  const auth=useAuth(), api=useMemo(()=>createExperienceApi(auth.request),[auth.request]);
  const spec=meta[kind], Icon=spec.icon, base=path.split('?')[0].replace(/\/create\/?$/,'');
  const params=new URLSearchParams(path.split('?')[1]), itemId=params.get('item');
  const creating=params.get('view') === 'create';
  const reviewing=kind === 'assignment' && params.get('view') === 'review';
  const valid=params.getAll('view').length <= 1 && params.getAll('item').length <= 1 && (!params.has('view') || creating || reviewing) && (!params.has('item') || !!itemId && uuid.test(itemId)) && !(creating && itemId) && (!reviewing || !!itemId);
  const [items,setItems]=useState<Experience[]>([]),[cursor,setCursor]=useState<string|null>(null),[record,setRecord]=useState<Experience|null>(null);
  const [loading,setLoading]=useState(true),[busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState(''),[reload,setReload]=useState(0);
  const [draft,setDraft]=useState<Draft>(fresh),[baseline,setBaseline]=useState(()=>signature(kind,fresh())),[editing,setEditing]=useState(false),[step,setStep]=useState(1);
  const [query,setQuery]=useState(''),[sort,setSort]=useState<'recent'|'title'>('recent'),[consentOpen,setConsentOpen]=useState(false),[fileBusy,setFileBusy]=useState(false);
  const [pendingWrite,setPendingWrite]=useState(false),[conflict,setConflict]=useState<Experience|null>(null),[savedCreate,setSavedCreate]=useState<Experience|null>(null);
  const life=useRef(0),scope=useRef(new AbortController()),writing=useRef(false),intent=useRef<Write|null>(null),fileInput=useRef<HTMLInputElement>(null);
  const allowed=auth.status === 'authenticated', editable=creating || editing;
  const dirty=editable && signature(kind,draft) !== baseline;
  const clearGuard=useDraftGuard(dirty);
  const active=(epoch:number)=>epoch === life.current && !scope.current.signal.aborted;
  const fieldLocked=busy || fileBusy || pendingWrite || !!savedCreate || !allowed;
  const totalSteps=kind === 'audio' ? 3:kind === 'recording' ? 2:4;
  const patch=(value:Partial<Draft>)=>setDraft(old=>({...old,...value}));
  const rows=items.filter(item=>item.title.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase())).sort((a,b)=>sort === 'title' ? a.title.localeCompare(b.title,'zh-CN'):b.updatedAt.localeCompare(a.updatedAt));
  const stateLabel=kind === 'assignment' ? '作业草稿':`待接入${spec.service}`;
  const openList=()=>onNavigate(base),openCreate=()=>onNavigate(`${base}?view=create`),openItem=(id:string)=>onNavigate(`${base}?item=${id}`);
  const stats=counts(kind === 'assignment' ? draft.submission:draft.notes);

  useEffect(()=>{
    const controller=new AbortController(),epoch=++life.current;
    scope.current=controller;writing.current=false;intent.current=null;
    setBusy(false);setPendingWrite(false);setError('');setNotice('');setRecord(null);setConflict(null);setSavedCreate(null);setEditing(false);setStep(1);setLoading(true);setFileBusy(false);
    const initial=fresh();setDraft(initial);setBaseline(signature(kind,initial));
    if (!valid) {setError('这个页面链接无效，请返回列表重新打开。');setLoading(false);return ()=>controller.abort();}
    if (creating) {setLoading(false);if(kind === 'recording')setConsentOpen(true);return ()=>{controller.abort();++life.current;};}
    setConsentOpen(false);
    if(itemId) void api.get(itemId,controller.signal).then(value=>{
      if(!active(epoch))return;
      if(value.kind !== kind || value.studySetId !== studySetId)throw new Error('没有找到这条学习记录。');
      setRecord(value);const next=fromRecord(value);setDraft(next);setBaseline(signature(kind,next));
    }).catch(reason=>{if(active(epoch))setError(message(reason));}).finally(()=>{if(active(epoch))setLoading(false);});
    else {setItems([]);setCursor(null);void api.list({kind,studySetId},controller.signal).then(value=>{if(active(epoch)){setItems(value.items);setCursor(value.nextCursor);}}).catch(reason=>{if(active(epoch))setError(message(reason));}).finally(()=>{if(active(epoch))setLoading(false);});}
    return ()=>{controller.abort();++life.current;};
  },[api,kind,studySetId,path,reload]);

  function validate() {
    if(!draft.title.trim() || Array.from(draft.title.trim()).length > 120)throw new Error('请填写 1–120 个字符的名称。');
    if(creating && (kind === 'audio' || kind === 'video') && !draft.sourceMaterialIds.length)throw new Error('请先选择至少一份资料。');
    if(draft.sourceMaterialIds.length > 5)throw new Error('每次最多选择 5 份资料。');
    if(kind === 'audio' && (!Number.isFinite(draft.speed) || draft.speed < 0.5 || draft.speed > 2))throw new Error('语速需要在 0.5–2 倍之间。');
    if(kind === 'video' && (!Number.isInteger(draft.durationSeconds) || draft.durationSeconds < 30 || draft.durationSeconds > 600))throw new Error('目标时长需要在 30–600 秒之间。');
    if(kind === 'assignment' && (!draft.rubric.trim() || !draft.submission.trim()))throw new Error('请填写评分标准和作业正文后保存。');
    if(draft.rubric.length > 8000 || draft.submission.length > 40000 || draft.notes.length > 20000)throw new Error('文本过长，请按输入框中的长度提示缩短后保存。');
  }
  function apply(value:Experience) {
    if(value.kind !== kind || value.studySetId !== studySetId)throw new Error('保存结果不属于当前学习集，请重新读取。');
    setRecord(value);const next=fromRecord(value);setDraft(next);setBaseline(signature(kind,next));setEditing(false);setConflict(null);intent.current=null;setPendingWrite(false);setNotice('已保存到你的学习集。');clearGuard();
    if(creating){setSavedCreate(value);openItem(value.id);}
  }
  async function execute(write:Write) {
    if(writing.current || !allowed)return;
    const epoch=life.current;writing.current=true;setBusy(true);setError('');setNotice('');
    try {
      const value=write.mode === 'create' ? await api.create(write.body,scope.current.signal):await api.update(write.id,write.body,scope.current.signal);
      if(active(epoch))apply(value);
    } catch(reason) {
      if(active(epoch)){
        setError(message(reason));
        const status=statusOf(reason),uncertain=status === 0 || status >= 500;
        if(uncertain){intent.current=write;setPendingWrite(true);}else{intent.current=null;setPendingWrite(false);}
      }
    } finally {if(active(epoch)){writing.current=false;setBusy(false);}}
  }
  function save() {
    if(intent.current){void execute(intent.current);return;}
    try {
      validate();
      const data=dataFor(kind,draft),title=draft.title.trim();
      const write:Write=creating ? {mode:'create',body:{clientRequestId:crypto.randomUUID(),kind,studySetId,title,sourceMaterialIds:[...draft.sourceMaterialIds],data}}:{mode:'update',id:record!.id,body:{version:record!.version,title,data}};
      intent.current=write;void execute(write);
    } catch(reason){setError(message(reason));}
  }
  async function inspectCloud() {
    const write=intent.current;
    if(!record || busy)return;
    const epoch=life.current;setBusy(true);setError('');
    try {
      const value=await api.get(record.id,scope.current.signal);
      if(!active(epoch))return;
      if(value.kind !== kind || value.studySetId !== studySetId)throw new Error('没有找到当前学习记录。');
      if(write?.mode === 'update' && value.title === write.body.title && sameData(value.data,write.body.data)){apply(value);setNotice('已核对：这次修改已保存。');}
      else {setConflict(value);setNotice('云端内容已读取；你的未保存内容仍然保留。');}
    } catch(reason){if(active(epoch))setError(message(reason));}finally{if(active(epoch))setBusy(false);}
  }
  async function more() {
    if(!cursor || busy)return;
    const epoch=life.current;setBusy(true);setError('');
    try {const value=await api.list({kind,studySetId,cursor},scope.current.signal);if(active(epoch)){setItems(old=>[...old,...value.items.filter((item:Experience)=>!old.some(previous=>previous.id === item.id))]);setCursor(value.nextCursor);}}catch(reason){if(active(epoch))setError(message(reason));}finally{if(active(epoch))setBusy(false);}
  }
  async function importText(event:ChangeEvent<HTMLInputElement>) {
    const file=event.target.files?.[0];event.target.value='';if(!file)return;
    const epoch=life.current;setFileBusy(true);setError('');
    try {
      if(!/\.(txt|md|markdown)$/i.test(file.name) || file.size > 131072)throw new Error('请选择不超过 128 KiB 的 TXT 或 Markdown 文件。');
      const text=await file.text();if(!active(epoch))return;
      if(text.length > 40000 || /\u0000/.test(text))throw new Error('文本最多 40000 个字符，且不能包含空字符，请缩短后重新导入。');
      patch({submission:text,...(!draft.title.trim() ? {title:file.name.replace(/\.[^.]+$/,'').slice(0,120)}:{})});setStep(2);setNotice('文件正文已读入草稿；保存后才能在其他设备打开。');
    } catch(reason){if(active(epoch))setError(message(reason));}finally{if(active(epoch))setFileBusy(false);}
  }
  function cancelEditing() {
    if(dirty && !window.confirm('有尚未保存的修改，确定取消编辑吗？'))return;
    if(record){const next=fromRecord(record);setDraft(next);setBaseline(signature(kind,next));setEditing(false);setConflict(null);setError('');}
  }
  const selectedSources=materials.filter(item=>draft.sourceMaterialIds.includes(item.id));
  const sourcePicker=<div className="media-source-selection"><p>从当前已加载的资料中选择，最多 5 份。{kind === 'assignment' || kind === 'recording' ? '也可以不关联资料。':''}</p>{materials.length ? <fieldset className="media-sources" disabled={fieldLocked}>{materials.map(item=><label key={item.id}><input type="checkbox" checked={draft.sourceMaterialIds.includes(item.id)} disabled={!draft.sourceMaterialIds.includes(item.id) && draft.sourceMaterialIds.length >= 5} onChange={event=>patch({sourceMaterialIds:event.target.checked ? [...draft.sourceMaterialIds,item.id]:draft.sourceMaterialIds.filter(id=>id !== item.id)})}/><FileText size={18}/><span>{item.title}<small>版本 {item.version}</small></span>{draft.sourceMaterialIds.includes(item.id) ? <Check size={16}/>:null}</label>)}</fieldset>:<div className="media-no-sources"><FileText size={31}/><p>这个学习集还没有已加载的资料。</p><button className="btn" onClick={()=>onNavigate(`/platform/studyset/${studySetId}/materials`)}>打开资料库<ArrowRight size={15}/></button></div>}</div>;
  const titleField=<label className="media-field"><span>名称</span><input aria-label={`${spec.title}名称`} value={draft.title} maxLength={120} placeholder={kind === 'assignment' ? '为这份作业起个名字':kind === 'recording' ? '例如：今天的课堂笔记':'为这次复习起个名字'} onChange={event=>patch({title:event.target.value})}/></label>;
  const languageField=<label className="media-field"><span>语言</span><select aria-label="内容语言" value={draft.language} onChange={event=>patch({language:event.target.value as Draft['language']})}><option value="zh-CN">中文</option><option value="en">English</option></select></label>;
  const audioOptions=<><div className="media-format-choices" role="group" aria-label="音频形式">{(Object.keys(formats) as AudioFormat[]).map(format=><button type="button" key={format} aria-pressed={draft.format === format} onClick={()=>patch({format})}><Headphones size={20}/><strong>{formats[format].label}</strong><small>{formats[format].description}</small></button>)}</div>{languageField}<label className="media-field"><span>语速</span><select aria-label="音频语速" value={draft.speed} onChange={event=>patch({speed:Number(event.target.value)})}>{[0.5,0.75,1,1.25,1.5,1.75,2].map(value=><option key={value} value={value}>{value}x</option>)}</select></label></>;
  const videoOptions=<><div className="media-video-styles" role="group" aria-label="视频呈现方式">{(['slides','animated'] as const).map(style=><button type="button" key={style} aria-pressed={draft.style === style} onClick={()=>patch({style})}><img src={`/assets/studyc/${style === 'slides' ? 'pictogram-read.svg':'pictogram-explainers.svg'}`} alt=""/><strong>{style === 'slides' ? '幻灯片讲解':'动画讲解'}</strong><small>{style === 'slides' ? '按清楚的章节组织内容':'用场景和动画呈现概念'}</small></button>)}</div></>;
  const serviceNotice=<div className="media-service-notice"><Settings2 size={19}/><div><strong>{kind === 'assignment' ? '评分标准和正文会保存为草稿':kind === 'recording' ? '课堂笔记和会话设置可以保存':'设置会保存在你的学习集'}</strong><p>{kind === 'assignment' ? '保存后可进入提交页，确认各项分值与参考资料，再开始批改；每次正式提交会保留独立记录。':kind === 'recording' ? '录音服务待接入，当前可以先写课堂笔记。':`${spec.service}待接入。当前保存配置草稿，尚未生成可播放文件。`}</p></div></div>;

  if(reviewing && valid && record && !loading && !error) return <AssignmentReview record={record} materials={materials} path={path} onNavigate={onNavigate}/>;

  return <section className={`media-pages media-kind-${kind}`} aria-label={spec.title}>
    <div inert={consentOpen}>
    {error ? <div className="media-error" role="alert"><p>{error}</p><div>{pendingWrite && intent.current ? <button className="btn" disabled={busy} onClick={()=>void execute(intent.current!)}>重试同一次保存</button>:null}{record ? <button className="btn" disabled={busy} onClick={()=>void inspectCloud()}>核对云端版本</button>:!creating ? <button className="btn" disabled={busy} onClick={()=>setReload(value=>value+1)}>重新读取</button>:null}{!valid || itemId && !record ? <button className="btn" onClick={openList}>返回列表</button>:null}</div></div>:null}
    {notice ? <p className="media-notice" role="status">{notice}</p>:null}
    {pendingWrite ? <div className="media-pending-write" role="status"><ShieldCheck size={18}/><p>上次保存的结果还没有确认。草稿已保留，请先重试同一次保存{record ? '或核对云端版本':''}。</p></div>:null}
    {loading ? <div className="media-loading" role="status"><LoaderCircle size={21}/>正在打开{spec.title}…</div>:null}
    {!loading && valid && !creating && !itemId ? <>
      <header className="media-page-heading"><span className="media-title-icon"><Icon size={30}/></span><h1>{spec.title}</h1><button className="btn btn-black" disabled={!allowed} onClick={openCreate}><Plus size={18}/>{spec.create}</button></header>
      <div className="media-library-toolbar"><span>我的{kind === 'recording' ? '课堂会话':spec.title} · 已加载 {items.length} 条</span><label className="media-sort"><select aria-label={`${spec.title}排序`} value={sort} onChange={event=>setSort(event.target.value as typeof sort)}><option value="recent">最近更新</option><option value="title">名称排序</option></select><ChevronDown size={13}/></label><label className="media-search"><Search size={17}/><input aria-label={`搜索已加载${spec.title}`} placeholder={kind === 'recording' ? '搜索会话…':'搜索…'} value={query} onChange={event=>setQuery(event.target.value)}/></label></div>
      {!items.length && !error ? <div className="media-empty"><img src={`/assets/studyc/${spec.mascot}`} alt="小C"/><h2>{spec.empty}</h2><p>{spec.emptyDescription}</p><button className="btn btn-black" disabled={!allowed} onClick={openCreate}><Plus size={17}/>{spec.create}</button></div>:<div className="media-record-grid">{rows.map(item=><button key={item.id} onClick={()=>openItem(item.id)}><span className="media-record-art"><img src={`/assets/studyc/${spec.asset}`} alt=""/></span><span className="media-record-name"><strong>{item.title}</strong><small>{new Date(item.updatedAt).toLocaleDateString('zh-CN')} · {item.sources.length} 份来源资料</small></span><span className="media-record-state">{stateLabel}</span><ArrowRight size={17}/></button>)}</div>}
      {items.length > 0 && !rows.length ? <div className="media-no-results"><Search size={27}/><h2>已加载记录中暂无匹配</h2><button className="media-text-button" onClick={()=>setQuery('')}>清除搜索</button></div>:null}
      {cursor ? <div className="media-more"><button className="btn" disabled={busy} onClick={()=>void more()}>{busy ? '正在加载…':query ? '加载更多记录继续查找':'加载更多记录'}</button></div>:null}
    </>:null}
    {!loading && valid && creating ? <div className="media-create-page"><header><span className="media-title-icon"><Icon size={25}/></span><h1>{spec.create}</h1><button className="btn" disabled={busy || pendingWrite} onClick={openList}><X size={17}/>退出</button></header><div className="media-create-layout"><div><p className="media-step-count">{step}/{totalSteps}</p><h2>{kind === 'assignment' ? ['','从一份作业开始','写清楚评分标准','为作业留一个名字','确认并保存作业'][step]:kind === 'recording' ? ['','准备好这一堂课','记下课堂里的思考'][step]:step === 1 ? `你想如何创建${spec.title}？`:step === 2 ? '选择这次学习的资料':kind === 'video' && step === 3 ? '选择一种呈现方式':'按你的节奏，设定这次复习'}</h2>
      <fieldset className="media-form" disabled={fieldLocked}>
        {step === 1 && (kind === 'audio' || kind === 'video') ? <button className="media-create-method" type="button" onClick={()=>setStep(2)}><span><img src="/assets/studyc/pictogram-read.svg" alt=""/></span><strong>从资料创建</strong><p>使用这个学习集中已经保存的资料。</p><ArrowRight size={20}/></button>:null}
        {step === 2 && (kind === 'audio' || kind === 'video') ? sourcePicker:null}
        {kind === 'audio' && step === 3 ? <>{titleField}{audioOptions}{serviceNotice}</>:null}
        {kind === 'video' && step === 3 ? videoOptions:null}
        {kind === 'video' && step === 4 ? <>{titleField}{languageField}<label className="media-field"><span>目标时长<small>这是配置目标，尚不是实际视频时长。</small></span><select aria-label="视频目标时长" value={draft.durationSeconds} onChange={event=>patch({durationSeconds:Number(event.target.value)})}>{[30,60,180,300,480,600].map(value=><option key={value} value={value}>{value < 60 ? `${value} 秒`:`${value/60} 分钟`}</option>)}</select></label>{serviceNotice}</>:null}
        {kind === 'assignment' && step === 1 ? <><div className="media-assignment-methods"><button className="media-create-method" type="button" onClick={()=>{document.getElementById('media-assignment-input')?.focus();}}><span><Pencil size={28}/></span><strong>使用文本编辑器</strong><p>写下答案，或粘贴已经完成的作业。</p></button><button className="media-create-method" type="button" onClick={()=>fileInput.current?.click()}><span><Upload size={28}/></span><strong>导入文本文件</strong><p>支持 TXT / Markdown，最多 128 KiB。</p></button></div><input ref={fileInput} className="media-sr-only" type="file" accept=".txt,.md,.markdown,text/plain,text/markdown" aria-label="导入作业文本文件" onChange={event=>void importText(event)}/><label className="media-field media-textarea-field"><span>作业正文<small>最多 40000 个字符</small></span><textarea id="media-assignment-input" aria-label="作业正文" maxLength={40000} value={draft.submission} placeholder="把作业粘贴在这里，或从一句话开始。" onChange={event=>patch({submission:event.target.value})} rows={9}/></label></>:null}
        {kind === 'assignment' && step === 2 ? <label className="media-field media-textarea-field"><span>评分标准<small>写清楚检查项、要求和分值；最多 8000 个字符。</small></span><textarea aria-label="评分标准" value={draft.rubric} maxLength={8000} rows={12} placeholder="例如：需要回答哪些问题？哪些推理步骤必须写清楚？" onChange={event=>patch({rubric:event.target.value})}/></label>:null}
        {kind === 'assignment' && step === 3 ? <>{titleField}<h3 className="media-form-subtitle">关联参考资料（可选）</h3>{sourcePicker}</>:null}
        {kind === 'assignment' && step === 4 ? <><div className="media-create-summary"><h3>{draft.title || '未命名作业'}</h3><dl><div><dt>正文</dt><dd>{counts(draft.submission).characters} 个字符（不含空白）</dd></div><div><dt>评分标准</dt><dd>{counts(draft.rubric).characters} 个字符（不含空白）</dd></div><div><dt>参考资料</dt><dd>{selectedSources.length ? selectedSources.map(item=><span key={item.id}>{item.title} · v{item.version}</span>):'未关联参考资料'}</dd></div></dl></div>{serviceNotice}</>:null}
        {kind === 'recording' && step === 1 ? <>{titleField}<button className="media-consent-inline" type="button" onClick={()=>setConsentOpen(true)}><Handshake size={21}/><span>{draft.consent ? '已确认参与者同意说明':'查看参与者同意说明'}<small>实际录制前，需要确保参与者同意。</small></span><ArrowRight size={16}/></button><h3 className="media-form-subtitle">关联课程资料（可选）</h3>{sourcePicker}</>:null}
        {kind === 'recording' && step === 2 ? <><label className="media-field media-textarea-field"><span>课堂笔记<small>最多 20000 个字符，可保存后继续补充。</small></span><textarea aria-label="课堂笔记" value={draft.notes} maxLength={20000} rows={12} placeholder="本节课的重点、自己的想法，以及还没想明白的问题。" onChange={event=>patch({notes:event.target.value})}/></label>{serviceNotice}</>:null}
      </fieldset>
      <footer className="media-create-footer">{step > 1 ? <button className="media-text-button" disabled={fieldLocked} onClick={()=>setStep(value=>value-1)}><ArrowLeft size={16}/>上一步</button>:<span/>}{step < totalSteps ? <button className="btn btn-black" disabled={fieldLocked || step === 2 && (kind === 'audio' || kind === 'video') && !draft.sourceMaterialIds.length || kind === 'assignment' && step === 1 && !draft.submission.trim() || kind === 'assignment' && step === 2 && !draft.rubric.trim() || kind === 'assignment' && step === 3 && !draft.title.trim() || kind === 'recording' && step === 1 && !draft.title.trim()} onClick={()=>setStep(value=>value+1)}>继续<ArrowRight size={16}/></button>:savedCreate ? <button className="btn btn-black" onClick={()=>openItem(savedCreate.id)}>打开已保存草稿<ArrowRight size={16}/></button>:<button className="btn btn-black" disabled={busy || fileBusy || !allowed || !draft.title.trim()} onClick={save}>{busy ? <LoaderCircle size={16}/>:<Save size={16}/>}保存{kind === 'recording' ? '课堂会话':'草稿'}</button>}</footer>
    </div><aside className="media-create-preview"><img src={`/assets/studyc/${spec.asset}`} alt=""/><h3>{draft.title || spec.title}</h3><p>{kind === 'audio' ? `${formats[draft.format].label} · ${draft.speed}x`:kind === 'video' ? `${draft.style === 'slides' ? '幻灯片讲解':'动画讲解'} · 目标 ${draft.durationSeconds} 秒`:kind === 'assignment' ? '正文与评分标准，保存在一起':'课堂重点，留给下一次复习'}</p><span>{stateLabel}</span>{draft.sourceMaterialIds.length ? <small>{draft.sourceMaterialIds.length} 份所选资料</small>:null}</aside></div></div>:null}
    {!loading && valid && itemId && record ? <>
      <button className="media-text-button media-back" disabled={busy || pendingWrite} onClick={openList}><ArrowLeft size={16}/>全部{spec.title}</button><header className="media-detail-heading"><span className="media-title-icon"><Icon size={27}/></span><div><h1>{record.title}</h1><p>版本 {record.version} · 更新于 {new Date(record.updatedAt).toLocaleString('zh-CN')}</p></div>{!editing ? <button className="btn" disabled={!allowed} onClick={()=>{setEditing(true);setError('');setNotice('');}}><Pencil size={15}/>{kind === 'assignment' ? '编辑作业':kind === 'recording' ? '继续写笔记':'编辑配置'}</button>:null}</header>
      {kind === 'assignment' && !editing ? <div className="media-save-footer"><span>保留正文快照，确认评分项和资料后正式提交。</span><button className="btn btn-black" disabled={!allowed || busy || pendingWrite} onClick={()=>onNavigate(base+'?item='+record.id+'&view=review')}><CheckCircle2 size={16}/>提交批改与历史<ArrowRight size={15}/></button></div>:null}
      {conflict ? <section className="media-conflict" aria-label="云端版本核对"><h2>云端版本 {conflict.version}</h2><p>你的编辑内容仍保留。先比较，再决定使用哪一份。</p><details><summary>查看云端内容</summary><h3>{conflict.title}</h3><pre>{kind === 'assignment' ? `评分标准\n${String((conflict.data as Record<string,unknown>).rubric ?? '')}\n\n作业正文\n${String((conflict.data as Record<string,unknown>).submission ?? '')}`:kind === 'recording' ? String((conflict.data as Record<string,unknown>).notes ?? ''):JSON.stringify(conflict.data,null,2)}</pre></details><div><button className="btn" disabled={busy} onClick={()=>{const next=fromRecord(conflict);setRecord(conflict);setDraft(next);setBaseline(signature(kind,next));setConflict(null);setPendingWrite(false);intent.current=null;setEditing(false);setError('');setNotice('已使用云端版本。');}}>使用云端版本</button><button className="btn" disabled={busy} onClick={()=>{setRecord(conflict);setBaseline(signature(kind,fromRecord(conflict)));setConflict(null);setPendingWrite(false);intent.current=null;setEditing(true);setError('');setNotice('已保留你的内容，核对后请再次保存。');}}>保留我的内容继续编辑</button></div></section>:null}
      <div className="media-detail-layout"><div className="media-detail-main">
        {editing ? <fieldset className="media-form media-detail-form" disabled={fieldLocked}>{titleField}{kind === 'audio' ? audioOptions:kind === 'video' ? <>{videoOptions}{languageField}<label className="media-field"><span>目标时长（秒）</span><input type="number" min={30} max={600} step={1} aria-label="视频目标时长" value={draft.durationSeconds} onChange={event=>patch({durationSeconds:Number(event.target.value)})}/></label></>:kind === 'assignment' ? <><label className="media-field media-textarea-field"><span>作业正文<small>最多 40000 个字符</small></span><textarea aria-label="作业正文" maxLength={40000} rows={14} value={draft.submission} onChange={event=>patch({submission:event.target.value})}/></label><label className="media-field media-textarea-field"><span>评分标准<small>最多 8000 个字符</small></span><textarea aria-label="评分标准" maxLength={8000} rows={9} value={draft.rubric} onChange={event=>patch({rubric:event.target.value})}/></label></>:<label className="media-field media-textarea-field"><span>课堂笔记<small>最多 20000 个字符</small></span><textarea aria-label="课堂笔记" maxLength={20000} rows={16} value={draft.notes} onChange={event=>patch({notes:event.target.value})}/></label>}{kind === 'recording' ? <button className="media-consent-inline" type="button" onClick={()=>setConsentOpen(true)}><Handshake size={21}/><span>{draft.consent ? '已确认参与者同意说明':'确认参与者同意说明'}<small>会话笔记保存时保留这项设置。</small></span><ArrowRight size={16}/></button>:null}</fieldset>:kind === 'assignment' || kind === 'recording' ? <article className="media-document"><h2>{kind === 'assignment' ? '作业正文':'课堂笔记'}</h2>{(kind === 'assignment' ? draft.submission:draft.notes).trim() ? <div className="media-document-body">{kind === 'assignment' ? draft.submission:draft.notes}</div>:<p className="media-document-empty">还没有写下笔记，点击“继续写笔记”开始。</p>}<footer>{stats.characters} 个字符（不含空白） · {stats.paragraphs} 段</footer></article>:<div className="media-detail-art"><img src={`/assets/studyc/${spec.asset}`} alt=""/><h2>配置已保存</h2><p>{spec.service}接入后，再根据这些设置生成内容。</p><span>{stateLabel}</span></div>}
        {serviceNotice}
        {editing ? <footer className="media-save-footer"><span>{dirty ? '有尚未保存的修改':'内容与已保存版本一致'}</span><div><button className="btn" disabled={busy || pendingWrite} onClick={cancelEditing}>取消编辑</button><button className="btn btn-black" disabled={busy || fileBusy || !allowed || !dirty && !pendingWrite} onClick={save}>{busy ? <LoaderCircle size={16}/>:<Save size={16}/>}保存更改</button></div></footer>:null}
      </div><aside className="media-detail-side">{kind === 'assignment' ? <section><h2><ClipboardIcon size={17}/>评分标准</h2><div className="media-rubric">{draft.rubric || '未填写评分标准'}</div></section>:kind === 'recording' ? <section><h2><Mic size={17}/>会话设置</h2><p className="media-consent-state"><ShieldCheck size={15}/>{draft.consent ? '已确认参与者同意说明':'尚未确认同意说明'}</p><p>录音服务待接入，当前保存的是会话设置和课堂笔记。</p></section>:<section><h2><Settings2 size={17}/>{editing ? '当前编辑配置':'已保存的配置'}</h2><dl>{kind === 'audio' ? <><div><dt>形式</dt><dd>{formats[draft.format].label}</dd></div><div><dt>语速</dt><dd>{draft.speed}x</dd></div></>:<><div><dt>方式</dt><dd>{draft.style === 'slides' ? '幻灯片讲解':'动画讲解'}</dd></div><div><dt>目标时长</dt><dd>{draft.durationSeconds} 秒</dd></div></>}<div><dt>语言</dt><dd>{draft.language === 'zh-CN' ? '中文':'English'}</dd></div></dl></section>}
        <section><h2><BookOpen size={17}/>来源资料</h2>{record.sources.length ? record.sources.map(source=><details className="media-source-snapshot" key={source.materialId}><summary><FileText size={15}/><span>{source.title}<small>创建时的版本 {source.version}</small></span></summary><pre>{source.body}</pre></details>):<p>创建时未关联参考资料。</p>}{editing ? <p className="media-source-footnote">来源在创建时固定，编辑只修改标题与内容设置。</p>:null}</section>
      </aside></div>
    </>:null}
    </div>
    {consentOpen ? <ConsentDialog onClose={()=>setConsentOpen(false)} onConfirm={()=>{patch({consent:true});setConsentOpen(false);}}/>:null}
  </section>;
}
function ConsentDialog({onClose,onConfirm}:{onClose:()=>void;onConfirm:()=>void}) {
  const panel=useRef<HTMLElement>(null);
  useEffect(()=>{
    const previous=document.activeElement as HTMLElement|null;
    panel.current?.querySelector<HTMLButtonElement>('button')?.focus();
    const key=(event:KeyboardEvent)=>{
      if(event.key === 'Escape'){event.preventDefault();onClose();}
      if(event.key === 'Tab'){
        const controls=Array.from(panel.current?.querySelectorAll<HTMLButtonElement>('button') ?? []),first=controls[0],last=controls.at(-1);
        if(event.shiftKey && document.activeElement === first){event.preventDefault();last?.focus();}
        if(!event.shiftKey && document.activeElement === last){event.preventDefault();first?.focus();}
      }
    };
    document.addEventListener('keydown',key);
    return ()=>{document.removeEventListener('keydown',key);if(previous?.isConnected)previous.focus();};
  },[onClose]);
  return <div className="media-consent-backdrop" onClick={onClose}><section ref={panel} className="media-consent-dialog" role="dialog" aria-modal="true" aria-labelledby="media-consent-title" onClick={event=>event.stopPropagation()}><span><Handshake size={35}/></span><h2 id="media-consent-title">录音参与者同意说明</h2><p>实际录制前，请确保所有参与者均同意被录音。</p><p className="media-consent-note">当前录音服务待接入，可以先保存课堂笔记和会话设置，稍后确认同意。实际录制必须先取得参与者同意。</p><div><button className="btn" onClick={onClose}>稍后确认</button><button className="btn btn-black" onClick={onConfirm}>已确认，继续设置<ArrowRight size={16}/></button></div></section></div>;
}
