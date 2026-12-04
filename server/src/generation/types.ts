import type {ChapterPlanSnapshot} from './chapter-snapshot.js';
import type {RetrievedSource} from './retrieval-snapshot.js';
import type {PlanPersonalization} from './plan-profile.js';
import type {TeachingSnapshot, TeachingResult} from '../teaching/agent-contracts.js';
export type GenerationKind = 'study_outline' | 'chat_answer' | 'flashcards' | 'quiz' | 'study_note' | 'mini_app' | 'assignment_grade' | 'read_article' | 'lesson_turn';
export type Language = 'zh-CN' | 'en';
export interface OutlineConfig { language: Language; pointCount: number; learningGoal?: string; dailyMinutes?: number;personalization?:PlanPersonalization }
export interface ChatConfig { language: Language; question: string; history: { question: string; answer: string }[] }
export interface FlashcardConfig { language: Language; cardCount: number }
export interface QuizConfig { language: Language; singleChoiceCount: number; trueFalseCount: number }
export interface NoteConfig { language: Language; sectionCount: number }
export type MiniAppTheme = 'cream' | 'teal' | 'purple';
export type MiniAppFont = 'sans' | 'serif';
export interface MiniAppBlockBase { id: string; heading: string }
export interface MiniAppTextBlock extends MiniAppBlockBase { type: 'text'; text: string; citations: GenerationCitation[] }
export interface MiniAppMcqBlock extends MiniAppBlockBase { type: 'mcq'; prompt: string; options: string[]; answerIndex: number; explanation: string; citations: GenerationCitation[] }
export interface MiniAppFlipcardBlock extends MiniAppBlockBase { type: 'flipcard'; front: string; back: string; citations: GenerationCitation[] }
export interface MiniAppChecklistBlock extends MiniAppBlockBase { type: 'checklist'; items: string[]; citations: GenerationCitation[] }
export interface MiniAppTimerBlock extends MiniAppBlockBase { type: 'timer'; minutes: number }
export type MiniAppBlock = MiniAppTextBlock | MiniAppMcqBlock | MiniAppFlipcardBlock | MiniAppChecklistBlock | MiniAppTimerBlock;
export interface MiniAppDocument { schemaVersion: 1; title: string; theme: MiniAppTheme; font: MiniAppFont; blocks: MiniAppBlock[] }
export interface MiniAppConfig { language: Language; request: string; theme: MiniAppTheme; font: MiniAppFont; baseDocument: MiniAppDocument | null }
export interface RubricItem { id: string; description: string; maxPoints: number }
export interface AssignmentGradeConfig { language: Language; submission: string; rubric: RubricItem[] }
export interface AssignmentGradeItem { id: string; score: number; feedback: string; submissionEvidence: {quote: string; start: number; end: number}; citations: GenerationCitation[] }
export interface AssignmentGradeResult { schemaVersion: 1; items: AssignmentGradeItem[]; totalScore: number; maxScore: number; summary: string }
export interface ReadArticleConfig { language: Language; request: string; sectionCount: number }
export interface ReadArticleResult { schemaVersion: 1; title: string; sections: {heading:string;paragraphs:{text:string;citations:GenerationCitation[]}[]}[] }
export interface LessonTurnConfig { language: Language }
export type GenerationConfig = OutlineConfig | ChatConfig | FlashcardConfig | QuizConfig | NoteConfig | MiniAppConfig | AssignmentGradeConfig | ReadArticleConfig | LessonTurnConfig;
export type GenerationStatus = 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled' | 'interrupted';
export interface GenerationInput {
  clientRequestId: string;
  kind: GenerationKind;
  sources: { materialId: string; version: number }[];
  config: GenerationConfig;
}
export interface SourceSnapshot {
  retrieval?:RetrievedSource;
  sourceId: string;
  materialId: string;
  version: number;
  title: string;
  body: string;
  bodySha256: string;
  sourceFileId: string | null;
  pages: { page: number; start: number; end: number }[];
  coverage?: { originalCharacters: number; usedCharacters: number };
  pageProvenance: 'original_pdf' | 'edited_material' | 'plain_text';
}
export interface GenerationSnapshot {
  schemaVersion: 1|2|3|4;
  teaching?:TeachingSnapshot;
  chapterPlan?:ChapterPlanSnapshot;
  retrieval?:{strategy:'lexical-cjk-v1';querySha256:string};
  promptVersion: 'chapter-summary-v1' | 'chapter-plan-v1' | 'study-outline-v1' | 'study-plan-profile-v2' | 'chat-answer-v1' | 'flashcards-v1' | 'quiz-v1' | 'study-note-v1' | 'mini-app-v1' | 'assignment-grade-v1' | 'read-article-v1' | 'lesson-turn-v1';
  sources: SourceSnapshot[];
  config: GenerationInput['config'];
}
/** Persisted routing identity, never credentials. Retry uses the original config. */
interface GenerationProviderSettings {
  model: string;
  outputMode: 'compact' | 'strict';
  maxOutputTokens: number;
  timeoutMs: number;
  providerOnly: string[];
}
/** Historical OpenRouter identities keep their exact persisted shape. */
export interface OpenRouterGenerationProviderConfig extends GenerationProviderSettings {
  provider: 'openrouter';
  baseUrl: 'https://openrouter.ai/api/v1';
}
export interface BailianGenerationProviderConfig extends GenerationProviderSettings {
  schemaVersion: 2;
  execution: 'direct';
  protocolVersion: 'chat-completions-v1' | 'grounded-passages-v1' | 'grounded-passages-v2';
  provider: 'bailian';
  baseUrl: string;
  region: 'cn-beijing';
  enableThinking: false;
}
export interface LettaGenerationProviderConfig extends GenerationProviderSettings {
  schemaVersion: 3;
  execution: 'letta';
  protocolVersion: 'letta-scoped-passages-v1' | 'letta-scoped-passages-v2' | 'letta-retrieval-v3' | 'letta-teaching-v1';
  provider: 'bailian';
  baseUrl: string;
  region: 'cn-beijing';
  enableThinking: false;
  sdkVersion: '0.8.90';
  appVersion: '0.34.77';
  maxModelCalls: 6;
  maxToolCalls: 4;
  modelTimeoutMs: 45000;
  toolTimeoutMs: 5000;
  cancelTimeoutMs: 10000;
}
export type GenerationProviderConfig = OpenRouterGenerationProviderConfig | BailianGenerationProviderConfig | LettaGenerationProviderConfig;
export interface GenerationPolicy {
  userDailyRequests: number;
  globalDailyRequests: number;
  userDailyTokens: number;
  globalDailyTokens: number;
  userActiveJobs: number;
  globalActiveJobs: number;
  userConcurrency: number;
  globalConcurrency: number;
  maxAttempts: number;
}
export const DEFAULT_GENERATION_POLICY: GenerationPolicy = {
  userDailyRequests: 20, globalDailyRequests: 200,
  userDailyTokens: 100_000, globalDailyTokens: 1_000_000,
  userActiveJobs: 3, globalActiveJobs: 100,
  userConcurrency: 1, globalConcurrency: 2, maxAttempts: 3,
};
export const MAX_SOURCE_BYTES = 32 * 1024;
export const MAX_SOURCES = 5;
export interface GenerationCitation {
  sourceId: string; materialId: string; version: number; quote: string;
  start: number; end: number; page: number | null;
}
export interface OutlineResult {
  schemaVersion: 1;
  title: string;
  points: { text: string; citations: GenerationCitation[] }[];
}
export interface ChatResult { schemaVersion: 1; answer: string; citations: GenerationCitation[]; insufficientEvidence: boolean }
export interface FlashcardResult { schemaVersion: 1; title: string; cards: { front: string; back: string; citations: GenerationCitation[] }[] }
export interface QuizQuestion { type: 'single_choice' | 'true_false'; prompt: string; options: string[]; answerIndex: number; explanation: string; citations: GenerationCitation[] }
export interface QuizResult { schemaVersion: 1; title: string; questions: QuizQuestion[] }
export interface NoteResult { schemaVersion: 1; title: string; sections: { heading: string; body: string; citations: GenerationCitation[] }[] }
export type GenerationResult = OutlineResult | ChatResult | FlashcardResult | QuizResult | NoteResult | MiniAppDocument | AssignmentGradeResult | ReadArticleResult | TeachingResult;
export interface GenerationUsage {
  state: 'reported' | 'unknown' | 'not_sent';
  inputTokens: number | null;
  outputTokens: number | null;
  totalTokens: number | null;
  costCredits: string | null;
  providerRequestId: string | null;
}
export const UNKNOWN_USAGE: GenerationUsage = { state: 'unknown', inputTokens: null, outputTokens: null, totalTokens: null, costCredits: null, providerRequestId: null };
export const NOT_SENT_USAGE: GenerationUsage = { ...UNKNOWN_USAGE, state: 'not_sent' };
export interface GenerationOutcome {
  status: 'succeeded' | 'failed' | 'cancelled' | 'interrupted';
  result: GenerationResult | null;
  errorCode: string | null;
  usage: GenerationUsage;
}
export interface ClaimedGeneration {
  jobId: string; attemptId: string; userId: string; studySetId: string;
  attemptNumber: number; leaseToken: string; leaseExpiresAt: string;
  snapshot: GenerationSnapshot; providerConfig: GenerationProviderConfig;
}
export interface GenerationProvider {
  readonly config: GenerationProviderConfig;
  /** Reconcile unresolved external runs before the queue releases new work. */
  reconcile?():Promise<number>;
  /** Explicitly configured historical adapters; never an automatic model fallback. */
  supports?(config: GenerationProviderConfig): boolean;
  generate(claim: ClaimedGeneration, signal: AbortSignal, onProgress?: (text: string) => Promise<void>): Promise<GenerationOutcome>;
}
export type GenerationErrorCode = 'invalid_input' | 'not_found' | 'version_conflict' | 'idempotency_conflict' | 'quota_exceeded' | 'job_conflict' | 'service_unavailable';
export class GenerationError extends Error {
  constructor(readonly code: GenerationErrorCode, message: string) { super(message); }
}
