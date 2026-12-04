import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowRight, Clock3, RefreshCw, Sparkles } from "lucide-react";
import { useAuth } from "../auth/AuthProvider";
import { isDefiniteStudyMutationRejection } from "./pending-operation-errors";
import { captureStorageSession } from "../lib/account-storage";
import { createKnowledgePracticeApi, type KnowledgePracticeCandidate, type KnowledgePracticeList } from "./knowledge-practice-api";
import { clearPendingPractice, readPendingPractice, savePendingPractice, type PendingPracticeStart } from "./knowledge-practice-local";
import { lessonPath } from "./lesson-route";
import "./knowledge-practice.css";

type Props={revision:number;onEdit:()=>void;onNavigate:(path:string)=>boolean};
const date=(value:string)=>new Intl.DateTimeFormat("zh-CN",{month:"numeric",day:"numeric",hour:"2-digit",minute:"2-digit"}).format(new Date(value));
const errorText=(error:unknown)=>error instanceof Error?error.message:"暂时未能读取练习安排，请重试。";

export default function KnowledgePracticePanel({revision,onEdit,onNavigate}:Props){
  const {request}=useAuth(),api=useMemo(()=>createKnowledgePracticeApi(request),[request]);
  const [data,setData]=useState<KnowledgePracticeList|null>(null),[loading,setLoading]=useState(true),[error,setError]=useState("");
  const [retry,setRetry]=useState(0),[busy,setBusy]=useState(false),[adultPresent,setAdultPresent]=useState(false),[now,setNow]=useState(Date.now);
  const [pending,setPending]=useState(readPendingPractice);
  const mutation=useRef<AbortController|null>(null),working=useRef(false);
  useEffect(()=>{const controller=new AbortController();mutation.current=controller;return()=>controller.abort();},[api]);
  useEffect(()=>{
    let controller:AbortController|null=null,timer:ReturnType<typeof setTimeout>|undefined,disposed=false;
    const account=captureStorageSession();
    const load=()=>{
      if(disposed||!account())return;
      controller?.abort();const active=new AbortController();controller=active;
      setData(null);setLoading(true);setError("");setNow(Date.now());
      api.load(active.signal).then(value=>{if(!disposed&&!active.signal.aborted&&account())setData(value);})
        .catch(cause=>{if(!disposed&&!active.signal.aborted&&account())setError(errorText(cause));})
        .finally(()=>{if(!disposed&&!active.signal.aborted&&account())setLoading(false);});
    };
    const focus=()=>{if(document.visibilityState!=="visible"||working.current)return;clearTimeout(timer);timer=setTimeout(load,80);};
    load();window.addEventListener("focus",focus);document.addEventListener("visibilitychange",focus);
    return()=>{disposed=true;controller?.abort();clearTimeout(timer);window.removeEventListener("focus",focus);document.removeEventListener("visibilitychange",focus);};
  },[api,revision,retry]);
  useEffect(()=>{
    const dates=[...(data?.recommendations??[]),...(data?.items.map(item=>item.candidate)??[])].flatMap(candidate=>candidate.notBefore&&Date.parse(candidate.notBefore)>now?[Date.parse(candidate.notBefore)]:[]);
    if(!dates.length)return;
    const timer=setTimeout(()=>setNow(Date.now()),Math.min(2147483647,Math.max(0,Math.min(...dates)-now+20)));
    return()=>clearTimeout(timer);
  },[data,now]);
  async function execute(operation:PendingPracticeStart){
    if(working.current)return;
    const current=captureStorageSession(),signal=mutation.current?.signal;
    const previous=readPendingPractice();
    if(previous&&previous.input.clientRequestId!==operation.input.clientRequestId){setPending(previous);setError("另一个窗口有一次开课请求尚待核对，请先处理原请求。");return;}
    if(!savePendingPractice(operation)){setError("本机未能保存这次开课请求，暂未发送。请释放浏览器存储后重试。");return;}
    working.current=true;setBusy(true);setPending(operation);setError("");
    try{
      const result=operation.kind==="recommendation"?await api.start(operation.input,signal):await api.startSaved(operation.practiceId,operation.input,signal);
      if(signal?.aborted||!current())return;
      clearPendingPractice(operation);setPending(null);
      onNavigate(lessonPath(result.practice.studySetId,result.session.id));
    }catch(cause){
      if(signal?.aborted||!current())return;
      if(isDefiniteStudyMutationRejection(cause)){
        clearPendingPractice(operation);setPending(null);
        setData(null);setError(errorText(cause));
      }else setError(`${errorText(cause)} 原请求已保留，可核对后继续，不会重复创建课堂。`);
    }finally{working.current=false;if(!signal?.aborted&&current())setBusy(false);}
  }
  function start(candidate:KnowledgePracticeCandidate,practiceId?:string){
    if(!data||pending||busy||active.length>0||(candidate.notBefore!==null&&Date.parse(candidate.notBefore)>now)||(data.adultRequired&&!adultPresent))return;
    const base={clientRequestId:crypto.randomUUID(),...(data.adultRequired?{adultAvailability:"present" as const}:{})};
    if(practiceId)void execute({schema:1,kind:"saved",practiceId,input:base});
    else if(data.sourceDigest)void execute({schema:1,kind:"recommendation",practiceId:null,input:{...base,sourceDigest:data.sourceDigest,candidateId:candidate.id}});
  }
  const active=data?.items.filter(item=>item.status==="started")??[];
  const planned=data?.items.filter(item=>item.status==="planned")??[];
  const plannedIds=new Set(planned.map(item=>item.candidate.id));
  const recommendations=data?.recommendations.filter(item=>!plannedIds.has(item.id))??[];
  function candidateCard(candidate:KnowledgePracticeCandidate,key:string,practiceId?:string){
    const later=candidate.notBefore!==null&&Date.parse(candidate.notBefore)>now;
    return <article className="knowledge-practice-card" key={key}>
      <div className="knowledge-practice-meta"><span>{candidate.kind==="review"?"隔时复查":candidate.kind==="diagnostic"?"先了解起点":"针对性练习"}</span><span><Clock3 size={12}/>{candidate.estimatedMinutes} 分钟</span></div>
      <h3>{candidate.title}</h3><p>{candidate.reason}</p>
      <p className="knowledge-practice-note">{candidate.freshness==="seen"?"见过的题再练一次，不计作新的独立验证。":"包含未见过的题目，按自己的想法试一试。"}</p>
      {candidate.limitation?<details><summary>这次练习能验证什么</summary><p>{candidate.limitation}</p></details>:null}
      <div className="knowledge-practice-start">{later?<p><Clock3 size={13}/><time dateTime={candidate.notBefore!}>{date(candidate.notBefore!)}</time>后再复查</p>:null}
        <button type="button" disabled={later||busy||!!pending||active.length>0||(data?.adultRequired&&!adultPresent)} onClick={()=>start(candidate,practiceId)}>{later?"等到复查时间":busy?"正在打开…":"开始这次练习"}{!later?<ArrowRight size={14}/>:null}</button>
      </div>
    </article>;
  }
  return <section className="knowledge-practice-panel" aria-label="接下来这样学">
    <header><div><span className="knowledge-practice-eyebrow"><Sparkles size={13}/>跟着孩子的进度</span><h2>接下来这样学</h2></div><button type="button" className="learner-card-edit" disabled={loading||busy} onClick={()=>setRetry(v=>v+1)} aria-label="刷新后续练习"><RefreshCw size={14}/><span>刷新</span></button></header>
    {loading?<p role="status" className="knowledge-practice-note">正在结合答题记录安排下一步…</p>:null}
    {error?<p role="alert" className="knowledge-practice-error">{error}</p>:null}
    {pending?<div className="knowledge-practice-recovery"><p>有一次开课请求需要核对。先恢复原请求，再选择其他练习。</p><button className="learner-card-edit" disabled={busy} onClick={()=>void execute(pending)}>{busy?"正在核对…":"核对并继续原练习"}</button></div>:null}
    {!loading&&data?<>
      <p className="knowledge-practice-intro">{data.reason}</p>
      {active.map(item=><div className="knowledge-practice-resume" key={item.id}><div><strong>{item.candidate.title}</strong><p>这次练习已经开始，之前的作答和进度都保留。</p></div><button className="learner-card-edit" disabled={busy||!!pending} onClick={()=>onNavigate(lessonPath(item.studySetId,item.sessionId!))}>继续练习<ArrowRight size={14}/></button></div>)}
      {active.length>0?<p className="knowledge-practice-note">请先继续并完成已开启的短练习，再开始下一次练习。</p>:null}
      {data.availability==="needs_profile"?<button className="learner-card-edit" onClick={onEdit}>补充孩子的基本信息</button>:data.availability==="needs_course"?<button className="learner-card-edit" onClick={()=>onNavigate("/platform/studysets")}>去我的学习集<ArrowRight size={14}/></button>:<>
        {!active.length&&data.adultRequired&&(recommendations.length>0||planned.length>0)?<label className="knowledge-practice-adult"><input type="checkbox" checked={adultPresent} disabled={busy||!!pending} onChange={event=>setAdultPresent(event.target.checked)}/><span>这次有成人在场，按需逐字读题或代记。解题提示会另外记录。</span></label>:null}
        <div className="knowledge-practice-grid">{planned.map(item=>candidateCard(item.candidate,item.id,item.id))}{recommendations.map(item=>candidateCard(item,item.id))}</div>
        {!active.length&&!planned.length&&!recommendations.length?<p className="knowledge-practice-note">暂时没有合适的新练习。已有的学习记录会保留。</p>:null}
      </>}
    </>:null}
  </section>;
}
