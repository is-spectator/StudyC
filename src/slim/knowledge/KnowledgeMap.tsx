import {Fragment, useCallback, useId, useLayoutEffect, useRef, useState, type CSSProperties} from 'react';
import {Binary, Calculator, ChartNoAxesCombined, CircleCheck, CircleHelp, Equal, MousePointer2, Puzzle, RotateCcw, Ruler, Shapes, Waypoints, X, type LucideIcon} from 'lucide-react';
import {knowledgeRoot, nodeById, parentById, type KnowledgeBranch, type KnowledgeLeaf, type KnowledgeNode} from './primary-math';
import {knowledgeStatuses, knowledgeStatusLabels, type KnowledgeStatus, type KnowledgeStatusEntry} from '../knowledge-status-api';
import './knowledge-map.css';

type Point = {x:number; y:number};
export interface KnowledgeMapProps {
  statuses: Record<string, KnowledgeStatusEntry>;
  statusLoading: boolean;
  statusError: string;
  onReloadStatuses: () => void;
}
const statusIcons: Record<KnowledgeStatus, LucideIcon> = {
  needs_practice: RotateCcw, unknown: CircleHelp, mastered: CircleCheck,
};
const statusColors: Record<KnowledgeStatus, string> = {
  needs_practice: 'light-dark(#a57631,#d6b273)',
  unknown: 'light-dark(#8a8c99,#a0a7b6)',
  mastered: 'light-dark(#4e866c,#8dc8ab)',
};

const looks:Record<string,{color:string; Icon:LucideIcon}> = {
  'topic-numbers':{color:'light-dark(#6486a0,#91b1cc)',Icon:Binary},
  'topic-operations':{color:'light-dark(#9c7c63,#cda98c)',Icon:Calculator},
  'topic-quantities':{color:'light-dark(#808b64,#b0bd8d)',Icon:Equal},
  'topic-geometry':{color:'light-dark(#8e79ac,#b9a7da)',Icon:Shapes},
  'topic-measurement':{color:'light-dark(#ae817c,#d7a39d)',Icon:Ruler},
  'topic-data':{color:'light-dark(#61978e,#8ac1b7)',Icon:ChartNoAxesCombined},
  'topic-reasoning':{color:'light-dark(#a08d56,#d0bd7e)',Icon:Puzzle},
};
const compact:Record<number,number[][]> = {
  2:[[0,-1],[0,1]],3:[[0,-1],[1,.7],[-1,.7]],
  4:[[-1,-.62],[1,-.62],[1,.62],[-1,.62]],
  5:[[0,-1],[1,-.5],[.65,.8],[-.65,.8],[-1,-.5]],
  6:[[0,-1],[1,-.5],[1,.5],[0,1],[-1,.5],[-1,-.5]],
  7:[[0,-1],[1,-.5],[1,.5],[.6,1],[-.6,1],[-1,.5],[-1,-.5]],
  8:[[-.6,-1],[.6,-1],[1,-.5],[1,.5],[.6,1],[-.6,1],[-1,.5],[-1,-.5]],
};
const isBranch = (node:KnowledgeNode):node is KnowledgeBranch => 'children' in node;
function pathTo(id:string):KnowledgeNode[] {
  const path:KnowledgeNode[] = [];
  let next:string|undefined = id;
  while (next) {
    const node = nodeById.get(next);
    if (!node) break;
    path.unshift(node);
    next = parentById.get(next);
  }
  return path;
}
function balancedLabel(node:KnowledgeNode) {
  const chars = Array.from(node.label);
  if (!isBranch(node) || chars.length <= 4) return node.label;
  const mid = Math.ceil(chars.length/2);
  return <>{chars.slice(0,mid).join('')}<br/>{chars.slice(mid).join('')}</>;
}

