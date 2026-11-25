import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, BookOpen, Check, CheckCheck, CheckCircle2, ChevronRight, ClipboardCheck, FileText, GraduationCap, Grid2X2, History, List, LoaderCircle, Plus, RotateCcw, Search, X } from 'lucide-react';
import { useAuth } from '../../auth/AuthProvider';
import { AuthApiError } from '../../auth/api';
import type { MaterialSummary } from '../api';
import { createQuizApi, type Attempt, type AttemptSummary, type Generation, type GenerationInput, type Quiz, type Question } from './api';
import SubmitDialog from './SubmitDialog';
import './quizzes.css';

export default function QuizzesPanel(props: { studySetId: string; materials: MaterialSummary[] }) {
  const auth = useAuth();
  return <QuizWorkspace key={`${auth.user?.id ?? 'none'}:${props.studySetId}`} {...props} />;
}
function QuizWorkspace({ studySetId, materials }: { studySetId: string; materials: MaterialSummary[] }) {
  const auth = useAuth();
  const scope = useRef(new AbortController());
  const api = useMemo(() => createQuizApi(auth.request, studySetId, () => scope.current.signal), [auth.request, studySetId]);
  const alive = useRef(true), pending = useRef(false), activeSelection = useRef(0), lifecycle = useRef(0);
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [notice, setNotice] = useState('');
  const retry = useRef<(() => Promise<void>) | null>(null);
  const [quizzes, setQuizzes] = useState<Quiz[]>([]), [cursor, setCursor] = useState<string | null>(null);
  const [jobs, setJobs] = useState<Generation[]>([]), [selected, setSelected] = useState<string[]>([]);
  const [single, setSingle] = useState(3), [binary, setBinary] = useState(2), [language, setLanguage] = useState<'zh-CN' | 'en'>('zh-CN');
  const [quiz, setQuiz] = useState<Quiz | null>(null), [history, setHistory] = useState<AttemptSummary[]>([]), [historyCursor, setHistoryCursor] = useState<string | null>(null);
  const [attempt, setAttempt] = useState<Attempt | null>(null), [index, setIndex] = useState(0), [loaded, setLoaded] = useState(false);
  const [page, setPage] = useState<'library' | 'create' | 'detail' | 'attempt' | 'results'>(() => new URLSearchParams(location.search).get('view') === 'create' ? 'create' : 'library');
  const [step, setStep] = useState(1), [query, setQuery] = useState(''), [layout, setLayout] = useState<'grid' | 'list'>('grid');
  const [tab, setTab] = useState<'quizzes' | 'jobs'>('quizzes'), [allQuestions, setAllQuestions] = useState(false);
  const [confirmSubmit,setConfirmSubmit]=useState(false);
  const allowed = auth.status === 'authenticated';
  const canApply = () => alive.current && !scope.current.signal.aborted;
  async function perform(operation: () => Promise<void>, retain = false) {
    if (pending.current || !allowed) return;
    const epoch = lifecycle.current;
    pending.current = true; setBusy(true); setError(''); setNotice('');
    if (retain) retry.current = operation;
    try { await operation(); if (canApply() && epoch === lifecycle.current) retry.current = null; }
    catch (failure) {
      if (canApply() && epoch === lifecycle.current && !(failure instanceof Error && failure.name === 'AbortError')) {
        setError(failure instanceof Error ? failure.message : '请求未完成，请重试。');
        if (failure instanceof AuthApiError && ['version_conflict', 'job_conflict', 'invalid_input', 'idempotency_conflict'].includes(failure.code)) retry.current = null;
      }
    } finally { if (canApply() && epoch === lifecycle.current) { pending.current = false; setBusy(false); } }
  }
  async function load() {
    const epoch = activeSelection.current;
    const [page, generations] = await Promise.all([api.list(), api.generations()]);
    if (canApply() && epoch === activeSelection.current) { setQuizzes(page.items); setCursor(page.nextCursor); setJobs(generations.items.filter(job => job.kind === 'quiz')); setLoaded(true); }
  }
  useEffect(() => {
    alive.current = true;
    if (scope.current.signal.aborted) scope.current = new AbortController();
    pending.current = false;
    void perform(async()=>{await load();const p=new URLSearchParams(location.search),qid=p.get('quizId'),aid=p.get('attemptId');const valid=/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;if((qid&&!valid.test(qid))||(aid&&!valid.test(aid))||(aid&&!qid))throw new Error('原作答链接无效。');if(qid){await openQuiz(qid);if(aid){const v=await api.resume(qid,aid);if(canApply()){reflectSelection(qid,aid);setAttempt(v);setPage(v.status === 'submitted' ? 'results' : 'attempt');setIndex(Math.max(0,v.questions.findIndex(q=>q.selectedAnswerIndex===null)));}}}});
    return () => { alive.current = false; scope.current.abort(); activeSelection.current++; lifecycle.current++; };
    // The keyed account/set component owns this lifetime; auth transport itself fences session changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  async function openQuiz(id: string) {
    const epoch = ++activeSelection.current;
    const [value, past] = await Promise.all([api.get(id), api.history(id)]);
    if (canApply() && epoch === activeSelection.current) { reflectSelection(value.id);setQuiz(value); setAttempt(null); setHistory(past.items); setHistoryCursor(past.nextCursor); setIndex(0); setPage('detail'); setAllQuestions(false); }
  }
  async function finishGeneration(job: Generation, saveId: string) {
    const started = Date.now();
    while (['queued', 'running'].includes(job.status)) {
      if (!canApply()) return;
      setNotice(job.status === 'queued' ? '测验已加入队列，正在等待生成…' : '正在根据所选资料生成题目…');
      if (Date.now() - started > 120000) throw new Error('生成仍在进行，可从下方生成记录继续读取。');
      await new Promise<void>((resolve, reject) => {
        const cancel = () => { clearTimeout(timer); reject(new DOMException('Aborted', 'AbortError')); };
        const timer = setTimeout(() => { scope.current.signal.removeEventListener('abort', cancel); resolve(); }, 1500);
        scope.current.signal.addEventListener('abort', cancel, { once: true });
      });
      job = await api.generation(job.id);
    }
    if (job.status !== 'succeeded') throw new Error(`本次生成未成功（${job.errorCode ?? job.status}）。资料和历史成绩已保留，可重新发起生成。`);
    const value = await api.materialize(job.id, saveId);
    await load(); await openQuiz(value.id);
    if (canApply()) setNotice('测验已保存，选择练习或考试即可开始。');
  }
  function generate() {
    const sources = materials.filter(material => selected.includes(material.id)).map(({ id, version }) => ({ materialId: id, version }));
    const input: GenerationInput = { clientRequestId: crypto.randomUUID(), kind: 'quiz', sources, config: { language, singleChoiceCount: single, trueFalseCount: binary } };
    const saveId = crypto.randomUUID(); let job: Generation | null = null;
    void perform(async () => { job ??= await api.generate(input); if (canApply()) setJobs(old => [job!, ...old.filter(value => value.id !== job!.id)]); await finishGeneration(job, saveId); }, true);
  }
  function start(mode: 'practice' | 'exam') {
    if (!quiz) return;
    const id = crypto.randomUUID(), target = quiz.id;
    void perform(async () => { const value = await api.start(target, mode, id); const past = await api.history(target); if (canApply()) { reflectSelection(value.quizId,value.id);setAttempt(value); setHistory(past.items); setHistoryCursor(past.nextCursor); setIndex(0); setPage('attempt'); setAllQuestions(false); setNotice('作答会自动保存，可随时从历史记录继续。'); } }, true);
  }
  function answer(choice: number, questionIndex = index) {
    if (!attempt) return;
    const captured = attempt, id = crypto.randomUUID();
    void perform(async () => { const value = await api.answer(captured, questionIndex, choice, id); if (canApply()) { setAttempt(value); setHistory(old => old.map(item => item.id === value.id ? { ...item, answeredCount: value.questions.filter(q => q.selectedAnswerIndex !== null).length } : item)); setNotice('答案已保存'); } }, true);
  }
  function submit() {
    if (!attempt) return;
    const captured = attempt, id = crypto.randomUUID();
    void perform(async () => {
      const value = await api.submit(captured, id); const past = await api.history(captured.quizId);
      if (canApply()) { reflectSelection(value.quizId,value.id);setAttempt(value); setHistory(past.items); setHistoryCursor(past.nextCursor); setPage('results'); setNotice('已提交并保存成绩。'); }
    }, true);
  }
  const question = attempt?.questions[index];
  const answered = attempt?.questions.filter(value => value.selectedAnswerIndex !== null).length ?? 0;
  const totalsValid = Number.isInteger(single) && Number.isInteger(binary) && single >= 0 && single <= 10 && binary >= 0 && binary <= 10 && single + binary >= 1;
  const filtered = quizzes.filter(value => value.title.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));
  const sourceNames = materials.filter(material => selected.includes(material.id));
  function reflectSelection(quizId?:string,attemptId?:string,creating=false){const url=new URL(location.href);for(const key of ['quizId','attemptId','view'])url.searchParams.delete(key);if(quizId)url.searchParams.set('quizId',quizId);if(attemptId)url.searchParams.set('attemptId',attemptId);if(creating)url.searchParams.set('view','create');window.history.replaceState(window.history.state,'',url);}
  const openCreate = () => { reflectSelection(undefined,undefined,true);setStep(1); setPage('create'); setError(''); setNotice(''); };
  const backToLibrary = () => { reflectSelection();setPage('library'); setError(''); setNotice(''); };
  const resume = (value: AttemptSummary) => {
    if (!quiz) return;
    void perform(async () => {
      const resumed = await api.resume(quiz.id, value.id);
      if (canApply()) {
        reflectSelection(resumed.quizId,resumed.id);setAttempt(resumed); setPage(resumed.status === 'submitted' ? 'results' : 'attempt');
        setIndex(Math.max(0, resumed.questions.findIndex(item => item.selectedAnswerIndex === null)));
        setAllQuestions(false);
      }
    });
  };
  const historyList = <section className="quiz-history"><header><h3><History size={17}/>作答记录</h3><button className="quiz-text-button" disabled={busy} onClick={() => quiz && void perform(async () => { const past = await api.history(quiz.id); if (canApply()) { setHistory(past.items); setHistoryCursor(past.nextCursor); } })}><RotateCcw size={14}/>刷新</button></header>
    {!history.length ? <p>从一次练习开始，进度和成绩会保存在这里。</p> : history.map(value => <button key={value.id} disabled={busy || !allowed} onClick={() => resume(value)}><span className="quiz-history-icon">{value.mode === 'exam' ? <GraduationCap size={19}/> : <ClipboardCheck size={19}/>}</span><span><strong>{value.mode === 'exam' ? '模拟考试' : '日常练习'}</strong><small>{new Date(value.createdAt).toLocaleString('zh-CN')}</small></span><span className="quiz-history-state">{value.status === 'submitted' ? `已提交 · ${value.finalCorrect}/${value.questionCount}` : `已答 ${value.answeredCount}/${value.questionCount}`}</span><span className="quiz-history-open">{value.status === 'submitted' ? '查看成绩' : '继续作答'}<ChevronRight size={15}/></span></button>)}
    {historyCursor ? <button className="btn" disabled={busy || !allowed} onClick={() => void perform(async () => { if (!quiz) return; const past = await api.history(quiz.id, historyCursor); if (canApply()) { setHistory(old => [...old, ...past.items]); setHistoryCursor(past.nextCursor); } })}>加载更多记录</button> : null}
  </section>;
  function renderQuestion(item: Question, readOnly = false) {
    if (!attempt) return null;
    const exposed = item.correctAnswerIndex !== undefined;
    return <article className={`quiz-question-card ${readOnly ? 'is-review' : ''}`} key={item.index}>
      <div className="quiz-question-label"><span>{item.type === 'true_false' ? '判断题' : '单选题'} <b>{item.index + 1}</b></span>{exposed ? <span className={`quiz-answer-state ${item.correct ? 'is-correct' : 'is-wrong'}`}>{item.correct ? '回答正确' : '仍需练习'}</span> : null}</div>
      <fieldset className="quiz-question" disabled={busy || !allowed || readOnly || attempt.status === 'submitted'}><legend>{item.prompt}</legend>{item.options.map((option, choice) => <label className={`${exposed && item.correctAnswerIndex === choice ? 'is-correct' : ''} ${exposed && item.selectedAnswerIndex === choice && !item.correct ? 'is-wrong' : ''}`} key={choice}><input type="radio" name={`question-${attempt.id}-${item.index}`} checked={item.selectedAnswerIndex === choice} onChange={() => answer(choice, item.index)}/><span className="quiz-option-letter">{String.fromCharCode(65 + choice)}</span><span className="quiz-option-text">{option}</span>{item.selectedAnswerIndex === choice ? <Check size={18}/> : null}</label>)}</fieldset>
      {exposed ? <div className={`quiz-feedback ${item.correct ? '' : 'is-wrong'}`}><div><strong>{item.correct ? '理解得很好' : '再看一次这个知识点'}</strong><img src="/assets/studyc/xiaoc-avatar.svg" alt="小C"/></div><p>{item.explanation}</p>{!readOnly && attempt.mode === 'practice' && attempt.status !== 'submitted' ? <small>你可以重新选择；首次作答和修改记录都会保留。</small> : null}{item.history && item.history.length > 1 ? <p className="quiz-answer-history">本题记录：{item.history.map((value, position) => `${position + 1}. ${String.fromCharCode(65 + value.answerIndex)}（${value.correct ? '正确' : '错误'}）`).join(' → ')}</p> : null}
        {item.citations?.map((citation, citationIndex) => { const source = attempt.sourceSnapshots?.find(value => value.sourceId === citation.sourceId), current = materials.find(value => value.id === citation.materialId); return <details key={citationIndex}><summary><BookOpen size={14}/>查看来源：{source?.title ?? '资料'} · v{citation.version}{citation.page ? ` · 第 ${citation.page} 页` : ''}{current && current.version !== citation.version ? `（当前 v${current.version}）` : ''}</summary><blockquote>{citation.quote}</blockquote>{source ? <details><summary>阅读生成时的完整资料</summary><pre>{source.body}</pre></details> : null}</details>; })}
      </div> : null}
    </article>;
  }
  return <section className={`quiz-panel quiz-pages quiz-page-${page}`} aria-label="资料测验">
    {!allowed ? <p className="quiz-auth-status" role="status">请先恢复登录，已经保存的答案会保留。</p> : null}
    {error ? <div className="quiz-error" role="alert"><p>{error}</p>{retry.current ? <button className="btn" disabled={busy || !allowed} onClick={() => void perform(retry.current!, true)}>重试同一次请求</button> : <button className="btn" disabled={busy || !allowed} onClick={() => void perform(load)}>重新读取测验</button>}{attempt ? <button className="btn" disabled={busy || !allowed} onClick={() => void perform(async () => { const value = await api.resume(attempt.quizId, attempt.id); if (canApply()) { setAttempt(value); retry.current = null; } })}>重新读取已保存答案</button> : null}</div> : null}
    <p className="quiz-status" role="status" aria-live="polite">{notice || (busy ? '正在处理，请稍候…' : '')}</p>
    {page === 'library' ? <>
      <header className="quiz-page-heading"><span className="quiz-title-icon"><GraduationCap size={31}/></span><h1>练习与考试</h1><button className="btn btn-black" disabled={busy || !allowed} onClick={openCreate}><Plus size={18}/>创建测验</button></header>
      <div className="quiz-page-tabs" role="tablist" aria-label="测验内容"><button role="tab" aria-selected={tab === 'quizzes'} onClick={() => setTab('quizzes')}>我的测验</button><button role="tab" aria-selected={tab === 'jobs'} onClick={() => setTab('jobs')}>生成记录</button></div>
      {tab === 'quizzes' ? <><div className="quiz-library-toolbar"><span className="quiz-library-total"><ClipboardCheck size={16}/>已加载 {quizzes.length} 份测验</span><div className="quiz-layout"><button aria-label="测验网格视图" aria-pressed={layout === 'grid'} onClick={() => setLayout('grid')}><Grid2X2 size={18}/></button><button aria-label="测验列表视图" aria-pressed={layout === 'list'} onClick={() => setLayout('list')}><List size={18}/></button></div><label className="quiz-search"><Search size={17}/><input aria-label="搜索已加载测验" value={query} onChange={event => setQuery(event.target.value)} placeholder="搜索测验…"/></label></div>
        {!loaded && busy ? <div className="quiz-page-loading"><LoaderCircle className="spin" size={22}/>正在读取测验…</div> : loaded && !quizzes.length ? <div className="quiz-empty"><img src="/assets/studyc/xiaoc-default.svg" alt="小C"/><h2>自我测验</h2><p>把资料变成适合你的问题。<br/>先练一遍，再发现值得重温的知识。</p><button className="btn btn-black" disabled={busy || !allowed} onClick={openCreate}><Plus size={17}/>创建第一份测验</button></div> : <div className={`quiz-saved-list is-${layout}`}>{filtered.map(value => <button key={value.id} disabled={busy || !allowed} onClick={() => void perform(() => openQuiz(value.id))}><span className="quiz-cover"><img src="/assets/studyc/pictogram-test.svg" alt=""/></span><span className="quiz-card-description"><strong>{value.title}</strong><small>{value.questionCount} 道题 · {new Date(value.createdAt).toLocaleDateString('zh-CN')}</small></span><ArrowRight size={17}/></button>)}</div>}
        {loaded && quizzes.length > 0 && !filtered.length ? <div className="quiz-no-results"><Search size={28}/><h2>已加载测验中暂无匹配</h2><button className="quiz-text-button" onClick={() => setQuery('')}>清除搜索</button></div> : null}
        {cursor ? <div className="quiz-more"><button className="btn" disabled={busy || !allowed} onClick={() => void perform(async () => { const next = await api.list(cursor); if (canApply()) { setQuizzes(old => [...old, ...next.items]); setCursor(next.nextCursor); } })}>{query ? '加载更多测验继续查找' : '加载更多测验'}</button></div> : null}
      </> : <section className="quiz-generation-list"><header><h2>最近生成记录</h2><button className="quiz-text-button" disabled={busy} onClick={() => void perform(load)}><RotateCcw size={14}/>刷新</button></header>{!jobs.length ? <div className="quiz-empty"><img src="/assets/studyc/pictogram-test.svg" alt=""/><h2>从你的资料开始</h2><p>新生成的测验会保留在这里。</p><button className="btn btn-black" disabled={busy} onClick={openCreate}>创建测验</button></div> : jobs.map(job => <div className="quiz-job" key={job.id}><span className={`quiz-job-mark is-${job.status}`}>{job.status === 'succeeded' ? <CheckCircle2 size={19}/> : ['queued','running'].includes(job.status) ? <LoaderCircle size={19}/> : <X size={19}/>}</span><div><strong>{({succeeded:'生成完成',queued:'等待生成',running:'正在生成',failed:'生成失败',cancelled:'已取消',interrupted:'生成中断'} as Record<string,string>)[job.status] ?? '状态待确认'}</strong><small>任务 {job.id.slice(0,8)}{job.errorCode ? ` · ${job.errorCode}` : ''}</small></div>{['queued','running','succeeded'].includes(job.status) ? <button className="btn" disabled={busy || !allowed} onClick={() => { const saveId = crypto.randomUUID(); void perform(async () => finishGeneration(await api.generation(job.id), saveId), true); }}>继续读取<ArrowRight size={15}/></button> : <button className="quiz-text-button" disabled={busy} onClick={openCreate}>重新配置</button>}</div>)}</section>}
    </> : null}
    {page === 'create' ? <div className="quiz-create-page"><header><span className="quiz-title-icon"><ClipboardCheck size={25}/></span><h1>创建测验</h1><button className="btn" disabled={busy} onClick={backToLibrary}><X size={17}/>退出</button></header><div className="quiz-create-layout"><div><p className="quiz-step-count">{step}/4</p><h2>{['','你想如何创建测验？','选择这次学习的资料','按照自己的节奏出题','准备好开始了吗？'][step]}</h2><fieldset className="quiz-create" disabled={busy || !allowed}>
      {step === 1 ? <button className="quiz-create-source" onClick={() => setStep(2)}><span><img src="/assets/studyc/pictogram-read.svg" alt=""/></span><strong>从资料创建</strong><p>根据你保存的笔记和 PDF 生成题目。</p><ArrowRight size={21}/></button> : null}
      {step === 2 ? <><p>选择 1–5 份资料；测验会保留使用时的版本与来源。</p>{!materials.length ? <div className="quiz-no-sources"><FileText size={35}/><h3>先添加一份学习资料</h3><p>回到学习集上传资料或保存一份笔记，再来创建测验。</p></div> : <div className="quiz-sources">{materials.map(material => <label key={material.id}><input type="checkbox" checked={selected.includes(material.id)} disabled={!selected.includes(material.id) && selected.length >= 5} onChange={event => setSelected(old => event.target.checked ? [...old, material.id] : old.filter(id => id !== material.id))}/><FileText size={19}/><span>{material.title}<small>版本 {material.version}</small></span>{selected.includes(material.id) ? <Check size={16}/> : null}</label>)}</div>}</> : null}
      {step === 3 ? <><p>每次最多 20 道题；练习和考试都可以使用这份测验。</p><div className="quiz-controls"><label><span>单选题<small>从多个选项中选出一个答案</small></span><input aria-label="单选题数量" type="number" min="0" max="10" value={single} onChange={event => setSingle(Number(event.target.value))}/></label><label><span>判断题<small>判断一个表述是否正确</small></span><input aria-label="判断题数量" type="number" min="0" max="10" value={binary} onChange={event => setBinary(Number(event.target.value))}/></label><label><span>题目语言</span><select aria-label="测验题目语言" value={language} onChange={event => setLanguage(event.target.value as 'zh-CN'|'en')}><option value="zh-CN">中文</option><option value="en">English</option></select></label></div>{!totalsValid ? <p className="quiz-validation" role="alert">每类题目填写 0–10 的整数，总题数至少为 1。</p> : null}</> : null}
      {step === 4 ? <div className="quiz-create-summary"><h3>{single + binary} 道题，围绕你的资料</h3><dl><div><dt>题型</dt><dd>{single} 道单选 · {binary} 道判断</dd></div><div><dt>语言</dt><dd>{language === 'zh-CN' ? '中文' : 'English'}</dd></div><div><dt>所选资料</dt><dd>{sourceNames.map(item => <span key={item.id}><FileText size={14}/>{item.title} · v{item.version}</span>)}</dd></div></dl><p>点击生成后将调用当前配置的模型。生成完成后，你可以先练习，或开始一次模拟考试。</p></div> : null}
      <footer>{step > 1 ? <button className="quiz-text-button" onClick={() => setStep(value => value - 1)}><ArrowLeft size={16}/>上一步</button> : <span/>}{step < 4 ? <button className="btn btn-black" disabled={step === 2 && !selected.length || step === 3 && !totalsValid} onClick={() => setStep(value => value + 1)}>继续<ArrowRight size={16}/></button> : <button className="btn btn-black" disabled={!selected.length || !totalsValid} onClick={generate}>{busy ? <LoaderCircle size={16}/> : <Plus size={16}/>}生成 {single + binary} 道题</button>}</footer>
    </fieldset></div><aside className="quiz-create-illustration"><img src="/assets/studyc/pictogram-test.svg" alt="测验"/><span>{single + binary}</span><p>给每个知识点，一次想清楚的机会。</p></aside></div></div> : null}
    {page === 'detail' && quiz ? <><button className="quiz-text-button quiz-page-back" disabled={busy} onClick={backToLibrary}><ArrowLeft size={16}/>全部测验</button><header className="quiz-detail-heading"><span className="quiz-detail-cover"><img src="/assets/studyc/pictogram-test.svg" alt=""/></span><div><h1>{quiz.title}</h1><p>{quiz.questionCount} 道题 · 创建于 {new Date(quiz.createdAt).toLocaleDateString('zh-CN')}</p></div></header><div className="quiz-mode-choices"><button disabled={busy || !allowed} onClick={() => start('practice')}><span><ClipboardCheck size={25}/></span><h2>练习模式</h2><p>答完一道，看懂一道。即时反馈，允许修改答案。</p><strong>开始新练习<ArrowRight size={17}/></strong></button><button disabled={busy || !allowed} onClick={() => start('exam')}><span><GraduationCap size={25}/></span><h2>模拟考试</h2><p>独立完成整份试卷，提交后统一查看答案和成绩。</p><strong>开始新考试<ArrowRight size={17}/></strong></button></div>{historyList}</> : null}
    {page === 'attempt' && attempt && question ? <><button className="quiz-text-button quiz-page-back" disabled={busy} onClick={() => {if(quiz)reflectSelection(quiz.id);setPage('detail');}}><ArrowLeft size={16}/>返回测验</button><header className="quiz-attempt-bar"><span><ClipboardCheck size={17}/>{attempt.mode === 'exam' ? '模拟考试' : '日常练习'}</span><div className="quiz-bar-progress"><span style={{width:`${answered / attempt.questions.length * 100}%`}}/></div><b>{answered}/{attempt.questions.length}</b><button className="quiz-text-button" aria-pressed={allQuestions} onClick={() => setAllQuestions(value => !value)}>{allQuestions ? '逐题查看' : '查看全部'}</button></header><div className="quiz-taking-title"><h1>{attempt.title}</h1><p>{attempt.mode === 'exam' ? '提交整份试卷后显示答案和成绩。' : '选择答案后显示解析，修改记录也会保留。'}<span><CheckCheck size={13}/>答案自动保存</span></p></div><nav className="quiz-question-nav" aria-label="选择题目">{attempt.questions.map(value => <button key={value.index} disabled={busy} aria-current={index === value.index ? 'step' : undefined} aria-label={`第 ${value.index + 1} 题${value.selectedAnswerIndex !== null ? '，已作答' : '，未作答'}`} onClick={() => {setIndex(value.index);setAllQuestions(false);}}>{value.index + 1}{value.selectedAnswerIndex !== null ? <Check size={11}/> : null}</button>)}</nav><div className="quiz-taking-questions">{allQuestions ? attempt.questions.map(value => renderQuestion(value)) : renderQuestion(question)}</div><footer className="quiz-attempt-footer"><span>{answered === attempt.questions.length ? '全部题目已作答，可以提交。' : `还有 ${attempt.questions.length - answered} 题未作答`}</span><div>{!allQuestions ? <><button className="btn" disabled={busy || index === 0} onClick={() => setIndex(value => value - 1)}><ArrowLeft size={16}/>上一题</button><button className="btn" disabled={busy || index === attempt.questions.length - 1} onClick={() => setIndex(value => value + 1)}>下一题<ArrowRight size={16}/></button></> : null}<button className="btn btn-black" disabled={busy || !allowed || answered !== attempt.questions.length} onClick={()=>setConfirmSubmit(true)}>提交全部 {attempt.questions.length} 题<Check size={16}/></button></div></footer></> : null}
    {page === 'results' && attempt?.score ? <><header className="quiz-results-heading"><button className="quiz-text-button" disabled={busy} onClick={() => {if(quiz)reflectSelection(quiz.id);setPage('detail');}}><ArrowLeft size={16}/>返回测验</button><h1>{attempt.title}</h1><p>{attempt.mode === 'exam' ? '模拟考试' : '日常练习'} · {attempt.score.total} 道题 · 成绩已保存</p><button className="btn btn-black" disabled={busy} onClick={() => start(attempt.mode)}><RotateCcw size={16}/>{attempt.mode === 'exam' ? '再考一次' : '继续练习'}</button></header><div className="quiz-results-layout"><aside className="quiz-results-summary"><div className="quiz-score-ring" style={{background:`conic-gradient(#8fb640 ${attempt.score.finalScore * 3.6}deg,#eeece3 0deg)`}}><span><strong>{attempt.score.finalScore}%</strong><small>最终得分</small></span></div><h2>本次测验</h2><dl><div><dt><i className="correct"/>最终答对</dt><dd>{attempt.score.finalCorrect}</dd></div><div><dt><i className="wrong"/>仍需练习</dt><dd>{attempt.score.total - attempt.score.finalCorrect}</dd></div><div><dt>总题数</dt><dd>{attempt.score.total}</dd></div></dl><div className="quiz-first-score"><span>首次作答正确率</span><strong>{attempt.score.firstCorrectRate}%</strong><small>{attempt.score.firstCorrect}/{attempt.score.total} 题</small></div><a className="btn" href={`/platform/studyset/${studySetId}/mistakes?quizId=${attempt.quizId}&fromAttempt=${attempt.id}`}>查看本次错题<ArrowRight size={15}/></a></aside><div className="quiz-results-questions"><h2>答案与解析</h2>{attempt.questions.map(value => renderQuestion(value,true))}</div></div></> : null}
    {confirmSubmit && page==='attempt' && attempt && <SubmitDialog total={attempt.questions.length} exam={attempt.mode==='exam'} onClose={()=>setConfirmSubmit(false)} onConfirm={()=>{setConfirmSubmit(false);submit();}}/>}
  </section>;
}
