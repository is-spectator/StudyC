export type Source = {
  sourceId: string;
  materialId: string;
  title: string;
  body: string;
  version: number;
  coverage?: { usedCharacters: number; originalCharacters: number };
};
export type Citation = {
  sourceId: string;
  materialId: string;
  version: number;
  quote: string;
  start: number;
  end: number;
  page: number | null;
};
export type Job = {
  id: string;
  status:
    | "queued"
    | "running"
    | "succeeded"
    | "failed"
    | "cancelled"
    | "interrupted";
  attemptCount: number;
  errorCode: string | null;
  result: {
    title: string;
    points: { text: string; citations: Citation[] }[];
  } | null;
  inputSnapshot: { sources: Source[] };
  chapterCoverage?: {
    totalChapters: number;
    unlistedChapters: number;
    processedChapters: number;
    coveredChapters: number;
    chapters: {
      key: string;
      title: string;
      materialTitle: string;
      status: string;
      selected: boolean;
      covered: boolean;
      originalCharacters: number;
      usedCharacters: number;
    }[];
  };
};
export type Build = {
  id: string;
  studySetId: string;
  days: number;
  dailyMinutes: number;
  startDate: string;
  goal: string;
  planId: string | null;
  taskIds: string[];
  createdAt: string;
  job: Job;
  personalization?: {
    enabled: boolean;
    profileVersion: number | null;
    origins: {
      goal: "request" | "profile" | "product";
      dailyMinutes: "request" | "profile" | "product";
      days: "request" | "product";
      language: "profile" | "product";
    };
  } | null;
};
export type Task = {
  id: string;
  title: string;
  version: number;
  manualCompletedAt: string | null;
  cancelledAt: string | null;
  dueDate: string | null;
};
export type GenerationInput = {
  clientRequestId: string;
  goal?: string;
  days?: number;
  dailyMinutes?: number;
  personalize?: boolean;
  defaultsVersion?: number;
  startDate: string;
  sources: { materialId: string; version: number }[];
};
export const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
export const jobError = (code: string | null) =>
  ({
    provider_rate_limited: "AI 正在处理较多请求，请稍后重试。",
    provider_timeout: "AI 响应超时，可以按原设置重试。",
    output_truncated: "这次内容没有完整生成，请重试。",
    invalid_output: "生成内容未通过格式或资料依据检查，请重试。",
    invalid_citation: "生成内容的引用未通过检查，请重试。",
    quota_exceeded: "今天的 AI 额度已用完，请明天再来。",
  })[code ?? ""] ?? "这次生成没有完成，可以按原设置重试。";
export const errorText = (e: unknown) =>
  e instanceof Error ? e.message : "暂时没有完成，请再试一次。";
export function orderedTasks(build: Build | null, tasks: Task[]) {
  return (
    build?.taskIds
      .map((id) => tasks.find((t) => t.id === id))
      .filter((t): t is Task => !!t) ?? []
  );
}
