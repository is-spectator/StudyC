import { useEffect, useMemo, useState } from 'react';
import { ArrowRight, BookOpen, CalendarDays, Clock3, FileText, FolderOpen, Plus } from 'lucide-react';
import { useAuth } from '../../auth/AuthProvider';
import { createStudyApi, type MaterialSummary } from '../api';
import { createLibraryApi, type LibrarySet } from '../library/api';
import { createCalendarApi, type Event } from '../calendar/api';
import { materialPath, studySetPath } from '../routes';
import MaterialPreview from './MaterialPreview';

function dayInZone(instant: number, timeZone: string) {
  const parts = new Intl.DateTimeFormat('en', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(instant);
  const part = (type: 'year' | 'month' | 'day') => parts.find(value => value.type === type)!.value;
  return `${part('year')}-${part('month')}-${part('day')}`;
}

function agendaTime(event: Event, timeZone: string) {
  if (event.time.kind === 'all_day') return '全天';
  const start = Date.parse(event.time.startsAt), end = Date.parse(event.time.endsAt);
  const crossesDay = dayInZone(start, timeZone) !== dayInZone(end, timeZone);
  const formatter = new Intl.DateTimeFormat('zh-CN', {
    timeZone,
    ...(crossesDay ? { month: 'numeric', day: 'numeric' } as const : {}),
    hour: '2-digit', minute: '2-digit', hour12: false,
  });
  return `${formatter.format(start)} – ${formatter.format(end)}`;
}

function agendaOrder(a: Event, b: Event) {
  if (a.time.kind === 'all_day' && b.time.kind !== 'all_day') return -1;
  if (a.time.kind !== 'all_day' && b.time.kind === 'all_day') return 1;
  const startDifference = a.time.kind === 'timed' && b.time.kind === 'timed'
    ? Date.parse(a.time.startsAt) - Date.parse(b.time.startsAt) : 0;
  return startDifference || a.id.localeCompare(b.id);
}

export default function HomePage({ onNavigate, onCreate, revision }: { onNavigate: (path: string) => boolean; onCreate: () => void; revision: number }) {
  const auth = useAuth();
  const api = useMemo(() => createStudyApi(auth.request), [auth.request]);
  const library = useMemo(() => createLibraryApi(auth.request), [auth.request]);
  const [sets, setSets] = useState<LibrarySet[]>([]), [materials, setMaterials] = useState<MaterialSummary[]>([]);
  const [loading, setLoading] = useState(true), [error, setError] = useState(''), [reload, setReload] = useState(0);
  const [events, setEvents] = useState<Event[]>([]), [calendarError, setCalendarError] = useState(''), [calendarLoading, setCalendarLoading] = useState(true);
  const [agendaContext, setAgendaContext] = useState<{ timeZone: string; instant: number } | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true); setError(''); setSets([]); setMaterials([]);
    void library.list({ limit: 6, sort: 'recent' }, controller.signal).then(async page => {
      if (controller.signal.aborted) return;
      setSets(page.items);
      const pages = await Promise.allSettled(page.items.slice(0, 3).map(item => api.listMaterials(item.id, undefined, controller.signal)));
      if (!controller.signal.aborted) {
        const collected = pages.flatMap(result => result.status === 'fulfilled' ? result.value.items : []);
        setMaterials(collected.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, 6));
        if (pages.some(result => result.status === 'rejected')) setError('部分学习资料暂时无法读取，请重试。');
      }
    }).catch(reason => { if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : '学习空间暂时无法读取。'); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [api, library, auth.user?.id, revision, reload]);
  useEffect(() => {
    const controller = new AbortController();
    const calendar = createCalendarApi((path, options) => auth.request(path, { ...options, signal: controller.signal }));
    setCalendarError(''); setCalendarLoading(true); setEvents([]); setAgendaContext(null);
    void calendar.settings().then(async settings => {
      if (controller.signal.aborted) return;
      const instant = Date.now(), today = dayInZone(instant, settings.timeZone);
      setAgendaContext({ timeZone: settings.timeZone, instant });
      const collected = new Map<string, Event>(), seenCursors = new Set<string>();
      let cursor: string | undefined;
      for (let pageIndex = 0; pageIndex < 50; pageIndex++) {
        const page = await calendar.list(today, today, cursor);
        if (controller.signal.aborted) return;
        if (page.timeZone !== settings.timeZone || page.settingsVersion !== settings.version) {
          throw new Error('日历时区已更新，请重新读取今天的日程。');
        }
        for (const item of page.items) collected.set(item.id, item);
        if (page.nextCursor === null) {
          setEvents([...collected.values()].filter(item => !item.cancelledAt && !item.taskCancelledAt).sort(agendaOrder));
          return;
        }
        if (seenCursors.has(page.nextCursor)) throw new Error('日程分页未能完成，请重新读取。');
        seenCursors.add(page.nextCursor);
        cursor = page.nextCursor;
      }
      throw new Error('今天的日程较多，首页暂时无法完整读取，请打开学习日历查看。');
    })
      .catch(reason => { if (!controller.signal.aborted) setCalendarError(reason instanceof Error ? reason.message : '暂时无法读取日程。'); })
      .finally(() => { if (!controller.signal.aborted) setCalendarLoading(false); });
    return () => controller.abort();
  }, [auth.request, auth.user?.id, reload]);
  const resume = sets.find(item => item.summary.continue);
  const todayLabel = agendaContext
    ? new Intl.DateTimeFormat('zh-CN', { timeZone: agendaContext.timeZone, month: 'long', day: 'numeric', weekday: 'long' }).format(agendaContext.instant)
    : calendarLoading ? '正在确认日期…' : '日期暂时无法确认';
  return <div className="trial-home">
    <div className="trial-home-main">
      <section className="trial-home-greeting"><img src="/assets/studyc/xiaoc-avatar.svg" alt="小C"/><div><h1>今天，从一个小问题开始。</h1><p>把想学的资料放在一起，慢慢读懂，牢牢记住。</p></div></section>
      {error ? <div className="cloud-error" role="alert"><p>{error}</p><button className="btn" onClick={() => setReload(value => value + 1)}>重试</button></div> : null}
      <header className="section-heading"><h2>你的资料</h2><button className="trial-text-link" onClick={() => onNavigate('/platform/studysets')}>全部学习集 <ArrowRight size={15}/></button></header>
      {loading ? <div className="cloud-loading" role="status">正在整理你的学习空间…</div> : materials.length ? <div className="trial-home-materials">{materials.map(item => <a key={item.id} className="trial-material-card" href={materialPath(item.studySetId, item.id)} onClick={event => { if (!event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey && event.button === 0) { event.preventDefault(); onNavigate(materialPath(item.studySetId, item.id)); } }}><MaterialPreview material={item} api={api}/><footer><FileText size={17}/><strong>{item.title}</strong></footer></a>)}</div> : !error ? <button className="trial-home-empty" onClick={onCreate}><Plus size={30}/><strong>{sets.length ? '添加一份新的学习资料' : '放入第一份学习资料'}</strong><span>从一个新的学习集开始。</span></button> : null}
      <header className="section-heading"><h2>继续学习</h2><button className="trial-text-link" onClick={() => onNavigate('/platform/studysets')}>查看全部 <ArrowRight size={15}/></button></header>
      <div className="trial-home-resume">{resume ? <a href={resume.summary.continue!.href} onClick={event => { if (!event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey && event.button === 0) { event.preventDefault(); onNavigate(resume.summary.continue!.href); } }}><span className="trial-home-set-icon"><BookOpen size={30}/></span><div><small>{resume.title}</small><h3>{resume.summary.continue!.label}</h3><p>{resume.summary.pendingTaskCount ? `${resume.summary.pendingTaskCount} 项任务待完成` : '回到上次的学习进度'}</p></div><ArrowRight size={19}/></a> : sets[0] ? <a href={studySetPath(sets[0].id)} onClick={event => { if (!event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey && event.button === 0) { event.preventDefault(); onNavigate(studySetPath(sets[0].id)); } }}><span className="trial-home-set-icon"><BookOpen size={30}/></span><div><small>最近更新</small><h3>{sets[0].title}</h3><p>{sets[0].summary.materialCount} 份学习资料</p></div><ArrowRight size={19}/></a> : null}<button className="trial-home-new" onClick={onCreate}><FolderOpen size={25}/><h3>为下一次好奇留个位置</h3><p>创建一个学习集，收好新的资料和想法。</p><span>创建学习集 <Plus size={15}/></span></button></div>
    </div>
    <aside className="trial-home-widgets"><section className="trial-home-tip"><span className="trial-home-tip-icon"><BookOpen size={28}/></span><h2>让资料，变成你的知识。</h2><p>读一段笔记，问一个问题，再用闪卡和练习检查理解。</p><button className="btn btn-black" onClick={() => onNavigate('/platform/studysets')}>打开学习集 <ArrowRight size={15}/></button></section><section className="trial-home-agenda"><header><CalendarDays size={21}/><h2>即将到来</h2></header><p className="trial-agenda-date">{todayLabel}</p><div className="trial-agenda-tab">今天</div>{calendarLoading ? <p role="status">正在读取日程…</p> : calendarError ? <p role="alert">{calendarError} <button className="trial-text-link" onClick={() => setReload(value => value + 1)}>重新读取</button></p> : events.length && agendaContext ? events.slice(0, 4).map(event => <button key={event.id} onClick={() => onNavigate('/platform/calendar')}><Clock3 size={14}/><span>{event.title}<small>{agendaTime(event, agendaContext.timeZone)}</small></span></button>) : <div className="trial-agenda-empty"><strong>今天，按自己的节奏来。</strong><p>安排一个学习时段，给专注留一点时间。</p></div>}<button className="trial-text-link" onClick={() => onNavigate('/platform/calendar')}>打开学习日历 <ArrowRight size={14}/></button></section></aside>
  </div>;
}
