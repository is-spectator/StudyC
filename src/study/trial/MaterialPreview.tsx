import { useEffect, useRef, useState } from 'react';
import { FileText } from 'lucide-react';
import type { MaterialSummary, StudyApi } from '../api';

export default function MaterialPreview({ material, api }: { material: MaterialSummary; api: StudyApi }) {
  const ref = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  const scope = `${material.studySetId}:${material.id}:${material.version}`;
  const [preview, setPreview] = useState<{ scope: string; body: string } | null>(null);
  const body = preview?.scope === scope ? preview.body : '';
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) { setVisible(true); observer.disconnect(); }
    }, { rootMargin: '80px' });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    setPreview(null);
    if (!visible) return;
    const controller = new AbortController();
    void api.getMaterial(material.studySetId, material.id, controller.signal).then(item => {
      if (!controller.signal.aborted) setPreview({ scope, body: item.body.slice(0, 1800) });
    }).catch(() => { /* The card remains a navigable document when its preview is unavailable. */ });
    return () => controller.abort();
  }, [api, visible, material.studySetId, material.id, material.version, scope]);
  return <div ref={ref} className="trial-document-preview" aria-hidden="true">
    <div className="trial-paper"><strong>{material.title}</strong>{body ? <p>{body}</p> : <FileText size={40}/>}</div>
  </div>;
}