/** A browsable shared curriculum. Browsing never changes a child's learning evidence. */
export default function KnowledgeMap({statuses, statusLoading, statusError, onReloadStatuses}: KnowledgeMapProps) {
  const [currentId,setCurrentId] = useState(knowledgeRoot.id);
  const [selectedId,setSelectedId] = useState<string|null>(null);
  const [visited,setVisited] = useState<Record<string,string>>({});
  const detailId = useId();
  const titleId = useId();
  const canvasRef = useRef<HTMLDivElement>(null);
  const linksRef = useRef<SVGSVGElement>(null);
  const currentCrumbRef = useRef<HTMLButtonElement>(null);
  const orbRefs = useRef(new Map<string,HTMLDivElement>());
  const buttonRefs = useRef(new Map<string,HTMLButtonElement>());
  const lineRefs = useRef(new Map<string,SVGPathElement>());
  const animationRef = useRef(0);
  const beforeRef = useRef<Map<string,Point>|null>(null);
  const focusRef = useRef<string|null>(null);
  const lastWidthRef = useRef(0);
  const current = nodeById.get(currentId) as KnowledgeBranch;
  const selected = selectedId ? nodeById.get(selectedId) as KnowledgeLeaf : null;
  const path = pathTo(currentId);
  const leafView = current.children.some(node => !isBranch(node));
  const statusAvailable = !statusLoading && !statusError;
  const counts: Record<KnowledgeStatus, number> = {needs_practice: 0, unknown: 0, mastered: 0};
  const countLeaves = (node: KnowledgeNode) => {
    if (isBranch(node)) node.children.forEach(countLeaves);
    else counts[statuses[node.id]?.status ?? 'unknown'] += 1;
  };
  if (statusAvailable) countLeaves(current);
  const selectedEvidence = selected && statusAvailable ? statuses[selected.id] : undefined;
  const selectedStatus = selectedEvidence?.status ?? 'unknown';
  const requiredCriteria = selectedEvidence?.criteria.filter(criterion => criterion.required) ?? [];
  const demonstratedCriteria = requiredCriteria.filter(criterion => criterion.status === 'demonstrated').length;
  const renderStatus = (status: KnowledgeStatus, id?: string) => {
    const Icon = statusIcons[status];
    return <span id={id} className={`sc-knowledge-status sc-status-${statusAvailable ? status : 'unavailable'}`}>
      {statusAvailable ? <Icon aria-hidden="true"/> : <CircleHelp aria-hidden="true"/>}
      <span>{statusAvailable ? knowledgeStatusLabels[status] : statusLoading ? '读取中' : '未读取'}</span>
    </span>;
  };

  const capture = () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const box = canvas.getBoundingClientRect();
    beforeRef.current = new Map([...orbRefs.current].map(([id,element]) => {
      const bounds = element.getBoundingClientRect();
      return [id,{x:bounds.left+bounds.width/2-box.left,y:bounds.top+bounds.height/2-box.top}];
    }));
  };
  const navigate = (id:string) => {
    const next = nodeById.get(id);
    if (id === currentId || !next || !isBranch(next)) return;
    capture();
    const parent = parentById.get(id);
    if (parent) setVisited(previous => ({...previous,[parent]:id}));
    focusRef.current = id;
    setSelectedId(null);
    setCurrentId(id);
  };
  const selectLeaf = (id:string) => {
    setSelectedId(id);
    setVisited(previous => ({...previous,[currentId]:id}));
  };
  const closeDetails = () => {
    if (!selectedId) return;
    buttonRefs.current.get(selectedId)?.focus({preventScroll:true});
    setSelectedId(null);
  };

  const place = useCallback((animate:boolean) => {
    const canvas = canvasRef.current;
    const centerButton = buttonRefs.current.get(currentId);
    if (!canvas || !centerButton) return;
    cancelAnimationFrame(animationRef.current);
    const w = canvas.clientWidth;
    if (!w) return;
    lastWidthRef.current = w;
    const count = current.children.length;
    const childElements = current.children.map(node => buttonRefs.current.get(node.id)).filter((element):element is HTMLButtonElement => !!element);
    const maxH = Math.max(...childElements.map(element => element.offsetHeight),86);
    const maxW = Math.max(...childElements.map(element => element.offsetWidth),86);
    let h = w < 480 ? count >= 7 ? 610 : count >= 5 ? 540 : count >= 3 ? 460 : 390 : 530;
    h = Math.max(h,maxH*(count >= 7 ? 5.2 : count >= 5 ? 4.4 : 3.7)+30);
    if (w < 400 && count >= 4) h = Math.max(h,3*maxH+316);
    // In a narrow three-node fan, lower leaves need room for their status row.
    if (w < 400 && count === 3) h = Math.max(h,maxH+(centerButton.offsetHeight+maxH+32)/.7+64);
    if (w < 400 && count === 2) h = Math.max(h,centerButton.offsetHeight+2*maxH+96);
    h = Math.round(h);
    canvas.style.height = h+'px';
    linksRef.current?.setAttribute('viewBox',`0 0 ${w} ${h}`);
    const center = {x:w/2,y:h/2};
    const rx = Math.min(248,(w-maxW)/2-(w < 400 ? 8 : 17));
    const ry = (h-maxH)/2-32;
    const positions = new Map<string,Point>([[currentId,center]]);
    const angles = count === 1 ? [-Math.PI/2] : count === 2 ? [0,Math.PI] : count === 3 ? [-Math.PI/2,Math.PI/6,Math.PI*5/6] : Array.from({length:count},(_,i) => -Math.PI/2+i*Math.PI*2/count);
    current.children.forEach((node,i) => {
      const xy = w < 400 ? compact[count]?.[i] : null;
      // Keep the two lower (or upper) nodes apart even inside a narrow app shell.
      const horizontal = xy && xy[0] && Math.abs(xy[0]) < 1
        ? Math.sign(xy[0])*Math.max(Math.abs(xy[0]),Math.min(1,(maxW+12)/(2*rx)))
        : xy ? xy[0] : Math.cos(angles[i]);
      positions.set(node.id,{x:center.x+horizontal*rx,y:center.y+(xy ? xy[1] : Math.sin(angles[i]))*ry});
    });
    const draw = (points:Map<string,Point>) => {
      const origin = points.get(currentId)!;
      for (const [id,point] of points) {
        const orb = orbRefs.current.get(id);
        if (orb) {
          orb.style.left = point.x+'px';
          orb.style.top = point.y+'px';
        }
        if (id === currentId) continue;
        const button = buttonRefs.current.get(id);
        const line = lineRefs.current.get(id);
        if (!button || !line) continue;
        const dx = point.x-origin.x, dy = point.y-origin.y, distance = Math.hypot(dx,dy) || 1;
        const startRadius = centerButton.offsetWidth/2+7;
        const halfW = button.offsetWidth/2+6, halfH = button.offsetHeight/2+6;
        const endRadius = 1/Math.sqrt((dx/distance)**2/halfW**2+(dy/distance)**2/halfH**2);
        if (distance < startRadius+endRadius) { line.setAttribute('d',''); continue; }
        const start = {x:origin.x+dx/distance*startRadius,y:origin.y+dy/distance*startRadius};
        const end = {x:point.x-dx/distance*endRadius,y:point.y-dy/distance*endRadius};
        line.setAttribute('d',`M${start.x},${start.y} Q${(start.x+end.x)/2-dy*.035},${(start.y+end.y)/2+dx*.035} ${end.x},${end.y}`);
      }
    };
    const before = beforeRef.current;
    beforeRef.current = null;
    const from = new Map([...positions].map(([id]) => [id,before?.get(id) || before?.get(currentId) || center]));
    const duration = animate && !window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 300 : 0;
    const started = performance.now();
    const tick = (now:number) => {
      const t = duration ? Math.min(1,(now-started)/duration) : 1;
      const eased = 1-(1-t)**3;
      const interpolated = new Map([...positions].map(([id,point]) => {
        const start = from.get(id)!;
        return [id,{x:start.x+(point.x-start.x)*eased,y:start.y+(point.y-start.y)*eased}];
      }));
      draw(interpolated);
      for (const [id,orb] of orbRefs.current) orb.style.opacity = !before?.has(id) ? String(.25+.75*eased) : '1';
      if (t < 1) animationRef.current = requestAnimationFrame(tick);
      else if (focusRef.current) {
        const target = buttonRefs.current.get(focusRef.current);
        (target?.disabled ? currentCrumbRef.current : target)?.focus({preventScroll:true});
        focusRef.current = null;
      }
    };
    tick(started);
  },[current,currentId]);

  useLayoutEffect(() => {
    place(!!beforeRef.current);
    const canvas = canvasRef.current;
    if (!canvas) return;
    const observer = new ResizeObserver(() => {
      if (canvas.clientWidth !== lastWidthRef.current) place(false);
    });
    observer.observe(canvas);
    return () => {observer.disconnect();cancelAnimationFrame(animationRef.current);};
  },[place]);

  const renderNode = (node:KnowledgeNode,center=false) => {
    const topic = pathTo(node.id)[1];
    const look = topic ? looks[topic.id] : undefined;
    const Icon = look?.Icon ?? Waypoints;
    const branch = isBranch(node);
    const parent = parentById.get(currentId);
    const lastVisited = !center && branch && visited[currentId] === node.id;
    const status = statuses[node.id]?.status ?? 'unknown';
    const statusId = `${detailId}-${node.id}-status`;
    return <div key={node.id} className="sc-orb" data-map-node={node.id} ref={element => {if(element) orbRefs.current.set(node.id,element); else orbRefs.current.delete(node.id);}}>
      <button type="button" ref={element => {if(element) buttonRefs.current.set(node.id,element); else buttonRefs.current.delete(node.id);}}
        className={`sc-node ${center ? 'sc-center-node' : branch ? 'sc-branch-node' : 'sc-leaf-node'}${!branch ? ` sc-state-${statusAvailable ? status : 'unavailable'}` : ''}`}
        data-knowledge-status={!branch ? statusAvailable ? status : 'unavailable' : undefined}
        style={{'--node-color': !branch ? statusColors[statusAvailable ? status : 'unknown'] : look?.color ?? 'var(--sc-active)'} as CSSProperties}
        disabled={center && !parent}
        aria-label={center ? parent ? '返回'+nodeById.get(parent)?.label : node.label : (branch ? '展开' : '查看')+node.label}
        aria-expanded={!center && branch ? false : undefined}
        aria-pressed={!center && !branch ? selectedId === node.id : undefined}
        aria-controls={!center && !branch ? detailId : undefined}
        aria-describedby={!branch ? statusId : undefined}
        title={lastVisited ? '上次查看：'+node.label : undefined}
        onClick={() => center ? parent && navigate(parent) : branch ? navigate(node.id) : selectLeaf(node.id)}>
        {center || branch ? <Icon className="sc-node-icon" aria-hidden="true"/> : null}
        <span className="sc-node-label">{balancedLabel(node)}</span>
        {!branch ? renderStatus(status,statusId) : null}
        {center ? <span className="sc-center-hint">{parent ? '返回上一层' : '探索知识'}</span> : branch ? <span className="sc-branch-mark" aria-hidden="true">+</span> : null}
        {lastVisited ? <span className="sc-visited" aria-hidden="true"/> : null}
      </button>
    </div>;
  };

  return <section className="knowledge-map" aria-labelledby={titleId} onKeyDown={event => {if(event.key === 'Escape' && selectedId) {event.preventDefault();closeDetails();}}}>
    <div className="sc-top"><span className="sc-caption">小学数学 · 知识地图</span></div>
    <header className="sc-heading"><h2 id={titleId}>知识，一层层发现</h2></header>
    <nav className="sc-path" aria-label="知识地图当前位置">
      {path.map((node,index) => <Fragment key={node.id}>
        {index ? <span className="sc-chevron" aria-hidden="true">›</span> : null}
        <button type="button" className="sc-crumb" ref={index === path.length-1 ? currentCrumbRef : undefined} aria-current={index === path.length-1 ? 'page' : undefined} onClick={() => navigate(node.id)}>{node.label}</button>
      </Fragment>)}
    </nav>
    <div className="sc-status-summary" aria-label="当前分支的知识点状态">
      <span className="sc-status-summary-label">{currentId === knowledgeRoot.id ? '全部知识点' : '当前分支'}</span>
      {knowledgeStatuses.map(status => {
        const Icon = statusIcons[status];
        return <span className={`sc-status-legend sc-status-${status}`} key={status}><Icon aria-hidden="true"/>{knowledgeStatusLabels[status]}<span className="sc-status-count">{statusAvailable ? counts[status] : '—'}</span></span>;
      })}
    </div>
    {statusLoading ? <p className="sc-state-feedback" role="status">正在读取知识点状态…</p> : null}
    {statusError ? <div className="sc-state-feedback sc-state-error" role="alert"><span>{statusError}</span><button type="button" onClick={onReloadStatuses}>重新读取状态</button></div> : null}
    <div className={`sc-workspace${leafView ? ' leaf-view' : ''}${selected ? ' has-detail' : ''}`}>
      <div className="sc-canvas" ref={canvasRef} role="group" aria-label={current.label+'的知识分支'}>
        <svg className="sc-links" ref={linksRef} aria-hidden="true">{current.children.map(node => <path key={node.id} ref={element => {if(element) lineRefs.current.set(node.id,element); else lineRefs.current.delete(node.id);}} className={`sc-link${selectedId === node.id || visited[currentId] === node.id ? ' sc-link-active' : ''}`}/>)}</svg>
        {renderNode(current,true)}
        {current.children.map(node => renderNode(node))}
      </div>
      {!selected ? <div className="sc-detail-empty" aria-hidden="true"><MousePointer2/><span>点选一个知识点</span><span>了解学什么、能做什么</span></div> : null}
      <aside className="sc-detail" id={detailId} aria-label="知识点详情" hidden={!selected}>
        {selected ? <>
          <div className="sc-detail-top"><div><div className="sc-detail-eyebrow">知识点</div><h3>{selected.label}</h3></div><button type="button" className="sc-close" aria-label="关闭知识点详情" onClick={closeDetails}><X aria-hidden="true"/></button></div>
          <div className="sc-detail-status">
            <div className="sc-detail-status-current">{renderStatus(selectedStatus)}<span className="sc-status-source">{statusAvailable ? selectedEvidence?.observedAttempts ? '根据课堂作答更新' : '等待可判断的作答' : '状态尚未读到'}</span></div>
            <p className="sc-status-reason">{statusAvailable ? selectedEvidence?.summary ?? '这个知识点还没有可判断的答题记录。未知不代表不会，浏览或完成课程也不等于掌握。' : statusLoading ? '正在核对最新的学习状态…' : '学习状态暂未读取，请重新读取后查看。'}</p>
            {selectedEvidence ? <>
              {selectedEvidence.observedAttempts > 0 ? <div className="sc-evidence-counts" aria-label="答题记录">
                <span>有效作答 <strong>{selectedEvidence.observedAttempts}</strong> 次</span>
                <span>独立作答 <strong>{selectedEvidence.independentAttempts}</strong> 次</span>
              </div> : null}
              {selectedEvidence.reviewNeeded ? <p className="sc-evidence-review"><RotateCcw aria-hidden="true"/>需要一次新的独立作答来复查。</p> : null}
              {selectedEvidence.latestEvidenceAt ? <p className="sc-evidence-date">最近作答 <time dateTime={selectedEvidence.latestEvidenceAt}>{new Intl.DateTimeFormat('zh-CN', {month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'}).format(new Date(selectedEvidence.latestEvidenceAt))}</time></p> : null}
              <details className="sc-evidence-targets" key={selected.id}>
                <summary><span>查看学习目标</span><span>{demonstratedCriteria}/{requiredCriteria.length} 项有独立表现</span></summary>
                <ul aria-label="需要验证的学习目标">
                  {requiredCriteria.map(criterion => <li key={criterion.id} data-criterion-status={criterion.status}>
                    {criterion.status === 'demonstrated' ? <CircleCheck aria-hidden="true"/> : criterion.status === 'needs_practice' ? <RotateCcw aria-hidden="true"/> : <CircleHelp aria-hidden="true"/>}
                    <div><span>{criterion.label}</span><small>{criterion.status === 'demonstrated' ? '已有独立答对的表现' : criterion.status === 'needs_practice' ? '还需要独立练习' : criterion.assessmentCoverage === 'not_assessed' ? '还需专项验证' : '尚未观察到有效作答'}</small></div>
                  </li>)}
                </ul>
                <p>单项目标有表现，不等于整个知识点已经完全掌握。</p>
              </details>
            </> : null}
          </div>
          <div className="sc-detail-block"><p className="sc-detail-label">学什么</p><p className="sc-detail-copy">{selected.learn}</p></div>
          <div className="sc-detail-block"><p className="sc-detail-label">能够做什么</p><p className="sc-detail-copy">{selected.canDo}</p></div>
          <div className="sc-detail-block"><p className="sc-detail-label">属于哪里</p><p className="sc-detail-path">{path.map((node,index) => <span key={node.id}>{node.label}{index === path.length-1 ? '' : ' ›'}</span>)}</p></div>
          {selected.flag && selected.flag !== '参考节点' ? <span className="sc-meta-label">{selected.flag}</span> : null}
        </> : null}
      </aside>
    </div>
    <footer className="sc-footer"><span>{currentId === knowledgeRoot.id ? '从一个熟悉的主题开始' : '点击中心返回上一层'}</span><span>圆形展开主题 · 方形查看知识点</span></footer>
    <div className="sc-live" role="status" aria-live="polite">{current.label}，包含 {current.children.length} 个{leafView ? '分支或知识点' : '知识分支'}{selected ? '，已打开'+selected.label+'详情' : ''}</div>
  </section>;
}
