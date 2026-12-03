import { AuthApiError, type RequestOptions } from "../../auth/api.ts";
export type ChatExecution = {
  phase:
    | "queued"
    | "starting"
    | "answering"
    | "validating"
    | "stopping"
    | "recovering"
    | "completed"
    | "stopped"
    | "failed";
  blocksNewWork: boolean;
  contextMode: "clean_start";
};
type JobState = {
  status: string;
  attempts: { status: string }[];
  execution?: ChatExecution;
};
export const activeChatJob = (job: JobState) =>
  job.status === "queued" ||
  job.status === "running" ||
  job.execution?.blocksNewWork === true ||
  job.attempts.some((a) => ["queued", "running"].includes(a.status));
export function chatStatusText(job: JobState) {
  const labels: Record<ChatExecution["phase"], string> = {
    queued: "正在排队…",
    starting: "正在准备学习助手…",
    answering: "正在阅读资料并回答…",
    validating: "正在核验回答与引用…",
    stopping: "正在停止，确认后即可继续…",
    recovering: "正在核对上次执行，请稍后读取状态…",
    completed: "回答已保存",
    stopped: "这次生成已停止。",
    failed: "上一次生成中断，可以重试。",
  };
  return job.execution
    ? (labels[job.execution.phase] ?? "正在读取执行状态…")
    : job.status === "cancelled"
      ? "正在停止生成，完成后可以重新生成…"
      : job.status === "queued"
        ? "正在排队…"
        : "正在阅读资料…";
}
function pause(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const abort = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
      reject(new DOMException("Aborted", "AbortError"));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", abort);
      resolve();
    }, ms);
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
  });
}
/** Only repeated protected GETs. A rotated/disconnected SSE stream can never
 * resend a question, retry a generation, or cancel its durable business job. */
export async function followChatEvents(
  request: (path: string, options: RequestOptions) => Promise<unknown>,
  path: string,
  {
    signal,
    onEvent,
    retryMs = 500,
    maxFailures = 3,
  }: {
    signal: AbortSignal;
    onEvent: NonNullable<RequestOptions["onEvent"]>;
    retryMs?: number;
    maxFailures?: number;
  },
) {
  let failures = 0;
  while (!signal.aborted) {
    let done = false,
      rotate = false;
    try {
      await request(path, {
        signal,
        onEvent: (event) => {
          onEvent(event);
          if (event.event === "done") done = true;
          if (event.event === "reconnect") rotate = true;
        },
      });
      if (done) return;
      if (!rotate)
        throw new AuthApiError("connection_lost", "回答连接已断开。");
      failures = 0;
    } catch (error) {
      if (signal.aborted) throw error;
      if (
        !(error instanceof AuthApiError) ||
        error.code !== "connection_lost" ||
        (error.status >= 400 && error.status < 500) ||
        ++failures >= maxFailures
      )
        throw error;
    }
    await pause(Math.min(4000, retryMs * 2 ** failures), signal);
  }
}
