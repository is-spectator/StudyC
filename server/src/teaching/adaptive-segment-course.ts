import { z } from "zod";
import type { LearnerFields } from "../services/learner.js";
import type { AdultHelp, LessonAttempt } from "./lesson-session-contracts.js";
import { createSegmentLessonPack, type QID, type SegmentLessonStep } from "./segment-lesson-pack.js";
import { reviewedSegmentCourse, type ReviewedCourseTemplate } from "./segment-course-template.js";
import { evaluateSegmentAttempt, segmentGraph } from "./segment-counting.js";

export const ADAPTIVE_RULE_VERSION = "segment-adaptation-v1" as const;
export type AdaptiveRoute = "concept" | "duplicate" | "addition" | "enumeration" | "unobserved";
export type AssessmentExposure = "unseen" | "seen" | "unknown";
export interface AdaptiveSettings {
  adultAvailability: "present" | "start_only" | "none";
  sessionMinutes: number;
  diagnosticMode: "take" | "skip";
  presentationPreference: "try_first" | "show_first" | "unspecified";
  expressionPreference: "point" | "written" | "unspecified";
}
export interface AdaptiveChildChoice {
  presentationPreference?: "try_first" | "show_first";
  expressionPreference?: "point" | "written";
}
export interface ConceptClarification {
  eventId: string;
  attemptId: string;
  questionId: "D01";
  answer: "yes" | "no" | "unsure";
  adultHelp: AdultHelp;
}
export interface AdaptivePlanInput {
  learner: { version: number; fields: LearnerFields };
  settings: AdaptiveSettings;
  diagnostic: { sessionId: string | null; firstAttempts: LessonAttempt[]; clarifications: ConceptClarification[] };
  assessmentExposure?: { I01: AssessmentExposure; I02: AssessmentExposure };
  childChoice?: AdaptiveChildChoice;
}
export const teachingVariantSchema = z.object({
  schemaVersion: z.literal(1), ruleVersion: z.literal(ADAPTIVE_RULE_VERSION),
  route: z.enum(["concept", "duplicate", "addition", "enumeration", "unobserved"]),
  mode: z.enum(["try_first", "show_first"]), density: z.enum(["one_action", "compact"]),
}).strict();
export type TeachingVariant = z.infer<typeof teachingVariantSchema>;
export interface AdaptivePresentation {
  preference: "try_first" | "show_first";
  preferenceSource: "child" | "setting" | "learner_card" | "default";
  expressionPreference: "point" | "written";
  expressionSource: "child" | "setting" | "learner_card" | "default";
  readingSupport: "self_read" | "adult_read" | "unknown";
  density: "one_action" | "compact";
  childIntro: string;
}
export interface AdaptivePlan {
  schemaVersion: 1;
  ruleVersion: typeof ADAPTIVE_RULE_VERSION;
  route: AdaptiveRoute;
  learnerCardVersion: number;
  selectedSteps: QID[];
  contextQuestionId: "I01" | "I02";
  evidenceRefs: { kind: "attempt" | "clarification"; id: string; questionId: "D01" | "D03" }[];
  reasons: string[];
  skippedSteps: { questionId: QID; reason: string }[];
  baseline: { status: "skipped" | "insufficient" | "observed"; sessionId: string | null; independentFirstAttemptIds: string[] };
  preservedEvidence: { capability: "C2" | "C3"; component: "coverage" | "unique_pairs"; claim: "component_observed"; attemptId: string; observation: string }[];
  assessment: { status: "available" | "unavailable" | "deferred"; questionId: "I01" | "I02" | null; reason: string; result: "not_yet_assessed"; exposure: { I01: AssessmentExposure; I02: AssessmentExposure } };
  presentation: AdaptivePresentation;
  startGate: { canStart: boolean; adultRequired: boolean; reason: string };
  teachingVariant: TeachingVariant;
  conclusion: string;
}
export interface AdaptiveCourseBuild {
  plan: AdaptivePlan;
  mainline: QID[];
  template: ReviewedCourseTemplate;
  pack: Record<QID, SegmentLessonStep>;
}

