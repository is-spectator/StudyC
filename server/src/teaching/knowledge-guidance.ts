import { z } from "zod";
import type { KnowledgeStateEntry } from "./knowledge-state.js";
import { KNOWLEDGE_STATE_POLICY_VERSION } from "./knowledge-state.js";
import { SEGMENT_KNOWLEDGE_IDS, SEGMENT_KNOWLEDGE_OBJECTIVES, SEGMENT_KNOWLEDGE_STANDARD_VERSION, SEGMENT_QUESTION_EVIDENCE, type SegmentKnowledgeId } from "./knowledge-objectives.js";
import type { QID } from "./segment-lesson-pack.js";

export const KNOWLEDGE_GUIDANCE_RULE_VERSION = "ks-003.segment.v1" as const;
const qid = z.enum(["D01", "D02", "D03", "D04", "G01", "G02", "G03", "G04", "G05", "G06", "I01", "I02", "I03", "I04", "R01", "R02"]);
const knowledgeId = z.enum(SEGMENT_KNOWLEDGE_IDS);
const count = z.number().int().nonnegative().max(2147483647);
const instant = z.iso.datetime({ offset: true });
const text = (max: number) => z.string().min(1).max(max).refine(value => !!value.trim() && !/[\u0000-\u001f\u007f-\u009f]/.test(value));
const criterionIds = new Set<string>(SEGMENT_KNOWLEDGE_OBJECTIVES.flatMap(objective => objective.criteria.map(criterion => criterion.id)));
const criterionId = z.string().refine(value => criterionIds.has(value));
const criterionSchema = z.object({
  id: criterionId, label: text(100), required: z.boolean(), assessmentCoverage: z.enum(["available", "partial", "not_assessed"]),
  status: z.enum(["unobserved", "needs_practice", "demonstrated"]), independentSuccesses: count, incorrectCount: count,
}).strict();
const stateSchema = z.object({
  knowledgeId, status: z.enum(["unknown", "needs_practice", "mastered"]), source: z.literal("learning_evidence"),
  policyVersion: z.literal(KNOWLEDGE_STATE_POLICY_VERSION), standardVersion: z.literal(SEGMENT_KNOWLEDGE_STANDARD_VERSION),
  summary: text(1000), reasonCodes: z.array(text(100)).max(30), observedAttempts: count, independentAttempts: count,
  independentSuccesses: count, latestEvidenceAt: instant.nullable(), reviewNeeded: z.boolean(), criteria: z.array(criterionSchema).min(1).max(12),
}).strict().superRefine((state, ctx) => {
  const objective = SEGMENT_KNOWLEDGE_OBJECTIVES.find(item => item.knowledgeId === state.knowledgeId)!;
  if (state.criteria.length !== objective.criteria.length || new Set(state.criteria.map(item => item.id)).size !== state.criteria.length
    || state.criteria.some(item => !objective.criteria.some(target => target.id === item.id && target.required === item.required))
    || state.independentSuccesses > state.independentAttempts || state.independentAttempts > state.observedAttempts
    || state.observedAttempts > 0 && state.latestEvidenceAt === null
    || state.criteria.some(item => item.independentSuccesses > state.independentAttempts || item.incorrectCount > state.observedAttempts)) {
    ctx.addIssue({code:"custom",message:"Knowledge state evidence is inconsistent"});
  }
});

export const knowledgePracticeCandidateSchema = z.object({
  id: z.string().regex(/^segment\.[a-z_]+(?:\.[a-z_0-9]+)*\.v1$/).max(120),
  kind: z.enum(["diagnostic", "practice", "review"]), title: text(160), reason: text(1000), knowledgeId,
  criterionIds: z.array(criterionId).min(1).max(8), questionIds: z.array(qid).min(1).max(3),
  notBefore: instant.nullable(), freshness: z.enum(["fresh", "seen"]), estimatedMinutes: z.number().int().min(1).max(20), limitation: text(1500),
}).strict().superRefine((candidate, ctx) => {
  if (new Set(candidate.questionIds).size !== candidate.questionIds.length || new Set(candidate.criterionIds).size !== candidate.criterionIds.length
    || candidate.criterionIds.some(id => !SEGMENT_KNOWLEDGE_OBJECTIVES.find(objective => objective.knowledgeId === candidate.knowledgeId)!.criteria.some(criterion => criterion.id === id))
    || candidate.kind === "review" && (candidate.notBefore === null || candidate.freshness !== "fresh" || candidate.questionIds.length !== 1 || !["R01", "R02"].includes(candidate.questionIds[0]!))
    || candidate.kind !== "review" && candidate.notBefore !== null) ctx.addIssue({code:"custom",message:"Invalid reviewed practice candidate"});
});

