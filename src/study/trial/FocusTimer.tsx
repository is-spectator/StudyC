import { useEffect, useRef, useState } from 'react';
import { Pause, Play, RotateCcw, Timer } from 'lucide-react';

export default function FocusTimer() {
  const [open, setOpen] = useState(false), [remaining, setRemaining] = useState(1500), [running, setRunning] = useState(false);
  const target = useRef(0), box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (event: MouseEvent) => { if (!box.current?.contains(event.target as Node)) setOpen(false); };
    const key = (event: KeyboardEvent) => { if (event.key === 'Escape') setOpen(false); };
    document.addEventListener('click', close); document.addEventListener('keydown', key);
    return () => { document.removeEventListener('click', close); document.removeEventListener('keydown', key); };
  }, [open]);
  useEffect(() => {
    if (!running) return;
    const tick = () => { const value = Math.max(0, Math.ceil((target.current - Date.now()) / 1000)); setRemaining(value); if (!value) setRunning(false); };
    const timer = setInterval(tick, 250); tick();
    return () => clearInterval(timer);
  }, [running]);
  const time = `${Math.floor(remaining / 60).toString().padStart(2, '0')}:${(remaining % 60).toString().padStart(2, '0')}`;
  return <div className="trial-timer" ref={box}><button className="btn btn-soft" onClick={() => setOpen(value => !value)} aria-expanded={open} aria-label="专注计时器"><Timer size={16}/>{running ? time : `${Math.ceil(remaining / 60)}m`}</button>{open ? <section className="trial-timer-pop" aria-label="专注计时"><h3>专注一会儿</h3><strong role="timer">{time}</strong><div className="trial-timer-presets">{[10,25,50].map(minutes => <button key={minutes} onClick={() => { setRemaining(minutes * 60); setRunning(false); }} className={!running && remaining === minutes * 60 ? 'selected' : ''}>{minutes} 分钟</button>)}</div><div className="flex"><button className="btn btn-black" onClick={() => { if (!running) target.current = Date.now() + remaining * 1000; setRunning(value => !value); }} disabled={!remaining}>{running ? <Pause size={15}/> : <Play size={15}/>}{running ? '暂停' : '开始'}</button><button className="icon-button" aria-label="重置计时器" onClick={() => { setRemaining(1500); setRunning(false); }}><RotateCcw size={16}/></button></div><p>计时仅在当前页面运行。</p></section> : null}</div>;
}
