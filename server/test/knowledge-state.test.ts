import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { knowledgeEvidenceSchema, type KnowledgeEvidence } from "../src/teaching/knowledge-evidence.js";
import { SEGMENT_KNOWLEDGE_OBJECTIVES, SEGMENT_KNOWLEDGE_STANDARD_VERSION, SEGMENT_QUESTION_EVIDENCE, type KnowledgeObjective, type KnowledgeObjectiveDefinition, type SegmentCheck } from "../src/teaching/knowledge-objectives.js";
import { CURRICULUM_KNOWLEDGE_OBJECTIVES } from "../src/teaching/curriculum-knowledge.js";
import { aggregateKnowledgeEvidence, evaluateKnowledgeHistory, KNOWLEDGE_STATE_POLICY_VERSION, type KnowledgeHistoryTask, type KnowledgeStateEntry } from "../src/teaching/knowledge-state.js";
import type { LessonChecks } from "../src/teaching/lesson-session-contracts.js";
import type { SegmentQuestionId } from "../src/teaching/segment-lesson-pack.js";

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const time = (hours: number) => new Date(Date.parse("2026-12-04T00:00:00.000Z") + hours * 60 * 60 * 1000).toISOString();
const independentHelp: KnowledgeEvidence["help"] = { adultHelp: "none", acknowledgedLevel: "I", pendingDelivery: false, priorQuestionSeen: false, priorGraphSeen: false, priorExposureLevel: "none", independence: "I" };
const enumeration: LessonChecks = { coverage: "complete", validity: "valid", deduplication: "unique", total: "correct", explanation: "recorded" };
function evidence(n: number, questionId: SegmentQuestionId = "D03", checks: LessonChecks = enumeration, options: {
  graph?: string; question?: string; session?: number; hours?: number; attemptNumber?: number;
  help?: Partial<KnowledgeEvidence["help"]>; quality?: KnowledgeEvidence["quality"]; pairCount?: number | null;
} = {}): KnowledgeEvidence[] {
  const mapping = SEGMENT_QUESTION_EVIDENCE[questionId];
  return Object.keys(checks).flatMap(key => {
    const check = key as SegmentCheck, target = mapping.checks[check]!;
    if (!target || target.use === "excluded") return [];
    return [knowledgeEvidenceSchema.parse({ schemaVersion: 1, standardVersion: SEGMENT_KNOWLEDGE_STANDARD_VERSION,
      userId: uuid(9001), learnerId: uuid(9002), knowledgeId: target.knowledgeId, criterionId: target.criterionId,
      source: { kind: "segment_lesson_attempt", attemptId: uuid(n), attemptNumber: options.attemptNumber ?? 1,
        sessionId: uuid(options.session ?? 100), courseId: uuid(200), courseVersion: 1, questionId, questionVersion: 1,
        contextQuestionId: mapping.contextQuestionIds[0] ?? null, courseContentSha256: hash("reviewed-course"),
        questionFingerprint: hash(options.question ?? `question-${n}`), graphFingerprint: questionId === "G05" ? null : hash(options.graph ?? `graph-${n}`),
        submittedPairCount: options.pairCount === undefined ? 6 : options.pairCount, submittedAt: time(options.hours ?? n),
      }, check, checks, grader: "segment-rules.v1", quality: options.quality ?? "valid", help: { ...independentHelp, ...options.help },
    })];
  });
}
const state = (rows: KnowledgeEvidence[], id = "studyc-count-segments") => aggregateKnowledgeEvidence(rows).find(entry => entry.knowledgeId === id)!;
function assertDisplayInvariants(entry: KnowledgeStateEntry) {
  expect(entry.independentSuccesses).toBeLessThanOrEqual(entry.independentAttempts);
  expect(entry.independentAttempts).toBeLessThanOrEqual(entry.observedAttempts);
  for (const criterion of entry.criteria) {
    expect(criterion.independentSuccesses).toBeLessThanOrEqual(entry.observedAttempts);
    expect(criterion.independentSuccesses).toBeLessThanOrEqual(entry.independentAttempts);
    expect(criterion.incorrectCount).toBeLessThanOrEqual(entry.observedAttempts);
    if (criterion.status === "demonstrated") expect(criterion.independentSuccesses).toBeGreaterThan(0);
    if (criterion.status === "unobserved") expect([criterion.independentSuccesses, criterion.incorrectCount]).toEqual([0, 0]);
  }
}