export const knowledgeGuidanceSchema = z.object({
  schemaVersion: z.literal(1), ruleVersion: z.literal(KNOWLEDGE_GUIDANCE_RULE_VERSION), sourceDigest: z.string().regex(/^[a-f0-9]{64}$/),
  generatedAt: instant, states: z.array(stateSchema).length(2), focusKnowledgeId: knowledgeId,
  focusCriterionIds: z.array(criterionId).min(1).max(8), mode: z.enum(["observe", "scaffold", "extend", "review", "coverage_gap"]),
  reason: text(1500), preservedTargets: z.array(text(100)).max(8), candidates: z.array(knowledgePracticeCandidateSchema).max(3),
}).strict().superRefine((guidance, ctx) => {
  const objective = SEGMENT_KNOWLEDGE_OBJECTIVES.find(item => item.knowledgeId === guidance.focusKnowledgeId)!;
  if (new Set(guidance.states.map(item => item.knowledgeId)).size !== 2
    || new Set(guidance.candidates.map(item => item.id)).size !== guidance.candidates.length
    || new Set(guidance.focusCriterionIds).size !== guidance.focusCriterionIds.length
    || guidance.focusCriterionIds.some(id => !objective.criteria.some(criterion => criterion.id === id))) {
    ctx.addIssue({code:"custom",message:"Knowledge guidance scope is inconsistent"});
  }
});

export type KnowledgeGuidance = z.infer<typeof knowledgeGuidanceSchema>;
export type KnowledgePracticeCandidate = z.infer<typeof knowledgePracticeCandidateSchema>;
export interface KnowledgeGuidanceInput {
  entries: KnowledgeStateEntry[];
  sourceDigest: string;
  exposure: Record<QID, "seen" | "unseen">;
  now: string;
  currentQuestionId?: QID;
  /** Derived by the trusted reader from valid, scored core observations only.
   * Never use a browser timestamp or a support-only latestEvidenceAt here. */
  lastCoreObservationAt?: Partial<Record<SegmentKnowledgeId, string>>;
}
const conceptId: SegmentKnowledgeId = "math-2a-u01-04", enumerationId: SegmentKnowledgeId = "studyc-count-segments";
const dayMs = 24 * 60 * 60 * 1000;
const enumerationTargets = ["enumeration.valid_pairs", "enumeration.coverage", "enumeration.no_duplicates"];
const conceptTargets = ["segment.endpoints", "segment.interior"];
const fixedLabels = new Map(SEGMENT_KNOWLEDGE_OBJECTIVES.flatMap(objective => objective.criteria.map(criterion => [criterion.id as string, criterion.label] as const)));
const reviewedProbeOrder: QID[] = ["D01", "D03", "G03", "G06", "I01", "I02"];

/** A bounded recipe selector, not a diagnosis or a new question generator.
 * Only trusted, evidence-owned states and server-read exposures enter here.
 * The Agent can select from these recipes; it cannot redefine their contents,
 * turn a demonstration into an independent test, or fill an assessment gap. */
