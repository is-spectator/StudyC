import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, Check, ChevronDown, Download, FileText, Grid2X2, List, MoreHorizontal, Plus, Search, Upload, X } from 'lucide-react';
import type { MaterialSummary, SourceFile, StudyApi, StudySet } from '../api';
import { materialPath } from '../routes';
import PdfUpload from '../PdfUpload';
import MaterialPreview from './MaterialPreview';

type Materials = { items: MaterialSummary[]; loading: boolean; loadingMore: boolean; error: string; nextCursor: string | null; reload: () => void; loadMore: () => Promise<void> };
export default function MaterialsPage({ studySet, api, materials, path, onNavigate, slim = false, onUpload, reloadKey = 0 }: { studySet: StudySet; api: StudyApi; materials: Materials; path: string; onNavigate: (path: string) => boolean; slim?: boolean; onUpload?:()=>void; reloadKey?:number }) {
  const [files, setFiles] = useState<SourceFile[]>([]), [query, setQuery] = useState(''), [view, setView] = useState<'grid'|'list'>('grid');
  const [kind, setKind] = useState('all'), [sort, setSort] = useState('recent'), [upload, setUpload] = useState(false), [error, setError] = useState('');
  const [filesState, setFilesState] = useState({loading:true,error:''}), [filesRevision, setFilesRevision] = useState(0);
  const [openMenu, setOpenMenu] = useState<string | null>(null);
  const closeRef = useRef<HTMLButtonElement>(null), focusBefore = useRef<HTMLElement | null>(null);
  const dialogRef = useRef<HTMLElement>(null), pageRef = useRef<HTMLDivElement>(null);
  const filesReady = !filesState.loading && !filesState.error;
  function closeUpload() {
    setUpload(false);
    const params = new URLSearchParams(path.split('?')[1]);
    if (params.has('upload')) { params.delete('upload'); onNavigate(path.split('?')[0] + (params.size ? '?' + params : '')); }
  }
  useEffect(() => { const requested=new URLSearchParams(path.split('?')[1]).get('upload') === '1'; if(!slim)setUpload(requested); }, [path,slim]);
  useEffect(() => {
    if (!upload) return;
    focusBefore.current = document.activeElement as HTMLElement | null;
    closeRef.current?.focus();
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.preventDefault(); closeUpload(); }
      if (event.key === 'Tab' && dialogRef.current) {
        const controls = [...dialogRef.current.querySelectorAll<HTMLElement>('button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex="0"]')].filter(element => element.offsetParent !== null);
        const first = controls[0], last = controls.at(-1);
        if (!first || !last) return;
        if (!dialogRef.current.contains(document.activeElement) || event.shiftKey && document.activeElement === first) { event.preventDefault(); (event.shiftKey ? last : first).focus(); }
        else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
      }
    };
    document.addEventListener('keydown', key);
    return () => { document.removeEventListener('keydown', key); focusBefore.current?.isConnected && focusBefore.current.focus(); };
  }, [upload, path, onNavigate]);
  useEffect(() => {
    if (!openMenu) return;
    const close = (event: MouseEvent | KeyboardEvent) => {
      if (event instanceof KeyboardEvent ? event.key !== 'Escape' : (event.target as Element | null)?.closest('.trial-material-menu')) return;
      pageRef.current?.querySelectorAll<HTMLDetailsElement>('.trial-material-menu[open]').forEach(element => element.open = false);
      setOpenMenu(null);
    };
    document.addEventListener('click',close); document.addEventListener('keydown',close);
    return () => { document.removeEventListener('click',close); document.removeEventListener('keydown',close); };
  }, [openMenu]);
  const fileByMaterial = useMemo(() => new Map(files.filter(file => file.materialId).map(file => [file.materialId, file])), [files]);
  const rows = useMemo(() => materials.items.filter(item => item.title.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()) && (kind === 'all' || filesReady && (kind === 'pdf') === fileByMaterial.has(item.id))).sort((a,b) => sort === 'title' ? a.title.localeCompare(b.title, 'zh-CN') : b.updatedAt.localeCompare(a.updatedAt)), [materials.items, query, kind, sort, fileByMaterial, filesReady]);
  async function download(file: SourceFile) { setError(''); try { const blob = await api.downloadPdf(studySet.id, file.id); const url = URL.createObjectURL(blob); const link = document.createElement('a'); link.href = url; link.download = file.displayName; link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000); } catch(reason) { setError(reason instanceof Error ? reason.message : '下载暂时没有完成。'); } }
  return <div className="trial-materials-page" ref={pageRef}>
    <div inert={upload}>
    <header className="trial-materials-heading"><span><FileText size={29}/></span><h1>资料</h1><div><button className="btn btn-soft" onClick={() => onNavigate(materialPath(studySet.id))}><Plus size={17}/>新建笔记</button><button className="btn btn-black" onClick={() => onUpload ? onUpload() : setUpload(true)}><Upload size={17}/>上传资料</button></div></header>
    <div className="trial-materials-toolbar"><span className="trial-material-scope"><BookLabel/>{studySet.title}</span><label className="trial-material-filter"><select aria-label="资料类型" disabled={!filesReady} value={kind} onChange={event => setKind(event.target.value)}><option value="all">所有类型</option><option value="text">文本笔记</option><option value="pdf">PDF</option></select><ChevronDown size={13}/></label><label className="trial-material-filter"><select aria-label="资料排序" value={sort} onChange={event => setSort(event.target.value)}><option value="recent">最近更新</option><option value="title">名称排序</option></select><ChevronDown size={13}/></label><div className="trial-view-switch"><button aria-label="网格视图" aria-pressed={view === 'grid'} onClick={() => setView('grid')}><Grid2X2 size={19}/></button><button aria-label="列表视图" aria-pressed={view === 'list'} onClick={() => setView('list')}><List size={19}/></button></div><label className="trial-material-search"><Search size={17}/><input aria-label="搜索资料" placeholder="搜索资料…" value={query} onChange={event => setQuery(event.target.value)}/></label></div>
    {materials.error || error ? <div className="cloud-error" role="alert"><p>{materials.error || error}</p><button className="btn" onClick={() => { materials.reload(); setError(''); }}>重试</button></div> : null}
    {filesState.loading ? <p className="trial-material-status" role="status">正在读取文件类型与原文件…</p> : filesState.error ? <div className="cloud-error" role="alert"><p>原文件信息暂时无法读取，文件类型与下载入口尚未就绪。</p><button className="btn" onClick={() => setFilesRevision(value => value + 1)}>重新读取原文件</button></div> : null}
    {query && materials.nextCursor ? <p className="trial-material-status">正在已加载的 {materials.items.length} 份资料中查找；可继续加载更多资料。</p> : null}
    {materials.loading ? <div className="cloud-loading" role="status">正在读取资料…</div> : <div className={`trial-material-grid is-${view}`}>
      {!query && kind === 'all' ? <button className="trial-material-add" onClick={() => onUpload ? onUpload() : setUpload(true)}><span><Upload size={46}/></span><footer><Upload size={18}/><strong>添加资料</strong></footer></button> : null}
      {rows.map(item => { const file = fileByMaterial.get(item.id); return <article className="trial-material-card" key={item.id}><a href={materialPath(studySet.id, item.id)} onClick={event => { if (!event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey && event.button === 0) { event.preventDefault(); onNavigate(materialPath(studySet.id, item.id)); } }}><MaterialPreview material={item} api={api}/><footer><FileText size={17}/><strong>{item.title}</strong></footer></a><small className="trial-material-meta">{filesReady ? file ? `PDF · ${file.pageCount ?? 0} 页` : '文本笔记' : '学习资料'} · {new Date(item.updatedAt).toLocaleDateString('zh-CN')}</small><details className="trial-material-menu" onToggle={event => { if (event.currentTarget.open) { pageRef.current?.querySelectorAll<HTMLDetailsElement>('.trial-material-menu[open]').forEach(element => { if (element !== event.currentTarget) element.open = false; }); setOpenMenu(item.id); } }}><summary aria-label={`更多操作：${item.title}`}><MoreHorizontal size={17}/></summary><div><button onClick={() => onNavigate(materialPath(studySet.id, item.id))}><FileText size={14}/>打开笔记</button>{!slim ? <button onClick={() => onNavigate(`/platform/copy?setId=${studySet.id}&materialId=${item.id}`)}><Plus size={14}/>复制这份资料</button> : null}{file ? <button onClick={() => void download(file)}><Download size={14}/>下载原文件</button> : null}</div></details></article>; })}
    </div>}
    {!materials.loading && !materials.error && !rows.length && (kind === 'all' || filesReady) && (query || kind !== 'all') ? <div className="trial-material-no-results"><Search size={27}/><h2>{materials.nextCursor ? '已加载资料中暂无匹配' : '没有找到匹配的资料'}</h2><p>换个关键词，或查看其他类型。</p><button className="btn" onClick={() => { setQuery(''); setKind('all'); }}>清除筛选</button></div> : null}
    {materials.nextCursor ? <div className="cloud-load-more"><button className="btn" disabled={materials.loadingMore} onClick={() => void materials.loadMore()}>{materials.loadingMore ? '正在加载…' : query ? '加载更多资料继续查找' : '加载更多资料'}</button></div> : null}
    {files.some(file => !file.materialId) ? <section className="trial-file-issues"><h2>上传记录</h2>{files.filter(file => !file.materialId).map(file => <p key={file.id}><FileText size={16}/><strong>{file.displayName}</strong><span>{file.status === 'no_extractable_text' ? '未能提取文字，扫描件暂不支持' : file.status === 'ready' ? '已上传' : '文字提取未完成，请重新选择文件'}</span></p>)}</section> : null}
    </div>
    <div hidden={!upload}><div className="modal-backdrop trial-upload-backdrop" onClick={closeUpload}><section ref={dialogRef} className="modal trial-upload-modal" role="dialog" aria-modal="true" aria-labelledby="trial-upload-title" onClick={event => event.stopPropagation()}><header className="modal-head"><h2 id="trial-upload-title">添加学习资料</h2><button ref={closeRef} className="icon-button" aria-label="关闭上传" onClick={closeUpload}><X size={20}/></button></header><button className="trial-new-note-choice" onClick={() => { if (onNavigate(materialPath(studySet.id))) setUpload(false); }}><span><FileText size={23}/></span><div><strong>从一份笔记开始</strong><p>粘贴文本，或写下自己的理解。</p></div><ArrowLeft size={17} style={{transform:'rotate(180deg)'}}/></button><PdfUpload api={api} studySetId={studySet.id} onFilesChange={setFiles} onFilesStateChange={setFilesState} reloadKey={filesRevision+reloadKey} onExtracted={materials.reload}/><p className="trial-upload-private"><Check size={14}/>资料保存在「{studySet.title}」，仅你可见。</p></section></div></div>
  </div>;
}
function BookLabel() { return <span className="trial-scope-icon"><FileText size={16}/></span>; }
