import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { ArrowLeft, ArrowRight, Check, Code2, FileText, History, LoaderCircle, Play, RefreshCw, Sparkles, Square, X } from 'lucide-react';
import { useAuth } from '../../auth/AuthProvider';
import { AuthApiError } from '../../auth/api';
import { createStudyApi, type MaterialSummary } from '../api';
import { useDraftGuard } from '../organization/useDraftGuard';
import type { Experience } from './api';
import { createMiniAppApi, type MiniAppBuild, type MiniAppBuildInput, type MiniAppDocument, type MiniAppSource, type MiniAppVersion, type MiniAppVersionSummary } from './mini-app-api';
import { miniAppSrcDoc } from './mini-app-frame';
import runtimeUrl from './mini-app-runtime.js?url&no-inline';
import styleUrl from './mini-app-runtime.css?url&no-inline';
import './mini-app-builder.css';

type Props = { record:Experience; materials:MaterialSummary[]; path:string; onNavigate:(path:string)=>boolean };
type Pending = {type:'generate';input:MiniAppBuildInput}|{type:'retry';jobId:string;clientRequestId:string}|{type:'save'|'cancel';jobId:string};
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const statusNames={queued:'排队中',running:'正在生成',succeeded:'生成完成',failed:'生成失败',cancelled:'已取消',interrupted:'已中断'};
const errorMessage=(error:unknown)=>error instanceof Error?error.message:'请求暂时未能完成，请重试。';
const generationFailure=(code:string)=>({output_truncated:'生成内容超过本次响应长度限制。可以按原请求重试，或缩短要求后另开一次生成。',provider_rate_limited:'当前模型请求较多，请稍后按原请求重试。',invalid_output:'这次生成的内容未通过格式检查，没有保存为新版本。请重试。',invalid_citation:'生成内容中的资料引用未通过核对，没有保存为新版本。请重试。',provider_timeout:'模型未能及时返回完整结果，请稍后重试。'} as Record<string,string>)[code]??'本次生成未能完整完成，请稍后重试。';
const active=(build:MiniAppBuild|null)=>!!build&&['queued','running'].includes(build.job.status);
const date=(value:string)=>new Intl.DateTimeFormat('zh-CN',{month:'short',day:'numeric',hour:'2-digit',minute:'2-digit'}).format(new Date(value));
function initialConfig(record:Experience){
 try{const config=JSON.parse(record.data.description);if(config&&typeof config.request==='string'&&['cream','teal','purple'].includes(config.theme)&&['sans','serif'].includes(config.font))return config as {request:string;theme:MiniAppDocument['theme'];font:MiniAppDocument['font']};}catch{}
 return {request:String(record.data.description??''),theme:'cream' as const,font:'sans' as const};
}
export default function MiniAppBuilder(props:Props){
 const auth=useAuth();
 return <MiniAppWorkspace key={`${auth.user?.id}:${props.record.studySetId}:${props.record.id}`} {...props}/>;
}
function MiniAppWorkspace({record,materials,path,onNavigate}:Props){
 const auth=useAuth(),setId=record.studySetId;
 const api=useMemo(()=>setId?createMiniAppApi(auth.request,setId,record.id):null,[auth.request,setId,record.id]);
 const study=useMemo(()=>createStudyApi(auth.request),[auth.request]);
 const base=path.split('?')[0]!.replace(/\/create\/?$/,'').replace(/\/$/,'');
 const params=new URLSearchParams(path.split('?')[1]),jobId=params.get('job'),versionParam=params.get('v');
 const running=params.get('view')==='app';
 const invalid=[...params.keys()].some(key=>params.getAll(key).length>1)||!!jobId&&!uuid.test(jobId)||!!versionParam&&!/^[1-9]\d{0,9}$/.test(versionParam)||!!jobId&&!!versionParam;
 const config=initialConfig(record);
 const [request,setRequest]=useState(config.request),[theme,setTheme]=useState<MiniAppDocument['theme']>(config.theme),[font,setFont]=useState<MiniAppDocument['font']>(config.font),[language,setLanguage]=useState<'zh-CN'|'en'>('zh-CN');
 const [baseVersion,setBaseVersion]=useState<number|null>(null),[picked,setPicked]=useState<Record<string,MaterialSummary>>({}),[dirty,setDirty]=useState(false);
 const [versions,setVersions]=useState<MiniAppVersionSummary[]>([]),[versionCursor,setVersionCursor]=useState<string|null>(null),[builds,setBuilds]=useState<MiniAppBuild[]>([]),[buildCursor,setBuildCursor]=useState<string|null>(null);
 const [version,setVersion]=useState<MiniAppVersion|null>(null),[build,setBuild]=useState<MiniAppBuild|null>(null),[sourceItems,setSourceItems]=useState<MaterialSummary[]>(materials.filter(item=>item.studySetId===setId)),[sourceCursor,setSourceCursor]=useState<string|null>(null);
 const [loading,setLoading]=useState(true),[sourceLoading,setSourceLoading]=useState(false),[busy,setBusy]=useState(false),[moreBusy,setMoreBusy]=useState(false),[refresh,setRefresh]=useState(0),[error,setError]=useState(''),[sourceError,setSourceError]=useState(''),[pollError,setPollError]=useState(''),[notice,setNotice]=useState(''),[showJson,setShowJson]=useState(false);
 const [pending,setPending]=useState<Pending|null>(null);
 const pendingRef=useRef<Pending|null>(null),busyRef=useRef(false),scope=useRef<AbortController|null>(null),operationSequence=useRef(0),paginationSequence=useRef(0);
 const clean=useDraftGuard(dirty||!!pending||busy);
 const target=(input:{job?:string;version?:number;run?:boolean}={})=>base+'?item='+record.id+'&view='+(input.run?'app':'build')+(input.job?'&job='+input.job:input.version?'&v='+input.version:'');

 useEffect(()=>{
  const controller=new AbortController();scope.current=controller;operationSequence.current++;paginationSequence.current++;busyRef.current=false;setBusy(false);setMoreBusy(false);setLoading(true);setError('');setPollError('');setVersion(null);setBuild(null);
  if(!api||invalid){setLoading(false);return()=>controller.abort();}
  void Promise.all([api.versions(undefined,controller.signal),api.builds(undefined,controller.signal)]).then(async([versionPage,buildPage])=>{
   if(controller.signal.aborted)return;
   setVersions(versionPage.items);setVersionCursor(versionPage.nextCursor);setBuilds(buildPage.items);setBuildCursor(buildPage.nextCursor);
   if(jobId){const value=await api.build(jobId,controller.signal);if(!controller.signal.aborted)setBuild(value);}
   else{const selected=versionParam?Number(versionParam):versionPage.items[0]?.version;if(selected){const value=await api.version(selected,controller.signal);if(!controller.signal.aborted){setVersion(value);setVersions(old=>old.some(item=>item.version===value.version)?old:[...old,value].sort((a,b)=>b.version-a.version));}}}
  }).catch(reason=>{if(!controller.signal.aborted)setError(errorMessage(reason));}).finally(()=>{if(!controller.signal.aborted)setLoading(false);});
  return()=>controller.abort();
 },[api,path,refresh,invalid]);
 useEffect(()=>{
  if(!setId)return;const controller=new AbortController();setSourceLoading(true);setSourceError('');
  void study.listMaterials(setId,undefined,controller.signal).then(page=>{if(!controller.signal.aborted){setSourceItems(page.items);setSourceCursor(page.nextCursor);}}).catch(reason=>{if(!controller.signal.aborted)setSourceError(errorMessage(reason));}).finally(()=>{if(!controller.signal.aborted)setSourceLoading(false);});
  return()=>controller.abort();
 },[study,setId,refresh]);
 useEffect(()=>{
  if(!api||!build||!active(build))return;
  const controller=new AbortController();let timer:ReturnType<typeof setTimeout>;
  const poll=async()=>{try{const value=await api.build(build.jobId,controller.signal);if(controller.signal.aborted)return;setBuild(value);setBuilds(old=>old.map(item=>item.jobId===value.jobId?value:item));setPollError('');if(active(value))timer=setTimeout(poll,1800);}catch(reason){if(!controller.signal.aborted)setPollError('状态更新暂停：'+errorMessage(reason));}};
  timer=setTimeout(poll,1200);return()=>{controller.abort();clearTimeout(timer);};
 },[api,build?.jobId,build?.job.status,refresh]);
 const srcDoc=useMemo(()=>version?miniAppSrcDoc(version.definition,{origin:window.location.origin,runtimeUrl,styleUrl}):'',[version]);
 const locked=busy||!!pending;
 const selectedSources=Object.values(picked);
 const edit=(fn:()=>void)=>{if(locked)return;fn();setDirty(true);setNotice('');};
 function setIntent(value:Pending|null){pendingRef.current=value;setPending(value);}

 async function perform(intent:Pending){
  const controller=scope.current;if(!api||!controller||controller.signal.aborted||busyRef.current)return;
  const operation=++operationSequence.current;busyRef.current=true;setBusy(true);setError('');setNotice('');setIntent(intent);
  try{
   if(intent.type==='save'){
    const saved=await api.save(intent.jobId,controller.signal);if(controller.signal.aborted)return;
    setVersions(old=>[saved,...old.filter(item=>item.version!==saved.version)].sort((a,b)=>b.version-a.version));setBuild(old=>old?.jobId===intent.jobId?{...old,savedVersion:saved.version}:old);setIntent(null);setNotice('已保存为版本 v'+saved.version+'。预览与运行使用这份持久版本。');if(!dirty){setVersion(saved);clean();onNavigate(target({version:saved.version}));}
   }else{
    const value=intent.type==='generate'?await api.generate(intent.input,controller.signal):intent.type==='retry'?await api.retry(intent.jobId,intent.clientRequestId,controller.signal):await api.cancel(intent.jobId,controller.signal);
    if(controller.signal.aborted)return;
    setBuild(value);setBuilds(old=>[value,...old.filter(item=>item.jobId!==value.jobId)]);setIntent(null);setNotice(intent.type==='cancel'?'已读取取消后的任务状态。':'生成请求已保存，可离开后从任务记录继续。');
    if(intent.type==='generate'){clean();setDirty(false);}
    else if(!dirty)clean();
    if(jobId!==value.jobId)onNavigate(target({job:value.jobId}));
   }
  }catch(reason){
   if(controller.signal.aborted)return;
   const definite=reason instanceof AuthApiError&&reason.status>=400&&reason.status<500&&reason.status!==408;
   if(definite)setIntent(null);
   setError(errorMessage(reason)+(definite?'':' 上次请求结果尚未确认，请用下方按钮核对原请求；这不会创建重复请求。'));
  }finally{if(operation===operationSequence.current){busyRef.current=false;if(!controller.signal.aborted)setBusy(false);}}
 }
 function generate(event:FormEvent){event.preventDefault();if(locked||!request.trim()||!selectedSources.length||selectedSources.length>5)return;void perform({type:'generate',input:{clientRequestId:crypto.randomUUID(),request:request.trim(),language,theme,font,baseVersion,sources:selectedSources.map(source=>({materialId:source.id,version:source.version}))}});}
 async function loadMore(kind:'versions'|'builds'|'sources'){
  const controller=scope.current;if(!api||!controller||controller.signal.aborted||moreBusy||kind==='sources'&&sourceLoading)return;const pagination=++paginationSequence.current;setMoreBusy(true);setError('');
  try{
   if(kind==='versions'&&versionCursor){const page=await api.versions(versionCursor,controller.signal);if(!controller.signal.aborted){setVersions(old=>[...old,...page.items.filter(value=>!old.some(item=>item.version===value.version))]);setVersionCursor(page.nextCursor);}}
   if(kind==='builds'&&buildCursor){const page=await api.builds(buildCursor,controller.signal);if(!controller.signal.aborted){setBuilds(old=>[...old,...page.items.filter(value=>!old.some(item=>item.jobId===value.jobId))]);setBuildCursor(page.nextCursor);}}
   if(kind==='sources'&&sourceCursor&&setId){const page=await study.listMaterials(setId,sourceCursor,controller.signal);if(!controller.signal.aborted){setSourceItems(old=>[...old,...page.items.filter(value=>!old.some(item=>item.id===value.id))]);setSourceCursor(page.nextCursor);}}
  }catch(reason){if(!controller.signal.aborted)setError(errorMessage(reason));}finally{if(!controller.signal.aborted&&pagination===paginationSequence.current)setMoreBusy(false);}
 }
 function revise(saved:MiniAppVersion){edit(()=>{setBaseVersion(saved.version);setRequest('');setPicked({});setTheme(saved.definition.theme);setFont(saved.definition.font);});}
 const snapshots=version?.sourceSnapshots??build?.job.inputSnapshot?.sources??[];

 if(!setId)return <section className="mini-app-builder"><div className="mini-app-empty"><img src="/assets/studyc/pictogram-read.svg" alt=""/><h2>从一个学习集开始生成</h2><p>这个旧模板没有绑定学习集。新建一份绑定真实学习集的配置，保留原来的模板。</p><button className="btn btn-black" onClick={()=>onNavigate(base+'?view=create&mode=ai')}>新建 AI Mini App<ArrowRight size={16}/></button></div></section>;
 return <section className={'mini-app-builder'+(running?' is-running':'')}>
  <header className="mini-app-heading"><div><span className="mini-app-eyebrow"><Sparkles size={14}/>AI MINI APP</span><h1>{record.title}</h1><p>{running?'运行你已经保存的学习应用。':'描述学习目标，从真实资料生成属于自己的小应用。'}</p></div><div className="mini-app-heading-actions"><button className="btn" onClick={()=>onNavigate(base+'?item='+record.id)}><ArrowLeft size={15}/>模板配置</button>{running?<button className="btn btn-black" onClick={()=>onNavigate(target({version:version?.version}))}><Code2 size={15}/>返回编辑器</button>:null}</div></header>
  {invalid?<div className="mini-app-alert" role="alert">版本或任务地址无效。<button className="btn" onClick={()=>onNavigate(target())}>重新打开应用</button></div>:null}
  {error?<div className="mini-app-alert" role="alert"><p>{error}</p>{!pending?<button className="btn" disabled={busy} onClick={()=>setRefresh(value=>value+1)}>重新读取</button>:null}</div>:null}
  {notice?<p className="mini-app-notice" role="status"><Check size={15}/>{notice}</p>:null}
  {pending?<div className="mini-app-pending" role="status"><LoaderCircle size={16} className={busy?'spin':''}/><div><strong>{busy?'正在处理请求…':'上次请求的结果尚未确认'}</strong><p>设置和请求已固定，核对时会重放同一个请求。</p></div><button className="btn" disabled={busy} onClick={()=>pendingRef.current&&void perform(pendingRef.current)}>核对上次{pending.type==='generate'?'生成':pending.type==='save'?'保存':pending.type==='retry'?'重试':'取消'}</button></div>:null}
  <div className="mini-app-layout">
   {!running?<aside className="mini-app-editor">
    <form onSubmit={generate}>
     <span className="mini-app-eyebrow">1 · 设计应用</span><h2>{baseVersion?'修改已有版本':'你想做什么？'}</h2>
     <fieldset disabled={locked||loading||invalid}>
      <label className="mini-app-label">修改基础版本<select className="field" value={baseVersion??''} onChange={event=>edit(()=>{setBaseVersion(event.target.value?Number(event.target.value):null);})}><option value="">从零生成新版本</option>{versions.map(item=><option key={item.version} value={item.version}>基于 v{item.version} · {item.title}</option>)}</select></label>
      {baseVersion?<p className="mini-app-help">修改会另存一个新版本，v{baseVersion} 保持不变。下面重新选择本次资料及其版本。</p>:null}
      <label className="mini-app-label">{baseVersion?'修改要求':'应用需求'}<textarea className="field" rows={5} maxLength={2000} required value={request} onChange={event=>edit(()=>setRequest(event.target.value))} placeholder="例如：做一个概念复习应用，先解释三个重点，再用选择题和翻面卡片帮助我记忆。"/><small>{Array.from(request).length} / 2000</small></label>
      <div className="mini-app-sources-heading"><strong>选择资料</strong><small>{selectedSources.length} / 5</small></div>
      <p className="mini-app-help">明确选择本次使用的资料版本；生成后会保存独立的来源快照。</p>
      {sourceLoading?<p className="mini-app-help" role="status">正在读取当前资料…</p>:null}
      {sourceError?<p className="mini-app-alert" role="alert">{sourceError}<button type="button" className="mini-app-link" onClick={()=>setRefresh(value=>value+1)}>重新读取资料</button></p>:null}
      {!sourceLoading&&!sourceItems.length&&!sourceError?<p className="mini-app-help">学习集中还没有资料，请先添加文本或 PDF。</p>:null}
      <div className="mini-app-source-options">{sourceItems.map(item=><div className="mini-app-source-option" key={item.id}><label><input type="checkbox" checked={!!picked[item.id]} disabled={!picked[item.id]&&selectedSources.length>=5} onChange={event=>edit(()=>setPicked(old=>{const next={...old};if(event.target.checked)next[item.id]=item;else delete next[item.id];return next;}))}/><FileText size={16}/><span>{item.title}<small>当前 v{item.version}{picked[item.id]?' · 已选 v'+picked[item.id]!.version:''}</small></span></label>{picked[item.id]&&picked[item.id]!.version!==item.version?<button type="button" className="mini-app-link" onClick={()=>edit(()=>setPicked(old=>({...old,[item.id]:item})))}>确认使用当前版本</button>:null}</div>)}</div>
      {sourceCursor?<button type="button" className="mini-app-link" disabled={moreBusy} onClick={()=>void loadMore('sources')}>加载更多资料</button>:null}
      {selectedSources.filter(item=>!sourceItems.some(current=>current.id===item.id)).map(item=><div className="mini-app-hidden-source" key={item.id}><FileText size={14}/>{item.title} · 已选 v{item.version}<button type="button" className="mini-app-link" onClick={()=>edit(()=>setPicked(old=>{const next={...old};delete next[item.id];return next;}))}>移除</button></div>)}
      <div className="mini-app-style-row"><label className="mini-app-label">语言<select className="field" value={language} onChange={event=>edit(()=>setLanguage(event.target.value as typeof language))}><option value="zh-CN">中文</option><option value="en">English</option></select></label><label className="mini-app-label">字体<select className="field" value={font} onChange={event=>edit(()=>setFont(event.target.value as typeof font))}><option value="sans">简洁无衬线</option><option value="serif">阅读衬线</option></select></label></div>
      <div className="mini-app-theme-options" role="group" aria-label="应用配色">{([{id:'cream',title:'暖纸色'},{id:'teal',title:'海洋青'},{id:'purple',title:'柔紫色'}] as const).map(item=><button type="button" key={item.id} className={'theme-'+item.id} aria-pressed={theme===item.id} onClick={()=>edit(()=>setTheme(item.id))}><i/>{item.title}{theme===item.id?<Check size={13}/>:null}</button>)}</div>
      <button className="btn btn-black mini-app-generate" disabled={!request.trim()||!selectedSources.length||sourceLoading||!!sourceError}><Sparkles size={16}/>{baseVersion?'生成修改版本':'生成 Mini App'}<ArrowRight size={16}/></button>
     </fieldset>
     <p className="mini-app-help">确认后才调用当前模型。应用由文字、选择题、翻面卡、清单与计时器组成。</p>
    </form>
    <details className="mini-app-history" open={builds.length>0||!!jobId}><summary><History size={15}/>生成任务<span>{builds.length}{buildCursor?'+':''}</span></summary><div className="mini-app-job-list">{builds.map(item=><button key={item.jobId} aria-pressed={build?.jobId===item.jobId} disabled={locked} onClick={()=>onNavigate(target({job:item.jobId}))}><span className={'mini-app-job-dot is-'+item.job.status}/><span><strong>{statusNames[item.job.status]}</strong><small>{item.baseVersion?'修改 v'+item.baseVersion:'新应用'} · {date(item.createdAt)}</small></span>{item.savedVersion?<small>v{item.savedVersion}</small>:<ArrowRight size={14}/>}</button>)}</div>{buildCursor?<button className="mini-app-link" disabled={moreBusy||locked} onClick={()=>void loadMore('builds')}>加载更多任务</button>:null}{!builds.length?<p className="mini-app-help">生成请求会保存在这里，刷新后可继续核对。</p>:null}</details>
   </aside>:null}
   <section className="mini-app-canvas" aria-label="应用预览">
    <header className="mini-app-preview-toolbar"><div><span className="mini-app-eyebrow">{running?'运行应用':'2 · 预览与保存'}</span><strong>{version?'已保存 · v'+version.version:build?'生成任务':'你的应用将在这里出现'}</strong></div><div>{version?<><button className="btn" aria-pressed={showJson} onClick={()=>setShowJson(value=>!value)}><Code2 size={15}/>{showJson?'应用预览':'结构'}</button>{!running?<button className="btn btn-black" disabled={locked} onClick={()=>onNavigate(target({version:version.version,run:true}))}><Play size={15}/>运行</button>:null}</>:null}</div></header>
    {loading?<div className="mini-app-empty" role="status"><LoaderCircle size={26} className="spin"/><p>正在读取任务和版本…</p></div>:null}
    {!loading&&!error&&build?<div className="mini-app-build-status"><div className="mini-app-status-art"><img src="/assets/studyc/pictogram-read.svg" alt=""/>{active(build)?<LoaderCircle className="spin" size={22}/>:build.job.status==='succeeded'?<Check size={22}/>:<Square size={20}/>}</div><span className="mini-app-eyebrow">{statusNames[build.job.status]}</span><h2>{build.job.status==='succeeded'?'把这份候选，保存成应用。':active(build)?'小C正在整理你的学习应用。':'这次生成还没有保存新版本。'}</h2><p>{active(build)?'任务已保存在服务端，可以稍后回来继续查看。':build.job.status==='succeeded'?'保存后，预览和运行都会读取同一份不可变版本。':'原有应用和历史版本仍可使用。按原请求重试会继续保留本次来源版本。'}</p>{build.job.errorCode?<div className="mini-app-error-code"><p>{generationFailure(build.job.errorCode)}</p><details><summary>查看诊断信息</summary><code>{build.job.errorCode}</code></details></div>:null}{pollError?<p role="alert" className="mini-app-alert">{pollError}<button className="mini-app-link" onClick={()=>setRefresh(value=>value+1)}>继续更新状态</button></p>:null}{build.job.result?<div className="mini-app-candidate"><h3>{build.job.result.title}</h3>{build.job.result.blocks.map(block=><div key={block.id}><span>{({text:'文字讲解',mcq:'选择题',flipcard:'翻面卡',checklist:'学习清单',timer:'专注计时'})[block.type]}</span><strong>{block.heading||block.id}</strong></div>)}</div>:null}<div className="mini-app-status-actions">{active(build)?<button className="btn" disabled={locked} onClick={()=>void perform({type:'cancel',jobId:build.jobId})}><X size={15}/>取消生成</button>:null}{['failed','cancelled','interrupted'].includes(build.job.status)?<button className="btn btn-black" disabled={locked} onClick={()=>void perform({type:'retry',jobId:build.jobId,clientRequestId:crypto.randomUUID()})}><RefreshCw size={15}/>按原请求重试</button>:null}{build.job.status==='succeeded'?build.savedVersion?<button className="btn btn-black" disabled={locked} onClick={()=>onNavigate(target({version:build.savedVersion!}))}>打开已保存 v{build.savedVersion}<ArrowRight size={15}/></button>:<button className="btn btn-black" disabled={locked||!build.job.result} onClick={()=>void perform({type:'save',jobId:build.jobId})}><Check size={15}/>保存并预览</button>:null}</div><small className="mini-app-task-id">任务 {build.jobId} · 已尝试 {build.job.attemptCount} 次</small></div>:null}
    {!loading&&version?<>{showJson?<pre className="mini-app-json">{JSON.stringify(version.definition,null,2)}</pre>:<iframe key={version.version} className="mini-app-frame" title={version.title+' · v'+version.version} sandbox="allow-scripts" referrerPolicy="no-referrer" allow="camera 'none'; microphone 'none'; geolocation 'none'; clipboard-read 'none'; clipboard-write 'none'" srcDoc={srcDoc}/>}<div className="mini-app-version-note"><span><Check size={14}/>正在使用服务端保存的 v{version.version}{version.baseVersion?' · 基于 v'+version.baseVersion:' · 初次生成'}</span>{!running?<button className="mini-app-link" disabled={locked} onClick={()=>revise(version)}>基于此版本修改<ArrowRight size={13}/></button>:null}</div></>:null}
    {!loading&&!version&&!build&&!error?<div className="mini-app-empty"><img src="/assets/studyc/pictogram-read.svg" alt=""/><h2>从一个学习想法开始。</h2><p>选择资料，写下你希望怎样学习。生成结果保存后，就能在这里预览和运行。</p></div>:null}
    {snapshots.length?<MiniAppSources sources={snapshots}/>:null}
   </section>
   <aside className="mini-app-versions"><span className="mini-app-eyebrow"><History size={14}/>已保存版本</span><h2>每次修改，都留得住。</h2><div>{versions.map(item=><button key={item.version} disabled={locked} aria-pressed={version?.version===item.version} onClick={()=>onNavigate(target({version:item.version,run:running}))}><span>v{item.version}{item.version===versions[0]?.version?<small>最新</small>:null}</span><strong>{item.title}</strong><small>{date(item.createdAt)}</small>{item.baseVersion?<small>基于 v{item.baseVersion}</small>:null}</button>)}</div>{!loading&&!versions.length?<p>还没有保存版本。生成完成后，确认保存即可开始使用。</p>:null}{versionCursor?<button className="mini-app-link" disabled={moreBusy||locked} onClick={()=>void loadMore('versions')}>更早的版本</button>:null}<p className="mini-app-help">切换只会打开历史版本。修改会新增版本，保留先前的内容与来源。</p></aside>
  </div>
 </section>;
}
function MiniAppSources({sources}:{sources:MiniAppSource[]}){
 return <section className="mini-app-source-snapshots"><h3><FileText size={15}/>本版资料依据</h3>{sources.map(source=><details key={source.sourceId}><summary><strong>{source.title}</strong><span>v{source.version} · {source.sourceId}</span></summary><pre>{source.body}</pre></details>)}<p>以上为生成时保存的资料正文；当前资料的后续编辑不会改写这个版本。</p></section>;
}