describe("KS-002 production evidence aggregation", () => {
  it("returns both pilot points unknown with explicit incomplete assessment coverage", () => {
    const entries = aggregateKnowledgeEvidence([]);
    expect(entries.map(entry => entry.knowledgeId)).toEqual(SEGMENT_KNOWLEDGE_OBJECTIVES.map(objective => objective.knowledgeId));
    for (const entry of entries) {
      expect(entry).toMatchObject({ status: "unknown", observedAttempts: 0, independentAttempts: 0, independentSuccesses: 0, latestEvidenceAt: null, reviewNeeded: false, policyVersion: KNOWLEDGE_STATE_POLICY_VERSION, source: "learning_evidence" });
      expect(entry.reasonCodes).toContain("assessment_gap");
      assertDisplayInvariants(entry);
    }
  });

  it("counts a multi-check submission once and preserves assessed target detail", () => {
    const entry = state(evidence(1));
    expect(entry).toMatchObject({ status: "needs_practice", observedAttempts: 1, independentAttempts: 1, independentSuccesses: 1, latestEvidenceAt: time(1) });
    expect(entry.criteria.filter(item => item.required && item.status === "demonstrated").map(item => item.id)).toEqual(["enumeration.valid_pairs", "enumeration.coverage", "enumeration.no_duplicates"]);
    expect(entry.criteria.find(item => item.id === "enumeration.method")).toMatchObject({ status: "unobserved", independentSuccesses: 0 });
    expect(state(evidence(1), "math-2a-u01-04").status).toBe("unknown");
    assertDisplayInvariants(entry);
  });

  it("deduplicates replayed check rows and same graph under new labels or sessions", () => {
    const first = evidence(1, "D03", enumeration, { graph: "four-points" });
    expect(aggregateKnowledgeEvidence([...first, ...first])).toEqual(aggregateKnowledgeEvidence(first));
    const next = evidence(2, "I01", enumeration, { graph: "four-points", session: 101, hours: 30 });
    const entry = state([...next, ...first].reverse());
    expect(entry).toMatchObject({ observedAttempts: 2, independentAttempts: 1, independentSuccesses: 1 });
    expect(entry.reasonCodes).toContain("repeated_task_excluded");
    expect(aggregateKnowledgeEvidence([...next, ...first])).toEqual(aggregateKnowledgeEvidence([...first, ...next]));
    assertDisplayInvariants(entry);
  });

  it("preserves the initial error when a retry is correct", () => {
    const first = evidence(1, "D03", { coverage: "incomplete", validity: "valid", deduplication: "unique" });
    const retry = evidence(2, "D03", enumeration, { attemptNumber: 2, graph: "graph-1", hours: 2 });
    const entry = state([...first, ...retry]);
    expect(entry).toMatchObject({ status: "needs_practice", observedAttempts: 2, independentAttempts: 1, independentSuccesses: 0 });
    expect(entry.criteria.find(item => item.id === "enumeration.coverage")).toMatchObject({ status: "needs_practice", independentSuccesses: 0, incorrectCount: 1 });
  });

  it("keeps mathematical help/exposure out of independence but permits access-only reading", () => {
    for (const help of [{adultHelp:"math_hint"}, {adultHelp:"answer"}, {adultHelp:"unknown"}, {pendingDelivery:true}, {priorGraphSeen:true}, {priorExposureLevel:"E"}]) {
      const entry = state(evidence(1, "D03", enumeration, { help: help as Partial<KnowledgeEvidence["help"]> }));
      expect(entry).toMatchObject({ status: "needs_practice", observedAttempts: 1, independentAttempts: 0, independentSuccesses: 0 });
      expect(entry.criteria.find(item => item.id === "enumeration.coverage")!.status).toBe("needs_practice");
      assertDisplayInvariants(entry);
    }
    expect(state(evidence(1, "D03", enumeration, {help:{adultHelp:"access_only"}})).independentSuccesses).toBe(1);
    expect(state(evidence(1, "G04", enumeration)).independentSuccesses).toBe(0);
    expect(state(evidence(1, "G01", {endpoints:"correct",between:"correct"}), "math-2a-u01-04").independentSuccesses).toBe(0);
  });

  it("treats a correct total, a sum or a local reverse-name check as scoped support only", () => {
    const entry = state([...evidence(1, "G04", {total:"correct"}), ...evidence(2, "G05", {total:"correct"}), ...evidence(3, "D04", {sameSegment:"correct"})]);
    expect(entry).toMatchObject({status:"unknown",observedAttempts:3,independentAttempts:2,independentSuccesses:0});
    expect(entry.reasonCodes).toContain("supporting_only");
    expect(entry.criteria.find(item => item.id === "enumeration.no_duplicates")).toMatchObject({status:"unobserved",independentSuccesses:0,incorrectCount:0});
    assertDisplayInvariants(entry);
  });

  it("keeps independent supporting observations in the denominator without counting a core-task success", () => {
    const entry=state(evidence(1,"D01",{total:"correct"}));
    expect(entry).toMatchObject({status:"unknown",observedAttempts:1,independentAttempts:1,independentSuccesses:0});
    expect(entry.criteria.find(item=>item.id==="enumeration.total")).toMatchObject({status:"demonstrated",independentSuccesses:1});
    assertDisplayInvariants(entry);
  });

  it("does not convert unclear grading, an ungraded explanation or unobserved fields into evidence", () => {
    const inputs = [...evidence(1, "D03", enumeration, {quality:"recognition_uncertain"}), ...evidence(2, "I03", {explanation:"recorded"}), ...evidence(3, "D03", {coverage:"unobserved",validity:"unobserved"})];
    const entry = state(inputs);
    expect(entry).toMatchObject({status:"unknown",observedAttempts:0,independentAttempts:0,independentSuccesses:0,latestEvidenceAt:null});
    expect(entry.reasonCodes).toContain("unreliable_evidence_excluded");
    expect(entry.reasonCodes).toContain("ungraded_expression");
  });

  it("does not count an emptied pair selection or incomplete task as an independent successful task", () => {
    const withdrawn = state(evidence(1, "D03", {coverage:"incomplete",validity:"valid",deduplication:"unique"}, {pairCount:0}));
    expect(withdrawn.independentSuccesses).toBe(0);
    expect(withdrawn.criteria.find(item => item.id === "enumeration.valid_pairs")!.status).toBe("unobserved");
    const incomplete = state(evidence(2, "D03", {coverage:"unobserved",validity:"valid",deduplication:"unobserved"}, {pairCount:1}));
    expect(incomplete).toMatchObject({independentAttempts:1,independentSuccesses:0});
    expect(incomplete.criteria.find(item => item.id === "enumeration.valid_pairs")!.status).toBe("demonstrated");
  });

  it("does not infer a concept failure from an enumeration or arithmetic error", () => {
    const rows = [
      ...evidence(1, "D02", {endpoints:"correct",between:"correct"}),
      ...evidence(2, "D03", {...enumeration,total:"incorrect",addition:"incorrect"}),
      ...evidence(3, "G06", {coverage:"incomplete",validity:"valid",deduplication:"repeated"}),
    ];
    const concept = state(rows, "math-2a-u01-04"), count = state(rows);
    expect(concept.criteria.filter(item => ["segment.endpoints","segment.interior"].includes(item.id)).every(item => item.status === "demonstrated")).toBe(true);
    expect(count.independentSuccesses).toBe(1);
    expect(count.criteria.find(item => item.id === "enumeration.valid_pairs")!.status).toBe("demonstrated");
    expect(count.criteria.find(item => item.id === "enumeration.coverage")!.status).toBe("needs_practice");
  });

  it("cannot master either current knowledge point by adding more correct tasks or elapsed time", () => {
    const rows = [
      ...evidence(1, "D03", enumeration, {hours:0,session:100}),
      ...evidence(2, "I01", enumeration, {hours:1,session:100}),
      ...evidence(3, "R01", enumeration, {hours:25,session:101}),
      ...evidence(4, "R02", enumeration, {hours:300,session:102}),
      ...evidence(5, "D02", {endpoints:"correct",between:"correct"}, {hours:0,session:100}),
      ...evidence(6, "D02", {endpoints:"correct",between:"correct"}, {hours:1,session:100}),
      ...evidence(7, "D02", {endpoints:"correct",between:"correct"}, {hours:25,session:101}),
    ];
    for (const entry of aggregateKnowledgeEvidence(rows)) {
      expect(entry.status).toBe("needs_practice");
      expect(entry.independentSuccesses).toBeGreaterThanOrEqual(3);
      expect(entry.reasonCodes).toContain("assessment_gap");
      expect(entry.reasonCodes).not.toContain("later_review_missing");
      assertDisplayInvariants(entry);
    }
  });

  it("requires actual elapsed time, not an R question label, for a later review", () => {
    const entry = state([...evidence(1, "D03", enumeration, {hours:0}), ...evidence(2, "R01", enumeration, {hours:1,session:101})]);
    expect(entry.reasonCodes).toContain("later_review_missing");
  });

  it("rejects mixed learner identities and inconsistent copies of an immutable attempt", () => {
    const rows = evidence(1);
    expect(() => aggregateKnowledgeEvidence([...rows, ...evidence(2).map(row => ({...row,learnerId:uuid(9999)}))])).toThrow(/multiple learners/);
    expect(() => aggregateKnowledgeEvidence([...rows, ...evidence(2).map(row => ({...row,userId:uuid(9999)}))])).toThrow(/multiple learners/);
    expect(() => aggregateKnowledgeEvidence([...rows, ...rows.map(row => ({...row,help:{...row.help,adultHelp:"answer" as const}}))])).toThrow(/Conflicting/);
    expect(() => aggregateKnowledgeEvidence([...rows, ...rows.map(row => ({...row,checks:{...row.checks,coverage:"incomplete" as const}}))])).toThrow(/Conflicting/);
  });

  it("rebuilds a correction from original history instead of retaining stale cached judgments", () => {
    const incorrect = evidence(1,"D02",{endpoints:"incorrect",between:"correct"});
    const corrected = evidence(1,"D02",{endpoints:"correct",between:"correct"});
    expect(state(incorrect,"math-2a-u01-04").criteria.find(item=>item.id==="segment.endpoints")!.incorrectCount).toBe(1);
    expect(state(corrected,"math-2a-u01-04").criteria.find(item=>item.id==="segment.endpoints")).toMatchObject({status:"demonstrated",incorrectCount:0,independentSuccesses:1});
    expect(state([],"math-2a-u01-04").status).toBe("unknown");
  });
});

