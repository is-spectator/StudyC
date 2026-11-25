import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, BookOpen, Check, ClipboardCheck, FileText, History as HistoryIcon, RotateCcw, Search } from 'lucide-react';
import { useAuth } from '../../auth/AuthProvider';
import { AuthApiError } from '../../auth/api';
import { createMistakeApi, uuid, type Mistake, type Review, type Origin, type History } from './api';
import '../quizzes/quizzes.css';
function selection() {
    const p = new URLSearchParams(location.search);
    for (const key of ['quizId', 'fromAttempt', 'mistakeReview'])
        if (p.getAll(key).length > 1 || (p.has(key) && !uuid.test(p.get(key)!)))
            throw Error('错题链接无效，请返回全部错题。');
    if (p.has('fromAttempt') && !p.has('quizId'))
        throw Error('原作答链接缺少测验，请返回全部错题。');
    return { quizId: p.get('quizId') ?? undefined, attemptId: p.get('fromAttempt') ?? undefined, reviewId: p.get('mistakeReview') ?? undefined };
}
export default function MistakesPanel({ studySetId,onNavigate }: {
    studySetId: string; onNavigate:(path:string)=>boolean;
}) {
    const auth = useAuth();
    return <Workspace key={`${auth.user?.id}:${studySetId}`} studySetId={studySetId} onNavigate={onNavigate}/>;
}
function Workspace({ studySetId,onNavigate }: {
    studySetId: string; onNavigate:(path:string)=>boolean;
}) {
    const auth = useAuth(), scope = useRef(new AbortController()), alive = useRef(true), lifecycle = useRef(0), pending = useRef(false), retry = useRef<(() => Promise<void>) | null>(null);
    const api = useMemo(() => createMistakeApi(auth.request, studySetId, () => scope.current.signal), [auth.request, studySetId]);
    const [items, setItems] = useState<Mistake[]>([]), [cursor, setCursor] = useState<string | null>(null), [past, setPast] = useState<History[]>([]), [pastCursor, setPastCursor] = useState<string | null>(null), [chosen, setChosen] = useState<Mistake[]>([]), [review, setReview] = useState<Review | null>(null), [index, setIndex] = useState(0), [detail, setDetail] = useState<{
        quizId: string;
        questionIndex: number;
        origins: Origin[];
        nextCursor: string | null;
    } | null>(null);
    const [enabled, setEnabled] = useState(true);
    const [busy, setBusy] = useState(false), [loaded, setLoaded] = useState(false), [error, setError] = useState(''), [notice, setNotice] = useState('');
    const [query, setQuery] = useState(''), [filter, setFilter] = useState<'all' | 'wrong' | 'correct'>('all');
    const current = () => alive.current && !scope.current.signal.aborted;
    async function run(operation: () => Promise<void>, retain = false) {
        if (pending.current || auth.status !== 'authenticated')
            return;
        const epoch = lifecycle.current;
        pending.current = true;
        setBusy(true);
        setError('');
        if (retain)
            retry.current = operation;
        try {
            await operation();
            if (current() && epoch === lifecycle.current)
                retry.current = null;
        }
        catch (e) {
            if (current() && epoch === lifecycle.current) {
                setError(e instanceof Error ? e.message : '操作未完成。');
                if (e instanceof AuthApiError && ['version_conflict', 'invalid_input', 'idempotency_conflict', 'not_found'].includes(e.code))
                    retry.current = null;
            }
        }
        finally {
            if (current() && epoch === lifecycle.current) {
                pending.current = false;
                setBusy(false);
            }
        }
    }
    async function load() {
        const q = selection(), [list, history] = await Promise.all([api.list({ quizId: q.quizId, attemptId: q.attemptId }), api.history()]);
        if (current()) {
            setEnabled(list.enabled);
            setItems(list.items);
            setCursor(list.nextCursor);
            setPast(history.items);
            setPastCursor(history.nextCursor);
            setLoaded(true);
        }
    }
    function selectedReview(id?:string) {const u=new URL(location.href);if(id)u.searchParams.set('mistakeReview',id);else u.searchParams.delete('mistakeReview');onNavigate(u.pathname+u.search);}
    function show(v: Review) {
        setReview(v);
        setIndex(Math.max(0, v.questions.findIndex(q => q.selectedAnswerIndex === null)));
        selectedReview(v.id);
    }
    useEffect(() => {
        alive.current = true;
        if (scope.current.signal.aborted)
            scope.current = new AbortController();
        pending.current = false;
        void run(async () => {
            await load();
            const q = selection();
            if (q.reviewId) {
                const v = await api.get(q.reviewId);
                if (current())
                    show(v);
            }
        });
        return () => {
            alive.current = false;
            lifecycle.current++;
            scope.current.abort();
        };
    }, []);
    function start() {
        if (!chosen.length)
            return;
        const body = { clientRequestId: crypto.randomUUID(), quizId: chosen[0].quizId, questionIndices: chosen.map(x => x.questionIndex) };
        void run(async () => {
            const v = await api.start(body);
            await load();
            if (current()) {
                show(v);
                setNotice('重练单独保存，原成绩保持原样。');
            }
        }, true);
    }
    function answer(choice: number) {
        if (!review)
            return;
        const r = review, position = index, id = crypto.randomUUID();
        void run(async () => {
            const v = await api.answer(r, position, choice, id);
            if (current()) {
                setReview(v);
                setNotice('本题选择已保存');
            }
        }, true);
    }
    function submit() {
        if (!review)
            return;
        const r = review, id = crypto.randomUUID();
        void run(async () => {
            const v = await api.submit(r, id);
            await load();
            if (current()) {
                setReview(v);
                setNotice('重练成绩已保存，原作答成绩未改变。');
            }
        }, true);
    }
    const question = review?.questions[index], answered = review?.questions.filter(q => q.selectedAnswerIndex !== null).length ?? 0;
    const filtered = items.filter(item => `${item.prompt} ${item.quizTitle}`.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()) && (filter === 'all' || item.latestReview?.correct === (filter === 'correct')));
    function closeReview() { setReview(null); selectedReview(); }
    function reviewQuestion(item: Review['questions'][number]) {
        if (!review) return null;
        return <article className={`quiz-question-card ${review.status === 'submitted' ? 'is-review' : ''}`} key={item.index}>
            <div className="quiz-question-label"><span>{item.type === 'true_false' ? '判断题' : '单选题'} <b>原第 {item.originalQuestionIndex + 1} 题</b></span>{item.correctAnswerIndex !== undefined ? <span className={`quiz-answer-state ${item.correct ? 'is-correct' : 'is-wrong'}`}>{item.correct ? '回答正确' : '仍需练习'}</span> : null}</div>
            <fieldset className="quiz-question" disabled={busy || !enabled || review.status === 'submitted'}><legend>{item.prompt}</legend>{item.options.map((option, choice) => <label key={choice} className={`${item.correctAnswerIndex === choice ? 'is-correct' : ''} ${item.correctAnswerIndex !== undefined && item.selectedAnswerIndex === choice && !item.correct ? 'is-wrong' : ''}`}><input type="radio" name={`mistake-${review.id}-${item.index}`} checked={item.selectedAnswerIndex === choice} onChange={() => answer(choice)}/><span className="quiz-option-letter">{String.fromCharCode(65 + choice)}</span><span className="quiz-option-text">{option}</span>{item.selectedAnswerIndex === choice ? <Check size={17}/> : null}</label>)}</fieldset>
            {item.correctAnswerIndex !== undefined ? <div className={`quiz-feedback ${item.correct ? '' : 'is-wrong'}`}><div><strong>{item.correct ? '理解得很好' : '再看一次这个知识点'}</strong><img src="/assets/studyc/xiaoc-avatar.svg" alt="小C"/></div><p>{item.explanation}</p>{item.firstAnswerIndex !== undefined && item.selectedAnswerIndex !== null ? <small>首次选择 {String.fromCharCode(65 + item.firstAnswerIndex)}，最终选择 {String.fromCharCode(65 + item.selectedAnswerIndex)}。重练记录不改变原测验成绩。</small> : null}{item.citations?.map((citation, citationIndex) => <details key={citationIndex}><summary><BookOpen size={14}/>查看原资料 v{citation.version}{citation.page ? ` · 第 ${citation.page} 页` : ''}</summary><blockquote>{citation.quote}</blockquote><pre>{item.sourceSnapshots?.find(source => source.sourceId === citation.sourceId)?.body}</pre></details>)}</div> : null}
        </article>;
    }
    return <section className={`quiz-panel quiz-pages mistake-pages ${review ? 'has-review' : ''}`} aria-label="错题与重练">
        {error ? <div role="alert" className="quiz-error"><p>{error}</p>{retry.current ? <button className="btn" disabled={busy} onClick={() => void run(retry.current!, true)}>重试同一次请求</button> : null}{review ? <button className="btn" disabled={busy} onClick={() => void run(async () => { const value = await api.get(review.id); if (current()) { setReview(value); retry.current = null; } })}>重新读取重练进度</button> : null}<button className="btn" disabled={busy} onClick={() => { const url = new URL(location.href); url.search = ''; onNavigate(url.pathname); }}>返回全部错题</button></div> : null}
        {!enabled ? <p role="status">错题重练暂时关闭，已有错题和成绩仍可查看。</p> : null}
        <p role="status" className="quiz-status">{busy ? '正在保存或读取…' : notice}</p>
        {!review && !detail ? <>
            <header className="quiz-page-heading"><span className="quiz-title-icon"><ClipboardCheck size={29}/></span><h1>错题本</h1><button className="btn" disabled={busy} onClick={() => void run(load)}><RotateCcw size={15}/>刷新错题</button></header>
            <p className="mistake-page-intro">把错过的，再想明白。首次答错与最终答错都会保留，重练单独计分。</p>
            <div className="quiz-library-toolbar"><label className="mistake-filter"><select aria-label="错题重练状态" value={filter} onChange={event => setFilter(event.target.value as typeof filter)}><option value="all">所有错题</option><option value="wrong">最近重练仍错</option><option value="correct">最近重练答对</option></select></label><label className="quiz-search"><Search size={17}/><input aria-label="搜索已加载错题" placeholder="搜索题目或测验…" value={query} onChange={event => setQuery(event.target.value)}/></label></div>
            {location.search.includes('fromAttempt') ? <div className="mistake-filter-context"><span>仅本次原作答的错题</span><button className="quiz-text-button" disabled={busy} onClick={() => onNavigate(`/platform/studyset/${studySetId}/mistakes`)}>查看全部<ArrowRight size={14}/></button></div> : null}
            {!loaded && busy ? <p className="quiz-page-loading">正在读取错题…</p> : loaded && !items.length ? <div className="quiz-empty"><img src="/assets/studyc/xiaoc-default.svg" alt="小C"/><h2>暂时还没有错题</h2><p>完成并提交一轮练习或考试后，<br/>答错的题目会保存在这里。</p><a className="btn btn-black" href={`/platform/studyset/${studySetId}/practice`}>打开练习与考试<ArrowRight size={16}/></a></div> : <div className="mistake-list">{filtered.map(item => { const selected = chosen.some(value => value.quizId === item.quizId && value.questionIndex === item.questionIndex); return <article className={`mistake-item ${selected ? 'is-selected' : ''}`} key={`${item.quizId}:${item.questionIndex}`}><div className="mistake-item-meta"><span><FileText size={13}/>{item.quizTitle} · 原第 {item.questionIndex + 1} 题</span>{item.latestReview ? <span className={`quiz-answer-state ${item.latestReview.correct ? 'is-correct' : 'is-wrong'}`}>{item.latestReview.correct ? '最近重练答对' : '最近重练仍错'}</span> : <span>尚未重练</span>}</div><label><input type="checkbox" checked={selected} aria-label={`选择错题：${item.prompt}`} disabled={busy || !selected && chosen.length >= 20} onChange={event => setChosen(old => event.target.checked ? old[0]?.quizId === item.quizId ? [...old,item] : [item] : old.filter(value => value.questionIndex !== item.questionIndex || value.quizId !== item.quizId))}/><strong>{item.prompt}</strong></label><div className="mistake-item-bottom"><p>原作答出错 {item.wrongCount} 次 <i/>首次答错 {item.firstWrongCount} 次 <i/>最终仍错 {item.finalWrongCount} 次</p><button className="quiz-text-button" disabled={busy} onClick={() => void run(async () => { const value = await api.detail(item.quizId,item.questionIndex); if (current()) setDetail({quizId:item.quizId,questionIndex:item.questionIndex,...value}); })}>原始错答与来源<ArrowRight size={14}/></button></div></article>; })}</div>}
            {loaded && items.length > 0 && !filtered.length ? <div className="quiz-no-results"><Search size={27}/><h2>已加载错题中暂无匹配</h2><button className="quiz-text-button" onClick={() => {setQuery('');setFilter('all');}}>清除筛选</button></div> : null}
            {cursor ? <div className="quiz-more"><button className="btn" disabled={busy} onClick={() => void run(async () => { const selected = selection(), value = await api.list({quizId:selected.quizId,attemptId:selected.attemptId,cursor}); if (current()) {setItems(old => [...old,...value.items]);setCursor(value.nextCursor);} })}>加载更多错题{query ? '继续查找' : ''}</button></div> : null}
            {items.length ? <div className="mistake-selection-bar"><div><strong>已选择 {chosen.length} 道错题</strong><p>每轮选择同一测验的 1–20 道题；切换测验会重新选择。</p></div><button className="btn btn-black" disabled={busy || !enabled || !chosen.length} onClick={start}>开始重练<ArrowRight size={16}/></button></div> : null}
            <section className="quiz-history"><header><h3><HistoryIcon size={17}/>重练记录</h3></header>{!past.length ? <p>重练后可在这里继续进度，或回顾成绩。</p> : past.map(value => <button key={value.id} disabled={busy} onClick={() => void run(async () => { const item = await api.get(value.id); if (current()) show(item); })}><span className="quiz-history-icon"><ClipboardCheck size={18}/></span><span><strong>{value.title}</strong><small>{new Date(value.createdAt).toLocaleString('zh-CN')}</small></span><span className="quiz-history-state">{value.status === 'submitted' ? `最终得分 ${value.score?.finalScore}%` : `已答 ${value.answeredCount}/${value.questionCount}`}</span><span className="quiz-history-open">{value.status === 'submitted' ? '查看成绩' : '继续重练'}<ArrowRight size={14}/></span></button>)}{pastCursor ? <button className="btn" disabled={busy} onClick={() => void run(async () => { const value = await api.history(pastCursor); if (current()) {setPast(old => [...old,...value.items]);setPastCursor(value.nextCursor);} })}>更多重练记录</button> : null}</section>
        </> : null}
        {detail && !review ? <section className="mistake-origins" aria-label="原始错答记录"><button className="quiz-text-button quiz-page-back" disabled={busy} onClick={() => setDetail(null)}><ArrowLeft size={16}/>返回错题列表</button><header className="quiz-page-heading"><span className="quiz-title-icon"><HistoryIcon size={26}/></span><h1>原始错答记录</h1></header>{detail.origins.map(origin => <article key={origin.attemptId}><div className="mistake-origin-heading"><span>{new Date(origin.submittedAt).toLocaleString('zh-CN')}</span><span>{origin.firstWrong ? '首次答错' : '首次答对'} · {origin.finalWrong ? '最终仍错' : '后来改对'}</span></div><h2>{origin.question.prompt}</h2><div className="mistake-origin-selections"><span>首次选择<b>{String.fromCharCode(65 + origin.firstAnswerIndex)}</b></span><span>最终选择<b>{String.fromCharCode(65 + origin.finalAnswerIndex)}</b></span><span>正确答案<b>{String.fromCharCode(65 + origin.question.answerIndex)}</b></span></div><div className="quiz-feedback"><strong>答案解析</strong><p>{origin.question.explanation}</p>{origin.question.citations.map((citation,citationIndex) => <details key={citationIndex}><summary><BookOpen size={14}/>来源 v{citation.version}{citation.page ? ` · 第 ${citation.page} 页` : ''}</summary><blockquote>{citation.quote}</blockquote><pre>{origin.sourceSnapshots.find(source => source.sourceId === citation.sourceId)?.body}</pre></details>)}</div><a className="quiz-text-button" href={`/platform/studyset/${studySetId}/practice?quizId=${detail.quizId}&attemptId=${origin.attemptId}`}>查看原作答与成绩<ArrowRight size={15}/></a></article>)}{detail.nextCursor ? <div className="quiz-more"><button className="btn" disabled={busy} onClick={() => void run(async () => { const value = await api.detail(detail.quizId,detail.questionIndex,detail.nextCursor!); if (current()) setDetail({...detail,origins:[...detail.origins,...value.origins],nextCursor:value.nextCursor}); })}>更多原始记录</button></div> : null}</section> : null}
        {review && question ? <section aria-label="错题重练"><button className="quiz-text-button quiz-page-back" disabled={busy} onClick={closeReview}><ArrowLeft size={16}/>返回错题列表</button><header className="quiz-taking-title"><h1>{review.title}</h1><p>错题重练 · {review.status === 'submitted' ? '成绩已保存，原作答成绩未改变。' : '答案自动保存，重练单独计分。'}</p></header>{review.score ? <><div className="quiz-scores mistake-review-scores"><div><span>首次作答正确率</span><strong>{review.score.firstCorrectRate}%</strong><small>{review.score.firstCorrect}/{review.score.total} 题</small></div><div><span>最终得分</span><strong>{review.score.finalScore}%</strong><small>{review.score.finalCorrect}/{review.score.total} 题</small></div></div><div className="quiz-results-questions">{review.questions.map(item => reviewQuestion(item))}</div><button className="btn btn-black" disabled={busy} onClick={closeReview}>回到错题本<ArrowRight size={16}/></button></> : <><header className="quiz-attempt-bar"><span><ClipboardCheck size={16}/>错题重练</span><div className="quiz-bar-progress"><span style={{width:`${answered / review.questions.length * 100}%`}}/></div><b>已答 {answered}/{review.questions.length}</b></header><nav className="quiz-question-nav" aria-label="选择重练题目">{review.questions.map(item => <button key={item.index} disabled={busy} aria-current={index === item.index ? 'step' : undefined} aria-label={`第 ${item.index + 1} 道错题`} onClick={() => setIndex(item.index)}>{item.index + 1}{item.selectedAnswerIndex !== null ? <Check size={11}/> : null}</button>)}</nav><div className="quiz-taking-questions">{reviewQuestion(question)}</div><footer className="quiz-attempt-footer"><span>第 {index + 1} 题 / {review.questions.length}</span><div><button className="btn" disabled={busy || index === 0} onClick={() => setIndex(value => value - 1)}><ArrowLeft size={14}/>上一题</button><button className="btn" disabled={busy || index === review.questions.length - 1} onClick={() => setIndex(value => value + 1)}>下一题<ArrowRight size={14}/></button><button className="btn btn-black" disabled={busy || !enabled || answered !== review.questions.length} onClick={submit}>提交重练<Check size={15}/></button></div></footer></>}</section> : null}
    </section>;
}