/** Neutral clarification, not a new answer field and not an answer correction. */
export const CONCEPT_CLARIFICATION_PROMPT = "你刚才没有记 AC。你觉得从 A 一直到 C 的这一整条，也算一条线段吗？可以选‘算’、‘不算’或‘还不确定’。";
export function needsConceptClarification(attempt: LessonAttempt): boolean {
  if (attempt.questionId !== "D01" || !attempt.first || attempt.number !== 1 || !attempt.response.pairs.length) return false;
  const checked = evaluateSegmentAttempt(segmentGraph(["A", "B", "C"]), { pairs: attempt.response.pairs });
  return checked.validity === "valid" && checked.deduplication === "unique" && checked.uniqueCount === 2
    && checked.missing.length === 1 && checked.missing[0]!.from === "A" && checked.missing[0]!.to === "C";
}

/** Audited clause-level layout, no model rewriting or change to mathematics. */
export function teachingTextChunks(text: string, density: AdaptivePresentation["density"]): string[] {
  if (density === "compact") return text.split(/\n\s*\n/).filter(Boolean);
  return text.split(/\n+|(?<=[。！？；])/u).flatMap(part => part.length > 46 ? part.split(/(?<=[，])/u) : [part]).map(part => part.trim()).filter(Boolean);
}

/** Deterministic whitelist selector: callers cannot supply custom help prose. */
export function createAdaptiveSegmentPack(raw: TeachingVariant, contextQuestionId: "I01" | "I02" = "I01"): Record<QID, SegmentLessonStep> {
  const variant = teachingVariantSchema.parse(raw), pack = createSegmentLessonPack(contextQuestionId);
  if (variant.mode === "show_first") {
    const question: QID = variant.route === "duplicate" ? "D04" : variant.route === "addition" ? "G05" : "G02";
    if (!pack[question].instruction) {
      const example = pack[question].hints.find(help => help.level === "E")!;
      pack[question].instruction = { id: `${question}-adaptive-show-v1`, level: "E", text: example.text };
    }
  }
  // All numerical content comes from the existing audited package. Shorter
  // clauses change reading load, never the expected endpoints or totals.
  for (const question of Object.values(pack)) {
    const readable = (text: string) => teachingTextChunks(text, variant.density).join("\n\n");
    if (question.instruction) question.instruction.text = readable(question.instruction.text);
    question.hints = question.hints.map(help => ({ ...help, text: readable(help.text) }));
  }
  return pack;
}

const independent = (attempt: LessonAttempt) => attempt.first && attempt.number === 1 && attempt.helpSnapshot.independence === "I"
  && attempt.helpSnapshot.acknowledgedLevel === "I" && !attempt.helpSnapshot.pendingDelivery
  && ["none", "access_only"].includes(attempt.helpSnapshot.adultHelp)
  && ["none", "seen"].includes(attempt.helpSnapshot.priorExposureLevel)
  && (attempt.response.adultHelp === "none" || attempt.response.adultHelp === "access_only");
