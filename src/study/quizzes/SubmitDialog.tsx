import { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { Check, X } from 'lucide-react';
import { useAuth } from '../../auth/AuthProvider';

export default function SubmitDialog({total,exam,onClose,onConfirm}:{total:number;exam:boolean;onClose:()=>void;onConfirm:()=>void}) {
  const auth=useAuth(),panel=useRef<HTMLElement>(null),close=useRef(onClose);close.current=onClose;
  useEffect(()=>{
    const previous=document.activeElement as HTMLElement|null,workspace=document.querySelector<HTMLElement>('.cloud-app'),wasInert=workspace?.inert??false;
    if(workspace)workspace.inert=true;
    panel.current?.querySelector<HTMLButtonElement>('button')?.focus();
    const key=(event:KeyboardEvent)=>{
      if(event.key==='Escape'){event.preventDefault();close.current();}
      if(event.key==='Tab'){
        const controls=Array.from(panel.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')??[]),first=controls[0],last=controls.at(-1);
        if(!first||!last)return;
        if(!panel.current?.contains(document.activeElement)||event.shiftKey&&document.activeElement===first){event.preventDefault();(event.shiftKey?last:first).focus();}
        else if(!event.shiftKey&&document.activeElement===last){event.preventDefault();first.focus();}
      }
    };
    document.addEventListener('keydown',key);
    return()=>{document.removeEventListener('keydown',key);if(workspace)workspace.inert=wasInert;if(previous?.isConnected)previous.focus();};
  },[]);
  return createPortal(<div className="quiz-submit-backdrop" hidden={auth.status!=='authenticated'} inert={auth.status!=='authenticated'} onClick={onClose}><section ref={panel} role="dialog" aria-modal="true" aria-labelledby="quiz-submit-title" onClick={event=>event.stopPropagation()}><button className="quiz-submit-close" onClick={onClose} aria-label="关闭交卷确认"><X size={19}/></button><span className="quiz-title-icon"><Check size={26}/></span><h2 id="quiz-submit-title">确认提交这份{exam?'试卷':'练习'}？</h2><p>全部 {total} 题已作答。提交后将保存成绩{exam?'并显示答案与解析；本次考试不能再修改答案。':'，本次练习不能再修改答案。'}</p><footer><button className="btn" onClick={onClose}>继续检查</button><button className="btn btn-black" onClick={()=>{if(auth.status==='authenticated')onConfirm();}}>确认提交</button></footer></section></div>,document.body);
}
