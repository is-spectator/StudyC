import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowRight, BookOpen, CalendarClock, Check, ChevronDown, Layers, LoaderCircle, Play, RefreshCw, RotateCcw } from 'lucide-react';
import { useAuth } from '../../auth/AuthProvider';
import { createReviewCenterApi, reviewDeckPath, type ReviewDeck, type ReviewFilter, type ReviewSummary } from './api';
import './review-center.css';

type Props={onNavigate:(path:string)=>boolean};
const message=(error:unknown)=>error instanceof Error?error.message:'暂时无法读取复习安排，请重试。';
const when=(value:string)=>new Intl.DateTimeFormat('zh-CN',{month:'short',day:'numeric',hour:'2-digit',minute:'2-digit'}).format(new Date(value));
const tabs:{id:ReviewFilter;label:string}[]=[{id:'actionable',label:'新卡与到期卡组'},{id:'resumable',label:'继续上次'},{id:'all',label:'全部卡组'}];
export default function ReviewCenter(props:Props){
  const auth=useAuth();
  if(auth.status!=='authenticated'||!auth.user)return <section className="review-center"><div className="rc-loading" role="status"><LoaderCircle className="spin"/>正在验证账户…</div></section>;
  return <OwnedReviewCenter key={auth.user.id} {...props}/>;
}
function OwnedReviewCenter({onNavigate}:Props){
  const auth=useAuth(),api=useMemo(()=>createReviewCenterApi(auth.request),[auth.request]);
  const [summary,setSummary]=useState<ReviewSummary|null>(null),[summaryError,setSummaryError]=useState(''),[summaryLoading,setSummaryLoading]=useState(true);
  const [items,setItems]=useState<ReviewDeck[]>([]),[cursor,setCursor]=useState<string|null>(null),[pageEnabled,setPageEnabled]=useState<boolean|null>(null);
  const [filter,setFilter]=useState<ReviewFilter>('actionable'),[loading,setLoading]=useState(true),[moreBusy,setMoreBusy]=useState(false),[error,setError]=useState(''),[revision,setRevision]=useState(0);
  const pageScope=useRef<AbortController|null>(null),pagination=useRef(0),paging=useRef(false);
  useEffect(()=>{
    const controller=new AbortController();setSummaryLoading(true);setSummaryError('');
    void api.summary(controller.signal).then(value=>{if(!controller.signal.aborted)setSummary(value);}).catch(reason=>{if(!controller.signal.aborted){setSummary(null);setSummaryError(message(reason));}}).finally(()=>{if(!controller.signal.aborted)setSummaryLoading(false);});
    return()=>controller.abort();
  },[api,revision]);
  useEffect(()=>{
    const controller=new AbortController();pageScope.current=controller;pagination.current++;paging.current=false;setMoreBusy(false);setLoading(true);setItems([]);setCursor(null);setPageEnabled(null);setError('');
    void api.decks({filter},controller.signal).then(page=>{if(!controller.signal.aborted){setItems(page.items);setCursor(page.nextCursor);setPageEnabled(page.enabled);}}).catch(reason=>{if(!controller.signal.aborted)setError(message(reason));}).finally(()=>{if(!controller.signal.aborted)setLoading(false);});
    return()=>controller.abort();
  },[api,filter,revision]);
  async function more(){
    const controller=pageScope.current;if(!controller||controller.signal.aborted||!cursor||paging.current)return;
    const epoch=++pagination.current;paging.current=true;setMoreBusy(true);setError('');
    try{const page=await api.decks({filter,cursor},controller.signal);if(controller.signal.aborted)return;
      if(page.nextCursor===cursor)throw new Error('分页位置没有前进，请重新读取列表。');
      setItems(old=>[...old,...page.items.filter(item=>!old.some(previous=>previous.deckId===item.deckId))]);setCursor(page.nextCursor);setPageEnabled(page.enabled);
    }catch(reason){if(!controller.signal.aborted)setError(message(reason));}finally{if(epoch===pagination.current){paging.current=false;if(!controller.signal.aborted)setMoreBusy(false);}}
  }
  const refresh=()=>setRevision(value=>value+1),enabled=summary?.enabled!==false&&pageEnabled!==false;
  return <section className="review-center" aria-label="全局间隔复习中心">
    <header className="rc-heading"><div><span className="rc-eyebrow"><CalendarClock size={15}/>YOUR DAILY REVIEW</span><h1>让记忆，慢慢扎根。</h1><p>所有学习集的间隔复习，在这里接着来。</p></div><button className="btn" onClick={refresh} disabled={summaryLoading||loading}><RefreshCw size={15}/>刷新安排</button></header>
    {!enabled?<div className="rc-disabled" role="status"><CalendarClock size={21}/><div><strong>间隔复习暂时关闭</strong><p>已有安排和记录仍然保留。现在可以浏览卡组、使用自由翻卡。</p></div></div>:null}
    {summaryError?<div className="rc-error" role="alert"><p>总览未能读取：{summaryError}</p><button className="btn" onClick={refresh}>重新读取总览</button></div>:null}
    <div className="rc-stats" aria-busy={summaryLoading}>{[
      {label:'现在到期',value:summary?.totals.dueCount,note:'按已保存的复习安排',icon:CalendarClock},
      {label:'等待初次复习',value:summary?.totals.newCount,note:'包括修改后的新版本',icon:Layers},
      {label:'可以接着复习',value:summary?.totals.resumableDeckCount,note:'仍有待处理卡片的卡组',icon:RotateCcw},
    ].map(({label,value,note,icon:Icon})=><article key={label}><span><Icon size={17}/>{label}</span><strong>{value===undefined?'—':value.toLocaleString()}</strong><small>{note}</small></article>)}</div>
    <div className="rc-overview"><section className="rc-about"><div><span className="rc-eyebrow">A LITTLE, OFTEN</span><h2>每天一点，留给下一次。</h2><p>{summary?`已包含闪卡组的 ${summary.totals.studySetCount} 个学习集中，共有 ${summary.totals.deckCount} 个卡组、${summary.totals.cardCount} 张卡片。`:'按自己的节奏，重新遇见学过的内容。'}</p>{summary?<p>{summary.totals.scheduledCount} 张卡片尚未到期。{summary.totals.nextDueAt?'最近一次到期：'+when(summary.totals.nextDueAt)+'。':'复习后会安排下一次时间。'}</p>:null}<button className="rc-text-button" onClick={()=>onNavigate('/platform/studysets')}>打开我的学习集<ArrowRight size={15}/></button></div><img src="/assets/studyc/pictogram-flashcards.svg" alt=""/></section>
    <section className="rc-activity" aria-label="最近七个UTC日的实际复习记录"><header><div><span className="rc-eyebrow">LAST 7 DAYS · UTC</span><h2>复习的足迹</h2></div>{summary?<span><strong>{summary.recent.totalReviews}</strong> 次自评</span>:null}</header>{summary?<><div className="rc-bars">{summary.recent.days.map(day=><div key={day.date}><span>{day.count}</span><div className="rc-bar-track"><i style={{height:`${day.count===0?0:Math.max(5,day.count/Math.max(1,...summary.recent.days.map(item=>item.count))*100)}%`}}/></div><small>{Number(day.date.slice(5,7))}/{Number(day.date.slice(8))}</small></div>)}</div><p>{summary.recent.activeDays} 个 UTC 日留下有效复习记录。统计已完成的间隔复习自评。</p></>:<div className="rc-chart-placeholder">{summaryLoading?'正在读取实际记录…':'记录暂不可用'}</div>}</section></div>
    <section className="rc-library"><header><div><h2>找到今天的节奏</h2><p>选择一个卡组，开始复习或接着上次的进度。</p></div><span className="rc-loaded">已加载 {items.length} 个卡组{cursor?' · 还有更多':''}</span></header>
      <div className="rc-tabs" role="group" aria-label="筛选复习卡组">{tabs.map(tab=><button key={tab.id} aria-pressed={filter===tab.id} onClick={()=>setFilter(tab.id)}>{tab.label}{tab.id==='resumable'&&summary?<span>{summary.totals.resumableDeckCount}</span>:null}</button>)}</div>
      {error?<div className="rc-error" role="alert"><p>{error}</p><button className="btn" onClick={refresh}>重新读取列表</button>{cursor?<button className="btn" disabled={moreBusy} onClick={()=>void more()}>重试加载更多</button>:null}</div>:null}
      {loading?<div className="rc-loading" role="status"><LoaderCircle className="spin"/>正在读取全部学习集的复习安排…</div>:!error&&!items.length?<div className="rc-empty"><span><Check size={30}/></span><h3>{filter==='all'?'还没有闪卡组':filter==='resumable'?'没有需要继续的复习':'现在没有新卡或到期卡片'}</h3><p>{filter==='all'?'在学习集中添加卡组，安排会汇集到这里。':filter==='resumable'?'已保存的自评仍保留在复习记录中。':'下次到期时再来，也可以浏览全部卡组。'}</p><button className="btn" onClick={()=>filter==='all'?onNavigate('/platform/studysets'):setFilter('all')}>{filter==='all'?'打开学习集':'浏览全部卡组'}<ArrowRight size={15}/></button></div>:null}
      {!loading&&items.length?<div className="rc-deck-grid">{items.map(deck=><article key={deck.deckId} className="rc-deck"><div className="rc-deck-top"><span className="rc-deck-icon"><Layers size={22}/></span><span>{deck.cardCount} 张卡片</span></div><p className="rc-set-name"><BookOpen size={13}/>{deck.studySetTitle}</p><h3>{deck.title}</h3><div className="rc-deck-counts"><span><strong>{deck.dueCount}</strong>现在到期</span><span><strong>{deck.newCount}</strong>新卡</span><span><strong>{deck.scheduledCount}</strong>未到期</span></div><p className="rc-deck-date">{deck.nextDueAt?'下次到期 '+when(deck.nextDueAt):deck.lastReviewedAt?'上次实际复习 '+when(deck.lastReviewedAt):'还没有保存间隔复习自评'}</p><div className="rc-deck-actions">{deck.resume?<button className="btn btn-black" disabled={!enabled} onClick={()=>onNavigate(reviewDeckPath(deck,true))}><Play size={14}/>继续上次<ArrowRight size={15}/></button>:<button className="btn btn-black" disabled={!enabled||deck.newCount+deck.dueCount===0} onClick={()=>onNavigate(reviewDeckPath(deck))}>打开复习安排<ArrowRight size={15}/></button>}<button className="rc-text-button" onClick={()=>onNavigate(reviewDeckPath(deck))}>浏览卡组</button></div>{deck.resume?<small className="rc-resume-note">本轮还有 {deck.resume.remainingCount} 张卡片待复习。</small>:null}</article>)}</div>:null}
      {!loading&&cursor?<button className="btn rc-load-more" disabled={moreBusy} onClick={()=>void more()}>{moreBusy?<LoaderCircle size={15} className="spin"/>:<ChevronDown size={15}/>}加载更多卡组</button>:null}
    </section>
    <footer className="rc-footnote"><p>修改过的卡片会重新加入初次复习。回收站中的内容暂不计入安排。</p><p>自评次数和复习频率是学习记录，不代表客观掌握率。最近七日按 UTC 日期统计，到期时间按设备时区显示。{summary?'统计更新于 '+when(summary.serverNow)+'。':''}</p></footer>
  </section>;
}