// A separate complete, trusted test standard exercises the state machine. It is
// deliberately never passed through the production aggregation entry point.
const completeStandard: KnowledgeObjective = {...SEGMENT_KNOWLEDGE_OBJECTIVES[0]!,criteria:SEGMENT_KNOWLEDGE_OBJECTIVES[0]!.criteria.filter(item=>["segment.endpoints","segment.interior"].includes(item.id))};
function task(n:number,hours:number,sessionId=uuid(100),wrong:string[]=[],independent=true):KnowledgeHistoryTask {
  return {attemptId:uuid(n),sessionId,submittedAt:time(hours),graphFingerprint:hash(`geometry-${n}`),expectedScoredCriteria:["segment.endpoints","segment.interior"],exclusionReasons:[],
    observations:completeStandard.criteria.map(criterion=>({criterionId:criterion.id,use:"scored",outcome:wrong.includes(criterion.id)?"incorrect":"correct",observed:true,independent}))};
}
const masteredHistory = () => [task(1,0),task(2,1),task(3,25,uuid(101))];

describe("KS-002 trusted complete-standard state transitions", () => {
  it("requires three independent effective tasks, geometry variation and a later session", () => {
    const history=masteredHistory();
    expect(evaluateKnowledgeHistory(completeStandard,history).status).toBe("mastered");
    expect(evaluateKnowledgeHistory(completeStandard,history.slice(0,2)).status).toBe("needs_practice");
    expect(evaluateKnowledgeHistory(completeStandard,history.map(item=>({...item,graphFingerprint:hash("same-geometry")}))).status).toBe("needs_practice");
    expect(evaluateKnowledgeHistory(completeStandard,history.map(item=>({...item,sessionId:uuid(100)}))).status).toBe("needs_practice");
    expect(evaluateKnowledgeHistory(completeStandard,[task(1,0),task(2,1),task(3,23.99,uuid(101))]).status).toBe("needs_practice");
    expect(evaluateKnowledgeHistory(completeStandard,[task(1,0),task(2,1),task(3,24,uuid(101))]).status).toBe("mastered");
  });

  it("keeps mastery after one contrary task even if multiple criteria were wrong", () => {
    const entry=evaluateKnowledgeHistory(completeStandard,[...masteredHistory(),task(4,26,uuid(102),["segment.endpoints","segment.interior"])]);
    expect(entry).toMatchObject({status:"mastered",reviewNeeded:true});
    expect(entry.reasonCodes).toContain("verification_needed");
    assertDisplayInvariants(entry);
  });

  it("requires independent repeated difficulty to downgrade, and fresh evidence to recover", () => {
    const history=[...masteredHistory(),task(4,26,uuid(102),["segment.endpoints"]),task(5,27,uuid(102),["segment.endpoints"])];
    const entry=evaluateKnowledgeHistory(completeStandard,history);
    expect(entry.status).toBe("needs_practice");
    expect(entry.reasonCodes).toContain("repeated_difficulty");
    expect(evaluateKnowledgeHistory(completeStandard,[...history,task(6,28,uuid(103))]).status).toBe("needs_practice");
    expect(evaluateKnowledgeHistory(completeStandard,[...history,task(6,28,uuid(103)),task(7,29,uuid(103)),task(8,53,uuid(104))]).status).toBe("mastered");
    const assisted=[...masteredHistory(),task(4,26,uuid(102),["segment.endpoints"],false),task(5,27,uuid(102),["segment.endpoints"],false)];
    expect(evaluateKnowledgeHistory(completeStandard,assisted)).toMatchObject({status:"mastered",reviewNeeded:true});
  });

  it("clears a concern only through a fresh independent correct observation of that target", () => {
    const initial=[...masteredHistory(),task(4,26,uuid(102),["segment.endpoints"])];
    expect(evaluateKnowledgeHistory(completeStandard,[...initial,task(5,27,uuid(102),[],false)]).reviewNeeded).toBe(true);
    const unrelated=task(5,27,uuid(102)); unrelated.observations=unrelated.observations.filter(item=>item.criterionId==="segment.interior"); unrelated.expectedScoredCriteria=["segment.interior"];
    expect(evaluateKnowledgeHistory(completeStandard,[...initial,unrelated]).reviewNeeded).toBe(true);
    expect(evaluateKnowledgeHistory(completeStandard,[...initial,task(5,27,uuid(102))])).toMatchObject({status:"mastered",reviewNeeded:false});
  });

  it("does not use wall-clock time to decay mastery or claim unasked review success", () => {
    const old=masteredHistory().map(item=>({...item,submittedAt:new Date(Date.parse(item.submittedAt)-365*24*60*60*1000).toISOString()}));
    expect(evaluateKnowledgeHistory(completeStandard,old)).toMatchObject({status:"mastered",reviewNeeded:false});
    expect(evaluateKnowledgeHistory(completeStandard,old)).toEqual(evaluateKnowledgeHistory(completeStandard,[...old].reverse()));
  });
});