export function buildKnowledgeGuidance(input: KnowledgeGuidanceInput): KnowledgeGuidance {
  const states = z.array(stateSchema).length(2).parse(input.entries).sort((a,b) => SEGMENT_KNOWLEDGE_IDS.indexOf(a.knowledgeId)-SEGMENT_KNOWLEDGE_IDS.indexOf(b.knowledgeId));
  if (new Set(states.map(item => item.knowledgeId)).size !== 2) throw Error("Duplicate knowledge guidance state");
  instant.parse(input.now); z.string().regex(/^[a-f0-9]{64}$/).parse(input.sourceDigest);
  for (const id of qid.options) z.enum(["seen", "unseen"]).parse(input.exposure[id]);
  if (input.currentQuestionId) qid.parse(input.currentQuestionId);
  for (const value of Object.values(input.lastCoreObservationAt ?? {})) {
    instant.parse(value);
    if (Date.parse(value) > Date.parse(input.now)) throw Error("Knowledge observation cannot be in the future");
  }
  const availableCore = (state: z.infer<typeof stateSchema>) => state.criteria.filter(criterion => criterion.required && criterion.assessmentCoverage !== "not_assessed");
  const difficulty = (state: z.infer<typeof stateSchema>) => availableCore(state).some(criterion => criterion.status === "needs_practice" && criterion.incorrectCount > 0);
  const unfinished = (state: z.infer<typeof stateSchema>) => availableCore(state).some(criterion => criterion.status !== "demonstrated");
  const hasFreshProbe = (state: z.infer<typeof stateSchema>) => state.knowledgeId === conceptId
    ? input.exposure.D02 === "unseen" : reviewedProbeOrder.some(question => input.exposure[question] === "unseen");
  const hasFreshReview = (state: z.infer<typeof stateSchema>) => state.knowledgeId === enumerationId
    && !!input.lastCoreObservationAt?.[enumerationId] && !unfinished(state)
    && (input.exposure.R01 === "unseen" || input.exposure.R02 === "unseen");
  const currentTargets = input.currentQuestionId ? Object.values(SEGMENT_QUESTION_EVIDENCE[input.currentQuestionId].checks).flatMap(check => check?.knowledgeId ? [check.knowledgeId] : []) : [];
  const focus = (currentTargets.length ? states.find(state => currentTargets.includes(state.knowledgeId)) : undefined)
    ?? states.find(state => state.reviewNeeded)
    ?? states.find(difficulty)
    // A helped/seen correct answer is not a misconception. If its only probe
    // is exhausted, allow another point's fresh observation or review instead
    // of trapping the learner in the same endpoint rehearsal indefinitely.
    ?? states.find(state => unfinished(state) && hasFreshProbe(state))
    ?? states.find(state => state.knowledgeId === enumerationId && (hasFreshProbe(state) || hasFreshReview(state)))
    ?? states.find(unfinished)
    ?? states.find(state => state.knowledgeId === enumerationId)!;
  const focusKnowledgeId = focus.knowledgeId, core = availableCore(focus);
  const gaps = focus.criteria.filter(criterion => criterion.required && criterion.assessmentCoverage === "not_assessed");
  const preservedTargets = core.filter(criterion => criterion.status === "demonstrated").map(criterion => fixedLabels.get(criterion.id)!);
  const missingCore = core.filter(criterion => criterion.status !== "demonstrated");
  const focusCriterionIds = (missingCore.length ? missingCore : gaps.length ? gaps : core).map(criterion => criterion.id);
  const candidates: KnowledgePracticeCandidate[] = [];
  let mode: KnowledgeGuidance["mode"] = "observe", reason = "先观察孩子当前的实际作答，未知不表示不会。";
  const gapNote = gaps.length ? `当前题库尚未验证${gaps.map(criterion => `“${fixedLabels.get(criterion.id)}”`).join("、")}；这些活动不能代替缺失目标的验证，也不能直接认定整个知识点掌握。` : "完成活动或答对一次都不直接改变掌握判断，实际作答仍由知识证据规则核验。";
  const make = (id: string, kind: KnowledgePracticeCandidate["kind"], title: string, why: string, questions: QID[], targets: string[], minutes: number, note: string, notBefore: string | null = null): KnowledgePracticeCandidate => ({
    id: `segment.${id}.v1`, kind, title, reason: why, knowledgeId: focusKnowledgeId, criterionIds: targets, questionIds: questions,
    notBefore, freshness: questions.every(question => input.exposure[question] === "unseen") ? "fresh" : "seen", estimatedMinutes: minutes,
    limitation: [note, questions.some(question => input.exposure[question] === "seen") ? "包含已经见过的题图，只作复习或支持性练习，不算新的独立任务。" : "未见过题图不保证独立作答；实际提示、示范和成人数学帮助仍会单独记录。", gapNote].join(" "),
  });
  const freshProbe = reviewedProbeOrder.find(question => input.exposure[question] === "unseen");

  if (focusKnowledgeId === conceptId) {
    if (difficulty(focus)) {
      mode = "scaffold";
      reason = "端点或中间位置已有需要继续验证的表现。先用短示范支持，再分别核对；不据此断言整个线段概念都不会。";
      candidates.push(make("concept.scaffold", "practice", "认清两端，再试一次", reason, ["G01", "D02"], conceptTargets, 5, "G01 提供明确示范；后续答对保留为学习表现，不倒算成未帮助的首答。"));
    } else if (missingCore.length) {
      mode = input.exposure.D02 === "unseen" ? "observe" : "coverage_gap";
      reason = input.exposure.D02 === "unseen"
        ? "端点与中间位置还缺可靠的独立观察，先留下一次实际回答，暂不预判需要补课。"
        : "端点与中间位置还缺可靠的独立观察，但现有核对题图已经见过。可以复习，暂不预判不会；新独立验证需要补充经过审核的题目。";
      candidates.push(make("concept.observe", input.exposure.D02 === "unseen" ? "diagnostic" : "practice", "指一指线段的两端", reason, ["D02"], conceptTargets, 3, "只核对指定线段的端点与中间标记，不外推直线、射线的辨认。"));
    } else {
      mode = "coverage_gap";
      reason = "已经观察到端点与中间位置的独立表现，保留这些进展。剩余目标需要专门的对照题，重复端点题不能补齐验证。";
      // Keep optional rehearsal distinct from a missing-target assessment.
      candidates.push(make("concept.rehearse", "practice", "复习已经学过的端点", "可以短暂复习已观察过的部分，不必重上一整节基础课。", ["D02"], conceptTargets, 3, "本活动不负责验证题库尚未覆盖的线段特征或线型区别。"));
    }
  } else {
    const needs = (id: string) => core.some(criterion => criterion.id === id && criterion.status === "needs_practice" && criterion.incorrectCount > 0);
    const allShown = core.length > 0 && core.every(criterion => criterion.status === "demonstrated");
    const sumDifficulty = focus.criteria.some(criterion => ["enumeration.total", "enumeration.addition"].includes(criterion.id) && criterion.status === "needs_practice" && criterion.incorrectCount > 0);
    if (focus.reviewNeeded || focus.status === "mastered") {
      mode = "review";
      reason = focus.reviewNeeded ? "保留此前掌握的记录，先用新题核查最近的困难，暂不重教所有目标。" : "保留已掌握的部分，安排间隔后的新题复查，不重复整套基础教学。";
    } else if (needs("enumeration.no_duplicates")) {
      mode = "scaffold";
      reason = "重复计算这一项还需巩固。先对照同一对端点的两种叫法，再练枚举；其他已经展示的目标继续保留。";
      // D04 itself exposes D01's three-position geometry. Do not call D01 a
      // fresh follow-on just because both were unseen before this recipe.
      const probe = reviewedProbeOrder.find(question => question !== "D01" && input.exposure[question] === "unseen") ?? "G03";
      candidates.push(make(`enumeration.deduplicate.${probe.toLowerCase()}`, "practice", "先分清重复，再找线段", reason, ["D04", probe], enumerationTargets, probe === "I02" ? 10 : 7, "AB/BA 判断只是局部支持；之后的枚举按实际过程分别判断。"));
    } else if (needs("enumeration.coverage") || needs("enumeration.valid_pairs")) {
      mode = "scaffold";
      reason = "实际枚举还有需要核对的部分，先提供分组支持，再看孩子怎样找全。不能仅凭漏数推断端点概念错误。";
      // G02 is a demonstration, not an independent task. Use a different graph
      // for the following probe; D03 shares G02's four-position geometry.
      const probe = (["G03", "G06", "I01", "I02"] as QID[]).find(question => input.exposure[question] === "unseen") ?? "G03";
      candidates.push(make(`enumeration.scaffold.${probe.toLowerCase()}`, "practice", "按顺序找全线段", reason, ["G02", probe], enumerationTargets, probe === "I02" ? 10 : 7, "先看分组示范；后面图形的实际帮助和首次作答另记，示范不直接证明掌握方法。"));
    } else if (!allShown) {
      mode = "observe";
      reason = "总数或部分过程不足以说明完整枚举，先观察一张适合的小图；尚未观察的部分不判为不会。";
      const probe = freshProbe ?? "D01";
      candidates.push(make(`enumeration.observe.${probe.toLowerCase()}`, freshProbe ? "diagnostic" : "practice", freshProbe ? "用一张图看看现在的办法" : "用见过的小图再留一次记录", reason, [probe], enumerationTargets, ["I01", "I02"].includes(probe) ? 8 : 5, "需要留下实际端点对；只报总数不能代替完整列举和去重。"));
    } else {
      mode = freshProbe ? "extend" : "coverage_gap";
      reason = freshProbe ? "当前已观察到有效端点、覆盖和去重的独立表现，保留这些进展，用另一张图观察稳定性，不重复整套基础教学。" : "已观察到的枚举表现继续保留。当前可用小图都已见过；方法说明仍缺可评分任务，不能靠重复同题补成掌握。";
      if (sumDifficulty) candidates.push(make("enumeration.check_sum", "practice", "保留找法，单独核对加总", "枚举与去重表现保留，这次只分开核对数量汇总。", ["G05"], ["enumeration.addition"], 4, "G05 的错误和式来自题干，不是孩子此前的算术错误；这里只提供范围受限的加总观察。"));
      if (freshProbe) candidates.push(make(`enumeration.extend.${freshProbe.toLowerCase()}`, "practice", "换一张图，继续用自己的办法", reason, [freshProbe], enumerationTargets, ["I01", "I02"].includes(freshProbe) ? 8 : 5, "不同题图不等于等难题；数量、方向和间距变化需要结合实际表现核对。"));
      else candidates.push(make("enumeration.rehearse", "practice", "短练一次已有的找法", "只复习已学过的内容，避免反复刷题冒充新证据。", ["G03"], enumerationTargets, 5, "已见图形的再练保留为学习过程，不增加独立新任务次数。"));
    }
    const lastCore = input.lastCoreObservationAt?.[enumerationId];
    const hasDemonstrated = core.some(criterion => criterion.status === "demonstrated");
    if (lastCore && (allShown || focus.reviewNeeded || focus.status === "mastered") && hasDemonstrated) {
      const question: QID | undefined = input.exposure.R02 === "unseen" ? "R02" : input.exposure.R01 === "unseen" ? "R01" : undefined;
      if (question) {
        const notBefore = new Date(Date.parse(lastCore) + dayMs).toISOString();
        const due = Date.parse(input.now) >= Date.parse(notBefore);
        const review = make(`enumeration.review.${question.toLowerCase()}`, "review", due ? "做一次隔时新图复查" : "到约定时间，用新图复查", "距最近可核验的核心作答至少间隔 24 小时，再观察是否还能用自己的办法。", [question], enumerationTargets, question === "R02" ? 6 : 10,
          question === "R02" ? "R02 是五位置的间距变化图，不声明全新数量迁移。隔时标签不等于已经通过复查。" : "R01 有七个位置，负担更大，也不保证与前题等难；需要时可以先休息。隔时标签不等于已经通过复查。", notBefore);
        if (due) {
          mode = "review";
          reason = focus.reviewNeeded ? "保留此前的学习进展，复查时间已到，先用新图核查最近需要确认的部分。" : "当前可验证目标已有独立表现，间隔复查时间已到；先用新图观察稳定性，保留已经学会的部分。";
          candidates.unshift(review);
        } else candidates.push(review);
      } else if (focus.reviewNeeded || focus.status === "mastered") {
        mode = "coverage_gap";
        reason += " 当前两张后续复查图都已曝光，只能先保留复查需要，不能把旧题冒充独立新题。";
        if (!candidates.length) candidates.push(make("enumeration.review_rehearse", "practice", "复习已见图，等待新题核查", "当前没有未曝光的复查图，先保留已有状态与复查需要。", ["R02"], enumerationTargets, 6, "这不是独立的新题复查，也不能据此消除复查需要。"));
      }
    }
  }
  return knowledgeGuidanceSchema.parse({schemaVersion:1,ruleVersion:KNOWLEDGE_GUIDANCE_RULE_VERSION,sourceDigest:input.sourceDigest,generatedAt:input.now,
    states,focusKnowledgeId,focusCriterionIds,mode,reason,preservedTargets,candidates:candidates.slice(0,3)});
}
