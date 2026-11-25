import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AlertCircle, ArrowLeft, Check, Clock3, History, LoaderCircle, RefreshCw, RotateCcw, X } from 'lucide-react';
import { useAuth } from '../../auth/AuthProvider';
import { AuthApiError } from '../../auth/api';
import { appStorage, captureStorageSession } from '../../lib/account-storage';
import { createStudyApi, type TextMaterial } from '../api';
import { createMaterialVersionApi, type MaterialVersion, type MaterialVersionSummary } from './api';
import './history.css';

type Props={studySetId:string;materialId:string;currentVersion:number;onClose:()=>void;onRestore:(material:TextMaterial)=>void;hasUnsavedChanges?:boolean};
type Intent={format:1;studySetId:string;materialId:string;targetVersion:number;expectedVersion:number;clientRequestId:string};
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const validVersion=(value:unknown):value is number=>Number.isInteger(value)&&Number(value)>0&&Number(value)<2147483647;
const message=(error:unknown)=>error instanceof Error?error.message:'暂时无法读取，请稍后重试。';
function readIntent(key:string,studySetId:string,materialId:string):{intent:Intent|null;blocked:boolean}{
 const raw=appStorage.getItem(key);if(raw===null)return {intent:null,blocked:false};
 try{const value=JSON.parse(raw);if(!value||value.format!==1||value.studySetId!==studySetId||value.materialId!==materialId||!validVersion(value.targetVersion)||!validVersion(value.expectedVersion)||typeof value.clientRequestId!=='string'||!uuid.test(value.clientRequestId)||Object.keys(value).length!==6)throw new Error();return {intent:value as Intent,blocked:false};}catch{return {intent:null,blocked:true};}
}
function dateLabel(value:string){return new Intl.DateTimeFormat('zh-CN',{year:'numeric',month:'short',day:'numeric',hour:'2-digit',minute:'2-digit'}).format(new Date(value));}
export default function MaterialHistory(props:Props){const auth=useAuth();return createPortal(<HistoryDialog key={`${auth.user?.id}:${props.studySetId}:${props.materialId}`} {...props}/>,document.body);}
function HistoryDialog({studySetId,materialId,currentVersion,onClose,onRestore,hasUnsavedChanges=false}:Props){
 const auth=useAuth(),api=useMemo(()=>createMaterialVersionApi(auth.request,studySetId,materialId),[auth.request,studySetId,materialId]),study=useMemo(()=>createStudyApi(auth.request),[auth.request]);
 const storageKey=`sf-k12:material-history-restore:${studySetId}:${materialId}`;
 const [initial]=useState(()=>readIntent(storageKey,studySetId,materialId));
 const [items,setItems]=useState<MaterialVersionSummary[]>([]),[nextCursor,setNextCursor]=useState<string|null>(null),[cloudVersion,setCloudVersion]=useState(currentVersion),[selectedVersion,setSelectedVersion]=useState(initial.intent?.targetVersion??currentVersion),[preview,setPreview]=useState<MaterialVersion|null>(null);
 const [loading,setLoading]=useState(true),[more,setMore]=useState(false),[previewLoading,setPreviewLoading]=useState(true),[listError,setListError]=useState(''),[previewError,setPreviewError]=useState(''),[operationError,setOperationError]=useState(''),[busy,setBusy]=useState(false),[revision,setRevision]=useState(0),[previewRevision,setPreviewRevision]=useState(0);
 const [pending,setPending]=useState<Intent|null>(initial.intent),[confirming,setConfirming]=useState<{target:number;expected:number}|null>(null),[completion,setCompletion]=useState<{text:string;material:TextMaterial}|null>(null);
 const intent=useRef<Intent|null>(initial.intent),alive=useRef(true),canStore=useRef(captureStorageSession()),writeController=useRef<AbortController|null>(null),moreController=useRef<AbortController|null>(null),busyRef=useRef(false),panel=useRef<HTMLElement>(null),dismiss=useRef(onClose),restoreCallback=useRef(onRestore);
 dismiss.current=onClose;restoreCallback.current=onRestore;
 useEffect(()=>{alive.current=true;return()=>{alive.current=false;writeController.current?.abort();moreController.current?.abort();};},[]);
 useEffect(()=>{
  const previous=document.activeElement as HTMLElement|null,modal=panel.current;
  const workspace=document.querySelector<HTMLElement>('.cloud-app'),wasInert=workspace?.inert??false;
  if(workspace)workspace.inert=true;
  modal?.querySelector<HTMLButtonElement>('.mh-close')?.focus();
  const key=(event:KeyboardEvent)=>{
   if(event.key==='Escape'){event.preventDefault();dismiss.current();}
   if(event.key==='Tab'&&modal){const controls=Array.from(modal.querySelectorAll<HTMLElement>('button:not(:disabled),a[href],input:not(:disabled),textarea:not(:disabled),[tabindex="0"]')).filter(element=>element.offsetParent!==null);const first=controls[0],last=controls.at(-1);if(!first||!last)return;if(!modal.contains(document.activeElement)||event.shiftKey&&document.activeElement===first){event.preventDefault();(event.shiftKey?last:first).focus();}else if(!event.shiftKey&&document.activeElement===last){event.preventDefault();first.focus();}}
  };
  document.addEventListener('keydown',key);return()=>{document.removeEventListener('keydown',key);if(workspace)workspace.inert=wasInert;if(previous?.isConnected)previous.focus();};
 },[]);
 useEffect(()=>{
  const abort=new AbortController();moreController.current?.abort();setLoading(true);setMore(false);setListError('');
  void api.list(undefined,abort.signal).then(result=>{if(!abort.signal.aborted){setItems(result.items);setNextCursor(result.nextCursor);setCloudVersion(result.currentVersion);setConfirming(null);}}).catch(error=>{if(!abort.signal.aborted)setListError(message(error));}).finally(()=>{if(!abort.signal.aborted)setLoading(false);});
  return()=>abort.abort();
 },[api,revision]);
 useEffect(()=>{
  const abort=new AbortController();setPreview(null);setPreviewError('');setPreviewLoading(true);setConfirming(null);
  void api.get(selectedVersion,abort.signal).then(result=>{if(!abort.signal.aborted)setPreview(result);}).catch(error=>{if(!abort.signal.aborted)setPreviewError(message(error));}).finally(()=>{if(!abort.signal.aborted)setPreviewLoading(false);});
  return()=>abort.abort();
 },[api,selectedVersion,previewRevision]);
 useEffect(()=>{if(currentVersion>cloudVersion){setCloudVersion(currentVersion);setConfirming(null);}},[currentVersion,cloudVersion]);
 async function loadMore(){if(!nextCursor||loading||more)return;moreController.current?.abort();const abort=new AbortController();moreController.current=abort;setMore(true);setListError('');try{const result=await api.list(nextCursor,abort.signal);if(!alive.current||abort.signal.aborted)return;setItems(old=>[...old,...result.items.filter(item=>!old.some(existing=>existing.version===item.version))]);setNextCursor(result.nextCursor);if(result.currentVersion!==cloudVersion){setCloudVersion(result.currentVersion);setConfirming(null);}}catch(error){if(alive.current&&!abort.signal.aborted)setListError(message(error));}finally{if(alive.current&&!abort.signal.aborted)setMore(false);}}
 function persist(value:Intent){
  if(!canStore.current())throw new DOMException('账户已变化','AbortError');
  const existing=readIntent(storageKey,studySetId,materialId);
  if(existing.blocked||existing.intent&&JSON.stringify(existing.intent)!==JSON.stringify(value))throw new Error('另一条恢复请求尚待核对。请关闭后重新打开版本历史，先核对上一次操作。');
  const encoded=JSON.stringify(value);appStorage.setItem(storageKey,encoded);if(appStorage.getItem(storageKey)!==encoded)throw new Error('本机暂时无法保留恢复请求，本次尚未提交。请稍后重试。');
 }
 function clearPending(value:Intent){if(canStore.current()){const stored=readIntent(storageKey,studySetId,materialId);if(stored.intent?.clientRequestId===value.clientRequestId)appStorage.removeItem(storageKey);}intent.current=null;setPending(null);}
 async function restore(){
  if(busyRef.current||hasUnsavedChanges||initial.blocked||!preview&&!intent.current||completion)return;
  const value=intent.current??(confirming?{format:1 as const,studySetId,materialId,targetVersion:confirming.target,expectedVersion:confirming.expected,clientRequestId:crypto.randomUUID()}:null);
  if(!value)return;
  busyRef.current=true;setBusy(true);setOperationError('');const abort=new AbortController();writeController.current=abort;
  try{
   persist(value);intent.current=value;setPending(value);
   const result=await api.restore(value.targetVersion,{clientRequestId:value.clientRequestId,version:value.expectedVersion},abort.signal);
   if(!alive.current||abort.signal.aborted||!canStore.current())return;
   // A confirmed old request must never replace an editor with a later version.
   const latest=await study.getMaterial(studySetId,materialId,abort.signal);
   if(!alive.current||abort.signal.aborted||!canStore.current())return;
   clearPending(value);setConfirming(null);setCloudVersion(latest.version);
   if(latest.version!==result.material.version){setCompletion({text:`恢复已保存为版本 ${result.material.version}。此后资料又有更新，当前最新为版本 ${latest.version}。请查看最新内容。`,material:latest});setRevision(old=>old+1);}
   else restoreCallback.current(latest);
  }catch(error){
   if(!alive.current||abort.signal.aborted||!canStore.current())return;
   if(error instanceof AuthApiError&&error.status>=400&&error.status<500){clearPending(value);setConfirming(null);if(error.status===409){setOperationError('云端版本已变化，本次没有自动覆盖。正在重新读取历史，请比较后重新确认恢复。');setRevision(old=>old+1);}else setOperationError(message(error));}
   else setOperationError(intent.current?`${message(error)} 恢复结果尚未确认；重试将核对同一次请求。`:message(error));
  }finally{if(alive.current&&!abort.signal.aborted){busyRef.current=false;setBusy(false);}if(writeController.current===abort)writeController.current=null;}
 }
 function choose(version:number){if(busy)return;setSelectedVersion(version);setConfirming(null);setOperationError('');}
 const mismatch=!!pending&&pending.targetVersion!==selectedVersion;
 return <div className="mh-backdrop" hidden={auth.status!=='authenticated'} inert={auth.status!=='authenticated'} onClick={()=>dismiss.current()}><section ref={panel} className="mh-dialog" role="dialog" aria-modal="true" aria-labelledby="mh-title" onClick={event=>event.stopPropagation()}>
  <header className="mh-header"><div><History size={21}/><h1 id="mh-title">版本历史</h1><span>当前版本 {cloudVersion}</span></div><button className="icon-button mh-close" aria-label="关闭版本历史" onClick={()=>dismiss.current()}><X size={20}/></button></header>
  <div className="mh-body"><aside className="mh-timeline" aria-label="已保存的版本"><div className="mh-history-label"><Clock3 size={14}/>已保存到云端</div>{loading?<p className="mh-status" role="status"><LoaderCircle size={15}/>正在读取版本…</p>:null}{listError?<div role="alert" className="mh-error"><p>{listError}</p><button className="btn" onClick={()=>setRevision(value=>value+1)}><RefreshCw size={14}/>重新读取</button></div>:null}{items.map(item=><button className={selectedVersion===item.version?'is-selected':''} aria-label={`查看版本 ${item.version}`} aria-pressed={selectedVersion===item.version} key={item.version} disabled={busy} onClick={()=>choose(item.version)}><span><strong>版本 {item.version}</strong>{item.version===cloudVersion?<small>当前</small>:null}</span><time dateTime={item.recordedAt}>{dateLabel(item.recordedAt)}</time>{item.isBaseline?<em>历史记录起点</em>:null}</button>)}{!loading&&!listError&&!items.length?<p className="mh-status">暂无已保存的版本。</p>:null}{nextCursor?<button className="mh-more" disabled={more} onClick={()=>void loadMore()}>{more?'正在读取…':'更早的版本'}</button>:null}<p className="mh-baseline-note">历史记录从功能启用时开始保留，早于记录起点的版本不会被补造。</p></aside>
   <div className="mh-preview"><header><div><span>版本 {selectedVersion}</span><h2>{preview?.title??'资料内容'}</h2></div>{preview?.isBaseline?<span className="mh-baseline-tag">历史记录起点</span>:null}</header>{previewLoading?<p className="mh-status" role="status"><LoaderCircle size={17}/>正在打开历史正文…</p>:previewError?<div role="alert" className="mh-error"><p>{previewError}</p><button className="btn" onClick={()=>setPreviewRevision(value=>value+1)}>重试读取正文</button></div>:preview?<pre className="mh-document">{preview.body||'这份资料没有正文。'}</pre>:null}</div></div>
  <footer className="mh-footer">
   {hasUnsavedChanges?<div className="mh-warning" role="status"><AlertCircle size={16}/><p>这份笔记有未保存的修改。可以查看历史，请先保存或处理当前草稿，再恢复版本。</p></div>:null}
   {initial.blocked?<div className="mh-warning" role="alert"><AlertCircle size={16}/><p>本机保存的恢复请求暂时无法识别。请先在“本机数据”中导出记录，暂不发起新的恢复操作。</p></div>:null}
   {operationError?<p className="mh-operation-error" role="alert">{operationError}</p>:null}
   {completion?<div className="mh-warning" role="status"><Check size={16}/><p>{completion.text}</p><button className="btn" onClick={()=>restoreCallback.current(completion.material)}>查看最新资料</button></div>:null}
   {pending?<div className="mh-pending" role="status"><p>版本 {pending.targetVersion} 的恢复请求尚待核对，原历史不会被覆盖。</p>{mismatch?<button className="trial-text-link" onClick={()=>choose(pending.targetVersion)}>查看待核对的版本<ArrowLeft size={14}/></button>:null}</div>:null}
   {confirming&&!pending?<div className="mh-confirmation"><strong>将版本 {confirming.target} 的标题与正文保存为新版本。</strong><p>当前版本 {confirming.expected} 和已有历史都会保留。确认后才执行恢复。</p><div><button className="btn" disabled={busy} onClick={()=>setConfirming(null)}>取消</button><button className="btn btn-black" disabled={busy||hasUnsavedChanges||cloudVersion!==confirming.expected} onClick={()=>void restore()}><RotateCcw size={15}/>确认恢复为新版本</button></div></div>:<div className="mh-footer-actions"><p>恢复会创建新版本，已有历史保持不变。</p>{pending?<button className="btn btn-black" disabled={busy||hasUnsavedChanges||mismatch||initial.blocked} onClick={()=>void restore()}>{busy?<LoaderCircle size={15}/>:<RefreshCw size={15}/>}核对并重试同一次恢复</button>:<button className="btn btn-black" disabled={busy||loading||!preview||selectedVersion===cloudVersion||hasUnsavedChanges||initial.blocked||!!completion} onClick={()=>setConfirming({target:selectedVersion,expected:cloudVersion})}><RotateCcw size={15}/>{selectedVersion===cloudVersion?'这是当前版本':'恢复为新版本'}</button>}</div>}
  </footer>
 </section></div>;
}
