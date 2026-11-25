import {useEffect,useMemo,useRef,useState} from 'react';
import {Check,Clock3,History,LoaderCircle,Play,RefreshCw,RotateCcw} from 'lucide-react';
import {useAuth} from '../../auth/AuthProvider';
import {AuthApiError} from '../../auth/api';
import {appStorage,captureStorageSession} from '../../lib/account-storage';
import {useDraftGuard} from '../organization/useDraftGuard';
import {createMatchApi,isMatchId,type MatchClickInput,type MatchSession,type MatchStartInput,type MatchSummary} from './match-api';
import './cloud-match.css';
type Props={gameId:string;studySetId:string;gameVersion:number;title:string;path:string;onNavigate:(path:string)=>boolean};
type Intent={kind:'start';input:MatchStartInput}|{kind:'click';sessionId:string;input:MatchClickInput};
const message=(error:unknown)=>error instanceof Error?error.message:'请求未能完成，请重试。';
const date=(value:string)=>new Intl.DateTimeFormat('zh-CN',{month:'short',day:'numeric',hour:'2-digit',minute:'2-digit'}).format(new Date(value));
const statuses={ready:'未开始',playing:'进行中',completed:'已完成',expired:'已过期'};
function readIntent(key:string):{intent:Intent|null;blocked:boolean}{
 const raw=appStorage.getItem(key);if(!raw)return {intent:null,blocked:false};
 try{const value=JSON.parse(raw),input=value.input;if(value.schemaVersion!==1||!input||!isMatchId(input.clientRequestId)||value.kind==='start'&&(!Number.isInteger(input.expectedGameVersion)||input.expectedGameVersion<1)||value.kind==='click'&&(!isMatchId(value.sessionId)||!isMatchId(input.cardId)||!Number.isInteger(input.expectedVersion)||input.expectedVersion<1)||!['start','click'].includes(value.kind))throw new Error();return {intent:{kind:value.kind,...(value.kind==='click'?{sessionId:value.sessionId}:{}),input} as Intent,blocked:false};}catch{return {intent:null,blocked:true};}
}
export default function CloudMatchGame(props:Props){const auth=useAuth();return <MatchWorkspace key={auth.user?.id+':'+props.studySetId+':'+props.gameId} {...props}/>;}
function MatchWorkspace({gameId,studySetId,gameVersion,title,path,onNavigate}:Props){
 const auth=useAuth(),api=useMemo(()=>createMatchApi(auth.request,studySetId,gameId),[auth.request,studySetId,gameId]);
 const key='sf-k12:match-pending:'+studySetId+':'+gameId,[initial]=useState(()=>readIntent(key));
 const [session,setSession]=useState<MatchSession|null>(null),[history,setHistory]=useState<MatchSummary[]>([]),[cursor,setCursor]=useState<string|null>(null),[pending,setPending]=useState<Intent|null>(initial.intent);
 const [loading,setLoading]=useState(true),[busy,setBusy]=useState(false),[more,setMore]=useState(false),[error,setError]=useState(''),[historyError,setHistoryError]=useState(''),[notice,setNotice]=useState(''),[refresh,setRefresh]=useState(0),[clock,setClock]=useState(Date.now()),[flash,setFlash]=useState<string[]>([]);
 const pendingRef=useRef<Intent|null>(initial.intent),scope=useRef<AbortController|null>(null),busyRef=useRef(false),canStore=useRef(captureStorageSession()),observed=useRef({at:Date.now(),elapsed:0}),sequence=useRef(0);
 const clean=useDraftGuard(!!pending||busy||initial.blocked);
 const params=new URLSearchParams(path.split('?')[1]),sessionParam=params.get('session');
 const invalid=[...params.keys()].some(name=>params.getAll(name).length>1)||!!sessionParam&&!isMatchId(sessionParam);
 const target=(id:string)=>{const next=new URLSearchParams(path.split('?')[1]);next.set('item',gameId);next.set('view','run');next.set('session',id);return path.split('?')[0]+'?'+next;};
 function accept(value:MatchSession){observed.current={at:Date.now(),elapsed:value.elapsedMs};setClock(Date.now());setSession(value);setHistory(old=>[value,...old.filter(item=>item.id!==value.id)].sort((a,b)=>b.createdAt.localeCompare(a.createdAt)||b.id.localeCompare(a.id)));}
 function saveIntent(value:Intent){
  if(!canStore.current())throw new Error('账户状态已变化，请重新确认登录。');
  const serialized=JSON.stringify({schemaVersion:1,...value});appStorage.setItem(key,serialized);if(appStorage.getItem(key)!==serialized)throw new Error('恢复凭据未能保存，这次点击尚未发送。请检查浏览器存储后再试。');
  pendingRef.current=value;setPending(value);
 }
 function clearIntent(){if(!canStore.current())return false;try{appStorage.removeItem(key);if(appStorage.getItem(key)!==null)throw new Error();pendingRef.current=null;setPending(null);return true;}catch{setError('操作已核对，但恢复凭据暂时无法清除。请再次核对，避免重复操作。');return false;}}
 useEffect(()=>{
  const controller=new AbortController();scope.current=controller;sequence.current++;setLoading(true);setError('');setHistoryError('');setMore(false);busyRef.current=false;setBusy(false);
  if(auth.status!=='authenticated'){setLoading(false);return()=>controller.abort();}
  if(invalid){setLoading(false);setError('游戏链接中的对局编号无效。');return()=>controller.abort();}
  void api.list(undefined,controller.signal).then(async page=>{
   if(controller.signal.aborted)return;setHistory(page.items);setCursor(page.nextCursor);
   const current=pendingRef.current,selected=current?.kind==='click'?current.sessionId:sessionParam??page.resumeSessionId;
   if(selected){const value=await api.get(selected,controller.signal);if(!controller.signal.aborted)accept(value);}else setSession(null);
  }).catch(reason=>{if(!controller.signal.aborted)setError(message(reason));}).finally(()=>{if(!controller.signal.aborted)setLoading(false);});
  return()=>{controller.abort();sequence.current++;};
 },[api,path,refresh,invalid,auth.status]);
 useEffect(()=>{if(!session||session.status!=='playing')return;const interval=setInterval(()=>setClock(Date.now()),500);return()=>clearInterval(interval);},[session?.id,session?.status,session?.version]);
 useEffect(()=>{if(session?.lastOutcome?.type!=='incorrect'){setFlash([]);return;}setFlash(session.lastOutcome.cardIds);const timer=setTimeout(()=>setFlash([]),750);return()=>clearTimeout(timer);},[session?.id,session?.version]);
 useEffect(()=>{if(auth.status!=='authenticated'){scope.current?.abort();sequence.current++;}},[auth.status]);
 async function perform(intent:Intent){
  if(auth.status!=='authenticated'||busyRef.current||initial.blocked||!scope.current||scope.current.signal.aborted)return;
  busyRef.current=true;setBusy(true);setError('');setNotice('');const controller=scope.current,epoch=sequence.current;
  try{
   if(pendingRef.current===null)saveIntent(intent);else if(JSON.stringify(pendingRef.current)!==JSON.stringify(intent))throw new Error('请先核对上一次操作。');
   const response=intent.kind==='start'?await api.start(intent.input,controller.signal):await api.click(intent.sessionId,intent.input,controller.signal);
   if(controller.signal.aborted||epoch!==sequence.current||!canStore.current())return;
   accept(response.session);const cleared=clearIntent();setNotice(intent.kind==='start'?'已保存新对局，离开后可以继续。':response.replayed?'已核对上一次点击，当前局面已同步。':'这一步已保存。');
   if(cleared){clean();onNavigate(target(response.session.id));}
  }catch(reason){
   if(controller.signal.aborted||epoch!==sequence.current)return;
   if(reason instanceof AuthApiError&&['version_conflict','invalid_input','job_conflict'].includes(reason.code)){
    try{if(intent.kind==='click'){const state=await api.receipt(intent.sessionId,intent.input.clientRequestId,controller.signal);if(controller.signal.aborted||epoch!==sequence.current)return;accept(state.session);}if(clearIntent()){clean();setNotice(reason.code==='version_conflict'?'已读取最新局面；刚才的点击未重复执行。游戏版本变化时，请刷新页面后开新局。':message(reason));}}catch(readError){if(!controller.signal.aborted)setError('未能核对当前局面：'+message(readError));}
   }else if(intent.kind==='click'&&pendingRef.current){
    try{const state=await api.receipt(intent.sessionId,intent.input.clientRequestId,controller.signal);if(controller.signal.aborted||epoch!==sequence.current)return;accept(state.session);if(state.receipt){clearIntent();setNotice('已确认，这一步已经保存。');}else setError('这次点击的结果尚未确认。请核对并重试，确认保存后再继续。');}catch{if(!controller.signal.aborted)setError('连接未能完成，点击结果尚未确认。请核对并重试。');}
   }else setError(message(reason));
  }finally{if(!controller.signal.aborted&&epoch===sequence.current){busyRef.current=false;setBusy(false);}}
 }
 async function loadMore(){if(!cursor||more||!scope.current)return;const controller=scope.current,epoch=sequence.current;setMore(true);setHistoryError('');try{const page=await api.list(cursor,controller.signal);if(!controller.signal.aborted&&epoch===sequence.current){setHistory(old=>[...old,...page.items.filter(item=>!old.some(previous=>previous.id===item.id))]);setCursor(page.nextCursor);}}catch(reason){if(!controller.signal.aborted)setHistoryError(message(reason));}finally{if(!controller.signal.aborted&&epoch===sequence.current)setMore(false);}}
 const locked=busy||loading||!!pending||initial.blocked||auth.status!=='authenticated';
 const elapsedLimit=session?.startedAt?Math.max(0,Date.parse(session.expiresAt)-Date.parse(session.startedAt)):0;
 const elapsed=session?.status==='playing'?Math.min(elapsedLimit,observed.current.elapsed+Math.max(0,clock-observed.current.at)):session?.elapsedMs??0;
 const explanation=session?.lastOutcome?.type==='incorrect'?'上一组没有对应，请继续选择。':session?.lastOutcome?.type==='correct'?'配对正确，继续下一组。':session?.lastOutcome?.type==='completed'?'全部配对完成，成绩已保存。':session?.selectedCardId?'第一张已保存，选择另一张对应卡片。':'选择两张相互对应的卡片。';
 return <section className="cloud-match" hidden={auth.status!=='authenticated'}><header className="cloud-match-heading"><div><span>知识配对 · 云端对局</span><h1>{session?.title??title}</h1></div><button className="btn" disabled={locked} onClick={()=>void perform({kind:'start',input:{clientRequestId:crypto.randomUUID(),expectedGameVersion:gameVersion}})}><RotateCcw size={15}/>{session?'另开新一局':'开始新一局'}</button></header>
  <p className="cloud-match-timing">选择第一张卡片后开始计时，离开页面的时间也计入。未完成的对局会保留 7 天。</p>
  {initial.blocked?<div className="cloud-match-alert" role="alert">这台设备上的恢复记录不完整，暂时无法继续操作。已保存的对局仍会保留。</div>:null}
  {loading?<p className="cloud-match-loading" role="status"><LoaderCircle size={18}/>正在读取云端对局…</p>:null}
  {error?<div className="cloud-match-alert" role="alert"><p>{error}</p><button className="btn" disabled={busy} onClick={()=>setRefresh(value=>value+1)}><RefreshCw size={14}/>重新读取</button></div>:null}
  {notice?<p className="cloud-match-notice" role="status">{notice}</p>:null}
  {pending?<div className="cloud-match-pending" role="status"><strong>有一步操作需要核对</strong><p>上一步的保存状态还未确认。请先核对，再继续游戏。</p><button className="btn btn-black" disabled={busy||loading||initial.blocked} onClick={()=>void perform(pending)}>{busy?<LoaderCircle size={15}/>:<RefreshCw size={15}/>}核对并重试同一次{pending.kind==='start'?'开局':'点击'}</button></div>:null}
  {!loading&&session?<><div className="cloud-match-stats"><span><Clock3 size={16}/>{(elapsed/1000).toFixed(1)} 秒</span><span>{session.matchedPairs} / {session.pairCount} 对</span><span>{session.attempts} 次配对尝试</span><span>{statuses[session.status]}</span></div><p className="cloud-match-feedback" role="status" aria-live="polite">{session.status==='expired'?'这局已过期，保留当前进度；请另开一局继续。':explanation}</p>
   {session.status==='completed'?<div className="cloud-match-result"><Check size={34}/><h2>全部配对完成</h2><p>{session.matchedPairs} 对 · {session.attempts} 次尝试 · 配对正确率 {session.accuracyPercent}%</p><p>用时 {(session.elapsedMs/1000).toFixed(1)} 秒，战绩已保存。</p></div>:null}
   <div className="cloud-match-board">{session.cards.map(card=>{const matched=session.matchedCardIds.includes(card.id),selected=session.selectedCardId===card.id;return <button key={card.id} className={(matched?'is-matched ':'')+(selected?'is-selected ':'')+(flash.includes(card.id)?'is-wrong':'')} disabled={locked||matched||selected||session.status==='completed'||session.status==='expired'||flash.length>0} aria-pressed={selected} aria-label={card.text} onClick={()=>void perform({kind:'click',sessionId:session.id,input:{clientRequestId:crypto.randomUUID(),expectedVersion:session.version,cardId:card.id}})}>{matched?<Check size={18}/>:null}<span>{card.text}</span></button>;})}</div><p className="cloud-match-version">{session.gameVersion===gameVersion?'这局会自动保存进度，可以随时回来继续。':'游戏内容已有更新，这局仍保留开局时的内容。'}</p></>:!loading&&!error?<div className="cloud-match-empty"><Play size={30}/><h2>准备开始一局？</h2><p>找到相关的问题与答案。每一步都会保存，离开后也能接着玩。</p></div>:null}
  <section className="cloud-match-history" aria-label="历史战绩"><header><h2><History size={18}/>我的对局</h2><span>已加载 {history.length} 局</span></header>{historyError?<p role="alert">{historyError}</p>:null}{history.map(item=><button className={session?.id===item.id?'is-current':''} key={item.id} disabled={locked} onClick={()=>{clean();onNavigate(target(item.id));}}><div><strong>{statuses[item.status]} · {item.matchedPairs}/{item.pairCount} 对</strong><span>{date(item.createdAt)} · 游戏 v{item.gameVersion}</span></div><span>{item.attempts} 次尝试{item.status==='completed'?' · '+item.accuracyPercent+'%':''}</span></button>)}{!loading&&!error&&!history.length?<p>还没有云端对局记录。</p>:null}{cursor?<button className="btn cloud-match-more" disabled={more||locked} onClick={()=>void loadMore()}>{more?'正在读取…':'加载更早的对局'}</button>:null}</section>
 </section>;
}