describe("KS-004 shared state policy for registered curriculum histories", () => {
  // A synthetic COMPLETE numerical standard tests the generic policy; it is
  // never used by the registered production curriculum or projection reader.
  const numeric: KnowledgeObjectiveDefinition = {
    knowledgeId:"test.numeric",title:"测试数量目标",standardVersion:"test.numeric.v1",
    criteria:[{id:"numeric.combine",label:"确定总数",required:true,assessmentCoverage:"available",observableTarget:"确定给定两部分的总数",limitation:"仅供规则测试"}],
  };
  const response = (n:number,hours:number,variation:string|null):KnowledgeHistoryTask => ({
    attemptId:uuid(n),sessionId:uuid(200+n),submittedAt:time(hours),graphFingerprint:null,variationFingerprint:variation,
    expectedScoredCriteria:["numeric.combine"],observations:[{criterionId:"numeric.combine",use:"scored",outcome:"correct",observed:true,independent:true}],exclusionReasons:[],
  });
  it("uses verified numerical variation without inventing a graph and still requires a later independent task",()=>{
    const history=[response(1,0,hash("2+1")),response(2,1,hash("1+3")),response(3,25,hash("3+2"))];
    expect(evaluateKnowledgeHistory(numeric,history)).toMatchObject({status:"mastered",independentSuccesses:3,standardVersion:"test.numeric.v1"});
    expect(evaluateKnowledgeHistory(numeric,history).summary).toContain("不同任务");
    expect(evaluateKnowledgeHistory(numeric,history.map(item=>({...item,variationFingerprint:null})))).toMatchObject({status:"needs_practice"});
    expect(evaluateKnowledgeHistory(numeric,history.map(item=>({...item,variationFingerprint:hash("same-math")})))).toMatchObject({status:"needs_practice"});
    expect(evaluateKnowledgeHistory(numeric,[...history.slice(0,2),response(3,23,hash("3+2"))]).status).toBe("needs_practice");
    // Explicitly unknown semantic variation must not borrow a decorative graph hash.
    expect(evaluateKnowledgeHistory(numeric,history.map(item=>({...item,variationFingerprint:null,graphFingerprint:hash(item.attemptId)}))).reasonCodes).toContain("variation_unverified");
  });
  it("does not turn unsupported or ungraded responses into correct or incorrect observations",()=>{
    const item=response(1,0,null);item.observations[0]={criterionId:"numeric.combine",use:"ungraded",outcome:"ungraded",observed:false,independent:false};item.exclusionReasons=["unscored"];
    expect(evaluateKnowledgeHistory(numeric,[item])).toMatchObject({status:"unknown",observedAttempts:0,independentAttempts:0,independentSuccesses:0});
  });
  it("keeps each registered market objective's unverified targets even after many correct tasks",()=>{
    for(const objective of CURRICULUM_KNOWLEDGE_OBJECTIVES){
      const criteria=objective.criteria.filter(criterion=>criterion.assessmentCoverage==='available');
      const history=[0,1,25,50].map((hours,index)=>({...response(index+1,hours,hash(`variant-${index}`)),
        expectedScoredCriteria:criteria.map(c=>c.id),observations:criteria.map(c=>({criterionId:c.id,use:'scored' as const,outcome:'correct' as const,observed:true,independent:true}))}));
      const entry=evaluateKnowledgeHistory(objective,history);
      expect(entry.status).toBe('needs_practice');expect(entry.reasonCodes).toContain('assessment_gap');
      expect(entry.independentSuccesses).toBe(4);expect(entry.standardVersion).toBe('ks-004.curriculum.v1');
      expect(entry.criteria.filter(c=>c.assessmentCoverage==='not_assessed').every(c=>c.status==='unobserved')).toBe(true);
    }
    // The existing production aggregator remains strictly the two original standards.
    expect(aggregateKnowledgeEvidence([]).map(entry=>entry.standardVersion)).toEqual(['ks-001.segment.v1','ks-001.segment.v1']);
  });
});
