/** Native chat asks its StudyC host to commit the current draft before model work. */
export async function beforeStudyCChat(signal: AbortSignal): Promise<string> {
  if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
  const requestId = crypto.randomUUID();
  try { await new Promise<void>((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout>;
    const cleanup = () => { clearTimeout(timer); window.removeEventListener('studyc:native:chat-result', done); signal.removeEventListener('abort', abort); };
    const abort = () => { cleanup(); reject(new DOMException('Aborted', 'AbortError')); };
    const done = (event: Event) => {
      const detail = (event as CustomEvent).detail;
      if (detail?.requestId !== requestId) return;
      cleanup();
      if (typeof detail.error === 'string' && detail.error) reject(new Error(detail.error));
      else resolve();
    };
    window.addEventListener('studyc:native:chat-result', done);
    signal.addEventListener('abort', abort, { once: true });
    timer = setTimeout(() => { cleanup(); reject(new Error('输入尚未同步，请先回到课堂确认保存，再重新提问。')); }, 20000);
    window.dispatchEvent(new CustomEvent('studyc:native:before-chat', { detail: { requestId } }));
  });
  return requestId;
  } catch (error) {
    finishStudyCChat(requestId);
    throw error;
  }
}

export function finishStudyCChat(requestId: string): void {
  window.dispatchEvent(new CustomEvent('studyc:native:request-finished', { detail: { requestId } }));
}