const ref = (attempt: LessonAttempt) => ({ kind: "attempt" as const, id: attempt.id, questionId: attempt.questionId as "D01" | "D03" });
function present(input: AdaptivePlanInput): AdaptivePresentation {
  const { fields } = input.learner, setting = input.settings, child = input.childChoice;
  const preference = child?.presentationPreference ?? (setting.presentationPreference === "unspecified" ? null : setting.presentationPreference)
    ?? (fields.presentationPreference === "example_first" ? "show_first" : fields.presentationPreference === "try_first" || fields.presentationPreference === "concise" ? "try_first" : null) ?? "try_first";
  const preferenceSource = child?.presentationPreference ? "child" : setting.presentationPreference !== "unspecified" ? "setting" : fields.presentationPreference ? "learner_card" : "default";
  const expressionPreference = child?.expressionPreference ?? (setting.expressionPreference === "unspecified" ? null : setting.expressionPreference)
    ?? (fields.responseMode === "write" ? "written" : fields.responseMode === "point" || fields.responseMode === "speak" ? "point" : null) ?? (fields.ageMonths !== null && fields.ageMonths >= 120 ? "written" : "point");
  const expressionSource = child?.expressionPreference ? "child" : setting.expressionPreference !== "unspecified" ? "setting" : fields.responseMode ? "learner_card" : "default";
  const readingSupport = fields.readingSupport ?? "unknown";
  const density = fields.ageMonths === null || fields.ageMonths < 108 || readingSupport !== "self_read" ? "one_action" : "compact";
  return { preference, preferenceSource, expressionPreference, expressionSource, readingSupport, density,
    childIntro: preference === "show_first" ? "先一起看一个例子，再由你来试。看过示范的这一题会记为学习过程。" : "先按自己的想法试一试。需要时可以看一个方法，也可以保存后休息。" };
}
const shortPrompts: Partial<Record<QID, string>> = {
  D01: "找出图里所有的线段。可以选两端，也可以指给大人看。",
  D02: "先指出 EG。它从哪里开始？在哪里结束？中间经过哪个标记？",
  D03: "找出图里所有的线段。可以选两端，或者一条一条指出来。",
  D04: "小宁说 AB 和 BA 是两条线段。你同意吗？请指图说明。",
  G01: "先描出 AC。指出它的两端。B 在这一整条上吗？",
  G02: "看一组，记一组。每组只连右边的标记。最后把各组条数加起来。",
  G03: "这次标记间的距离不同。找全线段。留下你的记录，或者指图说明。",
  G05: "题目给的算式是：10＋9＋8＋7＋6＋5＋4＋3＋2＋1＝54。只检查加法。留下你的检查过程。",
  I01: "图里有多少条线段？请留下你的记录。", I02: "图里有多少条线段？请留下你的记录。",
  I03: "继续看刚才的图。你怎样知道没有漏掉？怎样知道没有重复？可以说、写，也可以指图。",
};

