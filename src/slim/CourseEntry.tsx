import {useEffect,useMemo,useState} from 'react';
import {ArrowRight,BookOpen,RefreshCw} from 'lucide-react';
import {useAuth} from '../auth/AuthProvider';
import {captureStorageSession} from '../lib/account-storage';
import {createCourseMarketApi,type ClassroomSummary} from './course-market-api';

/** One next course for the single child; material-task checkboxes stay separate. */
export default function CourseEntry({onNavigate}:{onNavigate:(path:string)=>boolean}) {
  const {request,user}=useAuth(),api=useMemo(()=>createCourseMarketApi(request),[request]);
  const [items,setItems]=useState<ClassroomSummary[]>([]),[loading,setLoading]=useState(true),[error,setError]=useState(''),[revision,setRevision]=useState(0);
  useEffect(()=>{
    const controller=new AbortController(),current=captureStorageSession();setLoading(true);setError('');setItems([]);
    api.sessions(controller.signal).then(value=>{if(current()&&!controller.signal.aborted)setItems(value)}).catch(e=>{if(current()&&!controller.signal.aborted)setError(e instanceof Error?e.message:'课程暂时没有读到。')}).finally(()=>{if(current()&&!controller.signal.aborted)setLoading(false)});
    return()=>controller.abort();
  },[api,user?.id,revision]);
  const next=items.find(item=>item.status!=='completed'),last=items.find(item=>item.status==='completed');
  return <section className="reviewed-courses" aria-label="孩子的课程">
    <header className="reviewed-course-heading"><h2><BookOpen size={22}/>孩子的课程</h2></header>
    {loading?<p role="status">正在找回上次的课堂…</p>:null}
    {error?<div className="cloud-error" role="alert"><p>{error}</p><button className="btn" onClick={()=>setRevision(v=>v+1)}><RefreshCw size={15}/>重新读取课程</button></div>:null}
    {!loading&&!error?<>
      <p>{next?`${next.title} · ${next.status==='paused'?'上次暂停的位置已保存':'可以从上次的位置继续'}`:'从一节现成短课开始，孩子可以看图、动手尝试，遇到困难时获得帮助。'}</p>
      <button className="btn btn-black" onClick={()=>onNavigate(next?`/platform/classroom/${next.id}`:'/platform/market')}>{next?'继续这节课':'去市场挑一节课'}<ArrowRight size={16}/></button>
      {next?<button className="btn" onClick={()=>onNavigate('/platform/market')}>看看其他课程</button>:null}
      {last?<button className="btn" onClick={()=>onNavigate(`/platform/classroom/${last.id}`)}>查看上次课堂简报</button>:null}
      <button className="btn" onClick={()=>onNavigate('/platform/courses')}>我的课程</button>
    </>:null}
    <p className="cloud-field-hint">市场里的课程为自编样板试用。上传资料、资料计划和已有课堂记录仍可继续使用。</p>
  </section>;
}
