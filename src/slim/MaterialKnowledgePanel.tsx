import {useEffect,useMemo,useRef,useState} from 'react';
import {ArrowRight,BookOpen,RefreshCw} from 'lucide-react';
import {useAuth} from '../auth/AuthProvider';
import {appStorage,captureStorageSession} from '../lib/account-storage';
import {createMaterialKnowledgeApi,validMaterialCourseStart,materialStartDefinitelyRejected,type MaterialKnowledge,type MaterialCourseStart} from './material-knowledge-api';
import type {MarketCourseId} from './course-market-api';
import './material-knowledge.css';
type Props={studySetId:string;materialId:string;version:number;body:string;disabled:boolean;onNavigate:(path:string)=>void};
const errorText=(e:unknown)=>e instanceof Error?e.message:'暂时未能读取知识关联，请重试。';
export default function MaterialKnowledgePanel({studySetId,materialId,version,body,disabled,onNavigate}:Props){
 const {request}=useAuth(),api=useMemo(()=>createMaterialKnowledgeApi(request,studySetId,materialId),[request,studySetId,materialId]);
 const key=`sf-k12:material-course:${studySetId}:${materialId}`;
 const read=()=>{try{const value=JSON.parse(appStorage.getItem(key)??'null');return validMaterialCourseStart(value)?value:null;}catch{return null;}};
 const [data,setData]=useState<MaterialKnowledge|null>(null),[pending,setPending]=useState<MaterialCourseStart|null>(read),[error,setError]=useState(''),[loading,setLoading]=useState(true),[busy,setBusy]=useState(false),[retry,setRetry]=useState(0),[preference,setPreference]=useState<'try_first'|'show_first'>('try_first');
 const mutation=useRef<AbortController|null>(null),working=useRef(false);
 useEffect(()=>()=>mutation.current?.abort(),[api]);
 useEffect(()=>{const controller=new AbortController(),current=captureStorageSession();setData(null);setLoading(true);setError('');api.load(body,controller.signal).then(value=>{if(!controller.signal.aborted&&current()){if(value.materialVersion!==version)throw new Error('资料版本已经变化，请先重新加载资料。');setData(value);}}).catch(e=>{if(!controller.signal.aborted&&current())setError(errorText(e));}).finally(()=>{if(!controller.signal.aborted&&current())setLoading(false);});return()=>controller.abort();},[api,body,version,retry]);
 async function execute(input:MaterialCourseStart){
  if(working.current||disabled)return;const old=read();if(old&&old.clientRequestId!==input.clientRequestId){setPending(old);setError('另一个窗口有开课请求尚未核对，请先继续原请求。');return;}
  const current=captureStorageSession(),controller=new AbortController();mutation.current=controller;
  try{appStorage.setItem(key,JSON.stringify(input));if(appStorage.getItem(key)!==JSON.stringify(input))throw Error();}catch{setError('未能保存开课请求，暂未发送。请释放浏览器存储后再试。');return;}
  working.current=true;setBusy(true);setPending(input);setError('');
  try{const result=await api.start(input,controller.signal);if(!controller.signal.aborted&&current()){appStorage.removeItem(key);setPending(null);onNavigate(`/platform/classroom/${result.session.id}`);}}
  catch(e){if(!controller.signal.aborted&&current()){if(materialStartDefinitelyRejected(e)){appStorage.removeItem(key);setPending(null);setError(errorText(e));}else setError(`${errorText(e)} 原请求已经保留，重新核对不会重复开课。`);}}
  finally{working.current=false;if(!controller.signal.aborted&&current())setBusy(false);}
 }
 const start=(templateId:MarketCourseId)=>{if(data&&!pending)void execute({clientRequestId:crypto.randomUUID(),materialVersion:data.materialVersion,sourceSha256:data.sourceSha256,templateId,presentationPreference:preference});};
 return <section id={`material-knowledge-${materialId}`} tabIndex={-1} className="material-knowledge" aria-label="资料关联知识"><header><div><BookOpen size={18}/><h2>这份资料可以学什么</h2></div><button className="btn" aria-label="刷新资料知识关联" disabled={loading||busy||disabled} onClick={()=>setRetry(v=>v+1)}><RefreshCw size={14}/></button></header>
  {disabled?<p>资料有未保存的修改。保存后会重新关联知识，再用新版本开课。</p>:null}
  {loading?<p role="status">正在核对资料中的知识…</p>:null}{error?<p role="alert">{error}</p>:null}
  {pending?<div className="material-knowledge-pending"><p>有一次开课结果需要核对，先继续原请求。</p><button className="btn" disabled={busy||disabled} onClick={()=>void execute(pending)}>核对并继续原课程</button></div>:null}
  {data?<><p className="material-knowledge-notice">{data.notice}</p>{data.links.length?<div className="material-knowledge-links">{data.links.map(link=><article key={link.knowledgeId}><strong>{link.title}</strong><p>{link.reason}</p><details><summary>查看资料依据</summary>{link.quotes.map(quote=><blockquote key={quote.start}>{quote.text}</blockquote>)}</details></article>)}</div>:<p>目前还没有找到可确认的知识关联。可以保留这份资料继续阅读；它不会被当作孩子不会或已经掌握的证据。</p>}
  {data.courses.length?<><label className="material-course-preference">这次怎样开始<select aria-label="资料课程开始方式" value={preference} disabled={busy||!!pending||disabled} onChange={e=>setPreference(e.target.value as typeof preference)}><option value="try_first">先自己试一试</option><option value="show_first">先看一段讲解</option></select></label><div className="material-knowledge-courses">{data.courses.map(course=><article key={course.templateId}><h3>{course.title}</h3><p>{course.reason}</p><button className="btn btn-black" disabled={!course.available||disabled||busy||!!pending} onClick={()=>start(course.templateId)}>{busy?'正在打开…':course.available?'用这份资料开始课程':'暂不能生成可靠课程'}<ArrowRight size={15}/></button></article>)}</div></>:data.links.length?<p>已关联知识；这个主题还没有可可靠评分的资料课堂，可以先阅读和讨论。</p>:null}
  {data.sessions.length?<details><summary>这份资料的课程记录</summary>{data.sessions.map(s=><button className="btn material-course-history" key={s.sessionId} disabled={busy||disabled||!!pending} onClick={()=>onNavigate(`/platform/classroom/${s.sessionId}`)}>{s.title} · 资料第 {s.materialVersion} 版 · {s.status==='completed'?'查看记录':'继续学习'}<ArrowRight size={14}/></button>)}</details>:null}</>:null}
 </section>;
}
