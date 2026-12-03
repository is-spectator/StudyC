import { useEffect, useRef, useState } from "react";
export function useCourseSpeech(scope: string) {
  const [speaking, setSpeaking] = useState(false), [error, setError] = useState("");
  const current = useRef<SpeechSynthesisUtterance | null>(null);
  const available = typeof window !== "undefined" && "speechSynthesis" in window && "SpeechSynthesisUtterance" in window;
  function stop() { if (current.current && available) { current.current.onend = null; current.current.onerror = null; window.speechSynthesis.cancel(); current.current = null; } setSpeaking(false); }
  useEffect(() => { setError(""); setSpeaking(false); return () => { if (current.current && available) { current.current.onend = null; current.current.onerror = null; window.speechSynthesis.cancel(); current.current = null; } }; }, [scope, available]);
  function speak(text: string) {
    stop(); setError("");
    if (!available) { setError("这个浏览器暂不支持听读，文字仍可查看。"); return; }
    try {
      const utterance = new SpeechSynthesisUtterance(text); current.current = utterance; utterance.lang = "zh-CN"; utterance.rate = 0.85;
      utterance.onend = () => { if (current.current === utterance) { current.current = null; setSpeaking(false); } };
      utterance.onerror = () => { if (current.current === utterance) { current.current = null; setSpeaking(false); setError("浏览器没有完成听读。可以再试一次，文字会一直保留。"); } };
      setSpeaking(true); window.speechSynthesis.speak(utterance);
    } catch { setSpeaking(false); setError("听读未能开始，请继续查看文字。"); }
  }
  return { available, speaking, error, speak, stop };
}