export function deriveAdaptivePlan(input: AdaptivePlanInput): AdaptiveCourseBuild {
  const settings = z.object({ adultAvailability: z.enum(["present", "start_only", "none"]), sessionMinutes: z.number().int().min(5).max(60),
    diagnosticMode: z.enum(["take", "skip"]), presentationPreference: z.enum(["try_first", "show_first", "unspecified"]), expressionPreference: z.enum(["point", "written", "unspecified"]) }).strict().parse(input.settings);
  z.number().int().positive().parse(input.learner.version);
  if (input.childChoice) z.object({ presentationPreference: z.enum(["try_first", "show_first"]).optional(), expressionPreference: z.enum(["point", "written"]).optional() }).strict().parse(input.childChoice);
  const presentation = present(input), template = reviewedSegmentCourse();
  const attempts = settings.diagnosticMode === "skip" ? [] : input.diagnostic.firstAttempts.filter(attempt => ["D01", "D03"].includes(attempt.questionId) && independent(attempt));
  // Duplicate "first" records are ambiguous; never choose the most favorable.
  const first = (id: string) => { const candidates = attempts.filter(attempt => attempt.questionId === id); return candidates.length === 1 ? candidates[0] : undefined; };
  const d01 = first("D01"), d03 = first("D03");
  const checked = (attempt: LessonAttempt | undefined) => attempt?.response.pairs.length ? evaluateSegmentAttempt(segmentGraph(attempt.questionId === "D01" ? ["A", "B", "C"] : ["K", "L", "M", "N"]), { pairs: attempt.response.pairs, ...(attempt.response.total === null ? {} : { total: attempt.response.total }) }) : null;
  const a01 = checked(d01), a03 = checked(d03);
  const clarification = d01 && needsConceptClarification(d01) ? input.diagnostic.clarifications.filter(c => c.questionId === "D01" && c.attemptId === d01.id && ["none", "access_only"].includes(c.adultHelp)) : [];
  const clearNo = clarification.length === 1 && clarification[0]!.answer === "no";
  const reasons: string[] = [], evidenceRefs: AdaptivePlan["evidenceRefs"] = [], preservedEvidence: AdaptivePlan["preservedEvidence"] = [];
  let route: AdaptiveRoute;
  if (clearNo) { route = "concept"; evidenceRefs.push(ref(d01!), { kind: "clarification", id: clarification[0]!.eventId, questionId: "D01" }); reasons.push("首次只列相邻段，且中性核查时明确认为 AC 不算线段；先补跨标记长段概念。"); }
  else if (a01?.deduplication === "repeated" || a03?.deduplication === "repeated") { route = "duplicate"; evidenceRefs.push(ref(a01?.deduplication === "repeated" ? d01! : d03!)); reasons.push("首次记录出现同一对端点重复；本课先对照 AB/BA，不重复整套长段概念教学。"); }
  else if (a03?.coverage === "complete" && a03.validity === "valid" && a03.deduplication === "unique" && a03.total.status === "incorrect") {
    route = "addition"; evidenceRefs.push(ref(d03!));
    preservedEvidence.push({ capability: "C2", component: "coverage", claim: "component_observed", attemptId: d03!.id, observation: "首次已覆盖全部不同端点对；仅凭集合齐全不能判有序枚举方法已掌握。" }, { capability: "C3", component: "unique_pairs", claim: "component_observed", attemptId: d03!.id, observation: "这次记录无重复且端点有效；不外推所有新图表现。" });
    reasons.push("完整枚举和去重证据保留；总数与已列数对不一致，分开核查汇总，不判整课不会。");
  } else if (a01 || a03) { route = "enumeration"; if (d01) evidenceRefs.push(ref(d01)); if (d03) evidenceRefs.push(ref(d03)); reasons.push("已有可核对的首次操作，但不足以认定概念错误；先处理枚举顺序或核查已有方法。"); }
  else { route = "unobserved"; reasons.push(settings.diagnosticMode === "skip" ? "家长跳过短诊断；数学能力保持未观察，从小图标准讲法开始。" : "尚无可用的独立首次操作；沉默、读写困难或数学帮助不能记成能力错误。"); }
  const exposure = input.assessmentExposure ?? { I01: "unknown", I02: "unknown" };
  z.object({ I01: z.enum(["unseen", "seen", "unknown"]), I02: z.enum(["unseen", "seen", "unknown"]) }).strict().parse(exposure);
  const fresh = exposure.I01 === "unseen" ? "I01" : exposure.I02 === "unseen" ? "I02" : null;
  const shortSession = settings.sessionMinutes < 10 || settings.adultAvailability !== "present";
  const includeAssessment = !!fresh && route !== "concept" && !shortSession;
  const selectedSteps: QID[] = route === "concept" ? presentation.preference === "show_first" ? ["G01", "D02", "D01"] : ["D02", "G01", "D01"]
    : route === "duplicate" ? ["D04", "G03"] : route === "addition" ? ["G05"]
      : presentation.preference === "try_first" ? ["G03", "G02"] : ["G02", "G03"];
  if (includeAssessment) selectedSteps.push(fresh!, "I03");
  const assessment: AdaptivePlan["assessment"] = { status: !fresh ? "unavailable" : includeAssessment ? "available" : "deferred", questionId: includeAssessment ? fresh : null,
    reason: !fresh ? "当前没有确认未曝光的即时题，本课尚未验收。换标签不能抹掉曝光。" : route === "concept" ? "本次完成小图示范与同图支持后核查，暂不扩大图；仍不稳定时先保存或暂停，后续再核对。" : shortSession ? "当次时间或陪伴条件适合短课；保留未曝光题供后续，当前不称已验收。" : fresh === "I02" ? "I01 已使用、曝光或状态未知，使用确认未曝光的 I02；它更大，不称严格等难。" : "使用确认未曝光的 I01；独立表现仍待实际首次作答。",
    result: "not_yet_assessed", exposure: { ...exposure } };
  const adultRequired = presentation.readingSupport !== "self_read";
  const startGate = { canStart: !adultRequired || settings.adultAvailability === "present", adultRequired,
    reason: adultRequired && settings.adultAvailability !== "present" ? "本课需要全程逐字读题或先确认读题方式；当前仅可备课，等有成人陪伴再开课。" : settings.adultAvailability === "present" ? "按需逐字读题或忠实代记；数学帮助另记，不替孩子作答。" : "按已确认的自主读题方式开始短课；需要帮助时保存并等成人一起继续。" };
  const teachingVariant: TeachingVariant = { schemaVersion: 1, ruleVersion: ADAPTIVE_RULE_VERSION, route, mode: presentation.preference, density: presentation.density };
  const skippedSteps = template.questions.filter(q => !selectedSteps.includes(q.student.id as QID)).map(q => ({ questionId: q.student.id as QID,
    reason: q.student.id === "G02" && route === "addition" ? "保留已有完整枚举，不重复整套分组示范。" : q.student.id === "G04" ? "已知带答案的原题回看可延后，不作独立验收。" : q.student.id.startsWith("I") ? assessment.reason : q.student.id.startsWith("D") ? "短诊断证据单独保留，正式课不重复回填首答。" : "当前目标未选用；不要求一次完成整个题库。" }));
  const plan: AdaptivePlan = { schemaVersion: 1, ruleVersion: ADAPTIVE_RULE_VERSION, route, learnerCardVersion: input.learner.version, selectedSteps, contextQuestionId: fresh ?? "I01",
    evidenceRefs, reasons, skippedSteps, baseline: { status: settings.diagnosticMode === "skip" ? "skipped" : d01 || d03 ? "observed" : "insufficient", sessionId: input.diagnostic.sessionId, independentFirstAttemptIds: [d01, d03].flatMap(attempt => attempt ? [attempt.id] : []) },
    preservedEvidence, assessment, presentation, startGate, teachingVariant,
    conclusion: "本计划只安排教学与后续观察；看过示范、完成课件或答对一题，都不能直接记为掌握。" };
  template.adaptivePlan = structuredClone(plan);
  template.preview.recommendedQuestionIds = [...selectedSteps];
  template.preview.estimatedMinutes = Math.min(settings.sessionMinutes, route === "concept" ? 8 : includeAssessment ? 15 : 8);
  template.preview.goal = route === "concept" ? "先认清跨过中间标记的一整条线段及它的两端。" : route === "duplicate" ? "保留找线段的办法，分清 AB 和 BA 何时是同一条。" : route === "addition" ? "保留已列全的数对，分开核对各项与总数。" : "在小图上尝试有序找全，再按可用证据安排新图。";
  template.preview.adaptationNote = [...reasons, assessment.reason, "这是审核线段课的规则适配，不是任意上传资料自动生成课程。"].join(" ");
  for (const question of template.questions) {
    if (selectedSteps.includes(question.student.id as QID)) question.usage = "core";
    if (route === "concept" && question.student.id === "D01") {
      question.student.kind = "practice";
      question.student.title = "学过后再找一次";
      question.parentScript = "这是 G01 示范后的同图核查，可继续用已学方法；保留诊断原首答，不回填成首次独立成功。仍不稳定时保存或暂停，不自动扩大到大图。";
      question.reason = "有限补救后的支持性核查；同图已有教学曝光，本次不称独立新题验收。";
    }
    const original = question.student.prompt;
    let text = question.student.kind === "assessment" || question.student.kind === "review" ? original
      : presentation.density === "one_action" && shortPrompts[question.student.id as QID] ? "本页只数主线上两个不同标记之间的线段。标记本身不另算。\n\n" + shortPrompts[question.student.id as QID] : original;
    if (route === "concept" && question.student.id === "D01") text = "这是学过之后再核对一次。可以继续用刚才的方法，不是新的独立测验。\n\n" + text;
    question.student.prompt = text;
    question.student.presentation = { instructionChunks: teachingTextChunks(text, presentation.density), expressionPreference: presentation.expressionPreference,
      readingSupport: presentation.readingSupport, density: presentation.density, notice: question.student.kind === "assessment" ? "先留下自己的首次作答。这里只提供读题支持；数学方法或答案帮助另记。" : presentation.childIntro };
  }
  return { plan, mainline: [...selectedSteps], template, pack: createAdaptiveSegmentPack(teachingVariant, plan.contextQuestionId) };
}
