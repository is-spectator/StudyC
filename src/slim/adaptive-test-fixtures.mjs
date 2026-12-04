import { ids, time, step, session } from "./lesson-test-fixtures.mjs";
export const settings = () => ({ adultAvailability: "present", sessionMinutes: 15, diagnosticMode: "take", presentationPreference: "try_first", expressionPreference: "point" });
export const presentation = () => ({ preference: "try_first", preferenceSource: "setting", expressionPreference: "point", expressionSource: "setting", readingSupport: "self_read", density: "compact", childIntro: "先按自己的想法试一试。" });
export const plan = () => ({
  schemaVersion: 1, ruleVersion: "segment-adaptation-v1", route: "addition", learnerCardVersion: 1,
  selectedSteps: ["G05", "I01", "I03"], contextQuestionId: "I01", evidenceRefs: [{ kind: "attempt", id: ids.attempt, questionId: "D03" }],
  reasons: ["完整枚举和去重证据保留；总数与已列数对不一致，分开核查汇总。"], skippedSteps: [{ questionId: "G02", reason: "不重复整套枚举示范。" }],
  baseline: { status: "observed", sessionId: ids.session, independentFirstAttemptIds: [ids.attempt] },
  preservedEvidence: [
    { capability: "C2", component: "coverage", claim: "component_observed", attemptId: ids.attempt, observation: "本次覆盖全部不同端点对；不能据此判有序枚举已掌握。" },
    { capability: "C3", component: "unique_pairs", claim: "component_observed", attemptId: ids.attempt, observation: "本次未重复，不外推所有新图。" },
  ],
  assessment: { status: "available", questionId: "I01", reason: "安排确认未见的即时新图。", result: "not_yet_assessed", exposure: { I01: "unseen", I02: "unseen" } },
  presentation: presentation(), startGate: { canStart: true, adultRequired: false, reason: "按确认的自主读题方式开始。" },
  teachingVariant: { schemaVersion: 1, ruleVersion: "segment-adaptation-v1", route: "addition", mode: "try_first", density: "compact" }, conclusion: "本计划只安排教学和后续观察，不能直接记为掌握。",
});
export const prep = (changes = {}) => ({ id: ids.event, version: 1, learnerId: ids.learner, learnerCardVersion: 1, sourceKind: "reviewed_template", templateId: "segment-counting-v1", settings: settings(), status: "prepared", diagnostic: null, courseId: null, adaptation: null, createdAt: time, updatedAt: time, ...changes });
const graph = { orientation: "horizontal", positions: [..."UVWXYZ"].map((label, i) => ({ id: label, label, offset: i / 5 })) };
export const parentCourse = () => ({
  id: ids.course, version: 1, learnerId: ids.learner, learnerCardVersion: 1, title: "线段计数：本次核对汇总", templateId: "segment-counting-v1", sourceKind: "reviewed_template", status: "draft", createdAt: time, confirmedAt: null, preparationId: ids.event,
  preview: { goal: "保留列举办法，只核对汇总。", prerequisites: ["能辨认标记"], estimatedMinutes: 15, adultSupport: ["按需读题，额外数学帮助另记。"], adaptationNote: "按本次记录选择审核活动，尚未读取上传资料。", recommendedQuestionIds: ["G05", "I01", "I03"], adaptivePlan: plan(), steps: [
    { id: "G05", questionId: "G05", title: "检查题目给出的和式", kind: "practice", usage: "core", contextQuestionIds: [], graph: null, scaffold: null, usesPreviousGraph: false, childPrompt: "题目给的和式等于54，请核查。", parentScript: "54来自题干，不是孩子原创算式。", reason: "单独核对汇总。" },
    { id: "I01", questionId: "I01", title: "即时新图", kind: "assessment", usage: "core", contextQuestionIds: [], graph, scaffold: null, usesPreviousGraph: false, childPrompt: "图中有多少条线段？留下你的过程。", parentScript: "只读题。", reason: "首次新图仍待作答。" },
    { id: "I03", questionId: "I03", title: "说明自己的办法", kind: "reflection", usage: "core", contextQuestionIds: ["I01", "I02"], graph: null, scaffold: null, usesPreviousGraph: true, childPrompt: "怎样知道不重不漏？", parentScript: "沿实际所选图。", reason: "核对自己的过程。" },
  ] },
});
export const diagnosticSession = (changes = {}) => session({ purpose: "diagnostic", preparationId: ids.event, stepCount: 2, ...changes });
export const formalSession = (changes = {}) => session({ purpose: "formal", preparationId: ids.event, stepCount: 3, adaptation: { ruleVersion: "segment-adaptation-v1", route: "addition", presentation: presentation(), assessmentStatus: "not_yet_assessed" }, currentStep: { ...step(), id: "G05", questionId: "G05", kind: "practice", responseKind: "sum_check", graph: null, presentation: { instructionChunks: ["题目给出的和式等于54。", "请核对它。"], expressionPreference: "written", readingSupport: "self_read", density: "compact", notice: "先试，再按需要求助。" } }, ...changes });
