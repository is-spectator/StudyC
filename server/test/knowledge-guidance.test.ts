import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { buildKnowledgeGuidance, knowledgeGuidanceSchema, type KnowledgeGuidanceInput } from "../src/teaching/knowledge-guidance.js";
import { aggregateKnowledgeEvidence } from "../src/teaching/knowledge-state.js";
import { knowledgeEvidenceSchema, type KnowledgeEvidence } from "../src/teaching/knowledge-evidence.js";
import { SEGMENT_QUESTION_EVIDENCE, SEGMENT_KNOWLEDGE_STANDARD_VERSION, type SegmentCheck } from "../src/teaching/knowledge-objectives.js";
import { reviewedSegmentCourse, studentStep } from "../src/teaching/segment-course-template.js";
import { createSegmentLessonPack, type QID } from "../src/teaching/segment-lesson-pack.js";
import { assessLessonAnswer } from "../src/teaching/lesson-assessment.js";
import { enumerateSegments } from "../src/teaching/segment-counting.js";
import { EMPTY_LESSON_DRAFT, type LessonDraft } from "../src/teaching/lesson-session-contracts.js";

const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12,"0")}`;
const time = (hour: number) => new Date(Date.parse("2026-12-04T00:00:00.000Z") + hour * 3600000).toISOString();
const template = reviewedSegmentCourse();
const concept = "math-2a-u01-04", enumeration = "studyc-count-segments";
const graph = (id: QID) => studentStep(template,id)!.graph;
const geometry = (id: QID) => graph(id) ? hash({orientation:graph(id)!.orientation,offsets:graph(id)!.positions.map(p=>p.offset)}) : null;
const independent: KnowledgeEvidence["help"] = {adultHelp:"none",acknowledgedLevel:"I",pendingDelivery:false,priorQuestionSeen:false,priorGraphSeen:false,priorExposureLevel:"none",independence:"I"};
function observed(id: QID, fields: Partial<LessonDraft>, n=1, help: Partial<KnowledgeEvidence["help"]> = {}): KnowledgeEvidence[] {
  const response = {...structuredClone(EMPTY_LESSON_DRAFT),adultHelp:"none" as const,...fields};
  const checks = assessLessonAnswer(id,createSegmentLessonPack()[id].responseKind,graph(id),response).checks;
  return Object.keys(checks).flatMap(key => {
    const check=key as SegmentCheck,target=SEGMENT_QUESTION_EVIDENCE[id].checks[check];
    if(!target||target.use==="excluded")return[];
    return [knowledgeEvidenceSchema.parse({schemaVersion:1,standardVersion:SEGMENT_KNOWLEDGE_STANDARD_VERSION,userId:uuid(1000),learnerId:uuid(1001),knowledgeId:target.knowledgeId,criterionId:target.criterionId,
      source:{kind:"segment_lesson_attempt",attemptId:uuid(n),attemptNumber:1,sessionId:uuid(2000+n),courseId:uuid(3000),courseVersion:1,questionId:id,questionVersion:1,contextQuestionId:null,
        courseContentSha256:hash("reviewed course"),questionFingerprint:hash(id),graphFingerprint:geometry(id),submittedPairCount:response.pairs.length,submittedAt:time(n)},check,checks,grader:"segment-rules.v1",quality:"valid",help:{...independent,...help}})];
  });
}
const full = (id: QID,n=1,help:Partial<KnowledgeEvidence["help"]>={}) => observed(id,{pairs:enumerateSegments(graph(id)!)},n,help);
function input(rows:KnowledgeEvidence[]=[],options:Partial<KnowledgeGuidanceInput>={}):KnowledgeGuidanceInput {
  const seen = new Set(rows.flatMap(row=>row.source.graphFingerprint?[row.source.graphFingerprint]:[]));
  return {entries:aggregateKnowledgeEvidence(rows),sourceDigest:hash(rows),now:time(4),exposure:Object.fromEntries(Object.keys(SEGMENT_QUESTION_EVIDENCE).map(key=>{
    const id=key as QID;return[id,geometry(id)&&seen.has(geometry(id)!)?"seen":"unseen"];
  })) as KnowledgeGuidanceInput["exposure"],...options};
}
const guidance = (rows:KnowledgeEvidence[]=[],options:Partial<KnowledgeGuidanceInput>={}) => buildKnowledgeGuidance(input(rows,options));

describe("KS-003 evidence-driven bounded teaching and follow-up recipes",()=>{
  it("observes unknown knowledge without diagnosing inability or defaulting to a full lecture",()=>{
    const plan=guidance();
    expect(plan).toMatchObject({mode:"observe",focusKnowledgeId:concept,preservedTargets:[]});
    expect(plan.candidates).toHaveLength(1);
    expect(plan.candidates[0]).toMatchObject({kind:"diagnostic",questionIds:["D02"],freshness:"fresh",notBefore:null});
    expect(plan.reason).toContain("暂不预判需要补课");
    expect(plan.candidates[0]!.limitation).toContain("题库尚未验证");
  });

  it("uses actual concept difficulty for a short scaffold and preserves independently correct middle-position evidence",()=>{
    const rows=observed("D02",{endpointIds:["E","F"],betweenIds:["F"]});
    const plan=guidance(rows);
    expect(plan).toMatchObject({mode:"scaffold",focusKnowledgeId:concept});
    expect(plan.preservedTargets).toEqual(["区分端点与中间标记"]);
    expect(plan.candidates[0]!.questionIds).toEqual(["G01","D02"]);
    expect(plan.candidates[0]!.freshness).toBe("seen");
    expect(plan.focusCriterionIds).toContain("segment.endpoints");
    expect(plan.focusCriterionIds).not.toContain("segment.interior");
  });

  it("requests an independent observation after assisted success instead of inventing a duplicate misconception",()=>{
    const plan=guidance(full("G03",1,{adultHelp:"math_hint",independence:"P"}),{currentQuestionId:"G03"});
    expect(plan.mode).toBe("observe");
    expect(plan.candidates[0]!.questionIds).not.toContain("D04");
    expect(plan.candidates[0]!.questionIds).not.toContain("G02");
    expect(plan.candidates[0]!.freshness).toBe("fresh");
  });

  it("preserves the current concept scope but distinguishes exhausted observation from a fresh independent probe",()=>{
    const plan=guidance(observed("D02",{endpointIds:["E","G"],betweenIds:["F"]},1,{independence:"P",adultHelp:"math_hint"}),{currentQuestionId:"D02"});
    expect(plan.mode).toBe("coverage_gap");
    expect(plan.candidates[0]!.questionIds).toEqual(["D02"]);
    expect(plan.candidates[0]).toMatchObject({kind:"practice",freshness:"seen"});
    expect(plan.reason).toContain("新独立验证需要补充经过审核的题目");
  });

  it("does not let exhausted helped concept observations starve a fresh enumeration probe",()=>{
    const rows=observed("D02",{endpointIds:["E","G"],betweenIds:["F"]},1,{independence:"P",adultHelp:"math_hint"});
    const plan=guidance(rows);
    expect(plan).toMatchObject({mode:"observe",focusKnowledgeId:enumeration});
    expect(plan.candidates[0]).toMatchObject({kind:"diagnostic",questionIds:["D01"],freshness:"fresh"});
    expect(plan.states.find(state=>state.knowledgeId===concept)!.criteria.filter(item=>item.required).every(item=>item.status!=="demonstrated")).toBe(true);
  });

  it("allows the next fresh stability check before repeating a concept graph already exposed in a different task",()=>{
    const plan=guidance(full("D03"));
    expect(plan).toMatchObject({mode:"extend",focusKnowledgeId:enumeration});
    expect(plan.candidates[0]!.questionIds).toEqual(["D01"]);
    expect(plan.states.find(state=>state.knowledgeId===concept)!.status).toBe("unknown");
  });

  it("keeps a due fresh review reachable after small probes are exhausted despite incomplete concept observations",()=>{
    const base=input(full("G03"),{lastCoreObservationAt:{[enumeration]:time(1)},now:time(30)});
    for(const id of ["D01","D02","D03","G03","G06","I01","I02"] as QID[])base.exposure[id]="seen";
    const plan=buildKnowledgeGuidance(base);
    expect(plan).toMatchObject({mode:"review",focusKnowledgeId:enumeration});
    expect(plan.candidates[0]).toMatchObject({kind:"review",questionIds:["R02"]});
  });

  it("responds to incomplete enumeration without inferring a concept failure",()=>{
    const plan=guidance(observed("D01",{pairs:[{from:"A",to:"B"}]}),{currentQuestionId:"D01"});
    expect(plan).toMatchObject({mode:"scaffold",focusKnowledgeId:enumeration});
    expect(plan.candidates[0]!.questionIds).toEqual(["G02","G03"]);
    expect(plan.reason).toContain("不能仅凭漏数推断端点概念错误");
    expect(plan.preservedTargets).toContain("选择有效的两个端点");
  });

  it("separates duplicate difficulty and avoids a follow-on graph exposed by the recipe itself",()=>{
    const pairs=enumerateSegments(graph("G03")!);pairs.push(pairs[0]!);
    const plan=guidance(observed("G03",{pairs}),{currentQuestionId:"G03"});
    expect(plan.mode).toBe("scaffold");
    expect(plan.candidates[0]!.questionIds).toEqual(["D04","D03"]);
    expect(plan.candidates[0]!.questionIds).not.toContain("D01");
  });

  it("support-only totals keep unknown core targets and cause observation rather than invented reteaching",()=>{
    const plan=guidance(observed("G05",{total:54}),{currentQuestionId:"G05",lastCoreObservationAt:{}});
    expect(plan.mode).toBe("observe");
    expect(plan.states.find(state=>state.knowledgeId===enumeration)!.status).toBe("unknown");
    expect(plan.candidates.every(candidate=>candidate.kind!=="review")).toBe(true);
    expect(plan.candidates[0]!.questionIds).not.toContain("G02");
  });

  it("keeps demonstrated targets despite overall needs_practice due to the assessment gap",()=>{
    const plan=guidance(full("G03"),{currentQuestionId:"G03"});
    expect(plan).toMatchObject({mode:"extend",focusKnowledgeId:enumeration});
    expect(plan.states.find(state=>state.knowledgeId===enumeration)!.status).toBe("needs_practice");
    expect(plan.preservedTargets).toEqual(["选择有效的两个端点","找全不同线段","不重复计算"]);
    expect(plan.focusCriterionIds).toEqual(["enumeration.method"]);
    expect(plan.candidates.every(candidate=>!candidate.questionIds.includes("G02"))).toBe(true);
    expect(plan.candidates[0]!.limitation).toContain("说明或操作展示计数顺序");
  });

  it("does not try to fill missing line-type coverage by endlessly reteaching endpoints",()=>{
    const plan=guidance(observed("D02",{endpointIds:["E","G"],betweenIds:["F"]}),{currentQuestionId:"D02"});
    expect(plan.mode).toBe("coverage_gap");
    expect(plan.preservedTargets).toHaveLength(2);
    expect(plan.candidates[0]).toMatchObject({kind:"practice",questionIds:["D02"],freshness:"seen"});
    expect(plan.reason).toContain("重复端点题不能补齐验证");
    expect(plan.candidates[0]!.limitation).toContain("不负责验证");
  });

  it("preserves complete enumeration while offering a separate scoped arithmetic check",()=>{
    const plan=guidance(observed("G03",{pairs:enumerateSegments(graph("G03")!),total:11}),{currentQuestionId:"G03",lastCoreObservationAt:{[enumeration]:time(1)}});
    expect(plan.mode).toBe("extend");
    expect(plan.preservedTargets).toHaveLength(3);
    expect(plan.candidates.map(candidate=>candidate.kind)).toEqual(["practice","practice","review"]);
    expect(plan.candidates[0]!.questionIds).toEqual(["G05"]);
    expect(plan.candidates[0]!.limitation).toContain("错误和式来自题干");
  });

  it("anchors review to a trusted core timestamp, never now+24h or a later support-only answer",()=>{
    const rows=[...full("G03"),...observed("G05",{total:55},3)];
    const options={currentQuestionId:"G03" as const,lastCoreObservationAt:{[enumeration]:time(1)}};
    const first=guidance(rows,{...options,now:time(4)}),later=guidance(rows,{...options,now:time(8)});
    const review=first.candidates.find(candidate=>candidate.kind==="review")!;
    expect(review).toMatchObject({questionIds:["R02"],notBefore:time(25),freshness:"fresh"});
    expect(later.candidates.find(candidate=>candidate.kind==="review")!.notBefore).toBe(time(25));
    const due=guidance(rows,{...options,now:time(25)});
    expect(due.mode).toBe("review");
    expect(due.candidates[0]).toMatchObject({kind:"review",questionIds:["R02"],notBefore:time(25)});
    expect(due.reason).toContain("间隔复查时间已到");
  });

  it("does not invent a review date if no core observation timestamp is available",()=>{
    const plan=guidance(full("G03"),{currentQuestionId:"G03"});
    expect(plan.candidates.every(candidate=>candidate.notBefore===null)).toBe(true);
  });

  it("uses the larger review only when the smaller graph is already seen and explains its extra burden",()=>{
    const base=input(full("G03"),{currentQuestionId:"G03",lastCoreObservationAt:{[enumeration]:time(1)}});
    base.exposure.R02="seen";
    const review=buildKnowledgeGuidance(base).candidates.find(candidate=>candidate.kind==="review")!;
    expect(review).toMatchObject({questionIds:["R01"],freshness:"fresh",estimatedMinutes:10});
    expect(review.limitation).toContain("七个位置，负担更大");
  });

  it("keeps only honest rehearsal when all graph shapes are already exposed",()=>{
    const base=input(full("G03"),{currentQuestionId:"G03",lastCoreObservationAt:{[enumeration]:time(1)},now:time(48)});
    for(const id of Object.keys(base.exposure) as QID[])base.exposure[id]="seen";
    const plan=buildKnowledgeGuidance(base);
    expect(plan.mode).toBe("coverage_gap");
    expect(plan.candidates).toHaveLength(1);
    expect(plan.candidates[0]).toMatchObject({kind:"practice",freshness:"seen",notBefore:null});
    expect(plan.candidates[0]!.limitation).toContain("不增加独立新任务次数");
  });

  it("honors current-step knowledge scope without fabricating cross-point weakness",()=>{
    const rows=[...observed("D02",{endpointIds:["E","F"]}),...full("G03",2)];
    expect(guidance(rows).focusKnowledgeId).toBe(concept);
    const duringEnumeration=guidance(rows,{currentQuestionId:"G03"});
    expect(duringEnumeration.focusKnowledgeId).toBe(enumeration);
    expect(duringEnumeration.mode).toBe("extend");
  });

  it("retains mastery while scheduling verification for a synthetic complete future standard",()=>{
    // Production KS-001 cannot yield full mastery. This fixture exercises the
    // planner branch only; it does not add missing production question coverage.
    const base=input(full("G03"),{currentQuestionId:"G03",lastCoreObservationAt:{[enumeration]:time(1)},now:time(30)});
    const state=base.entries.find(item=>item.knowledgeId===enumeration)!;
    state.status="mastered";state.reviewNeeded=true;
    state.observedAttempts=4;state.independentAttempts=4;state.independentSuccesses=3;
    for(const criterion of state.criteria.filter(item=>item.required))Object.assign(criterion,{assessmentCoverage:"available",status:"demonstrated",independentSuccesses:3});
    const plan=buildKnowledgeGuidance(base);
    expect(plan.mode).toBe("review");expect(plan.states.find(item=>item.knowledgeId===enumeration)!.status).toBe("mastered");
    expect(plan.candidates[0]!.questionIds).toEqual(["R02"]);
    base.exposure.R01="seen";base.exposure.R02="seen";
    const exhausted=buildKnowledgeGuidance(base);
    expect(exhausted).toMatchObject({mode:"coverage_gap"});
    expect(exhausted.candidates[0]).toMatchObject({kind:"practice",freshness:"seen"});
    expect(exhausted.states.find(item=>item.knowledgeId===enumeration)!.reviewNeeded).toBe(true);
  });

  it("produces stable bounded recipes without mutating source states or exposing future answers",()=>{
    const base=input(full("G03"),{currentQuestionId:"G03",lastCoreObservationAt:{[enumeration]:time(1)}}),saved=structuredClone(base);
    const first=buildKnowledgeGuidance(base),second=buildKnowledgeGuidance(base);
    expect(first).toEqual(second);expect(base).toEqual(saved);
    expect(buildKnowledgeGuidance({...base,entries:[...base.entries].reverse()})).toEqual(first);
    expect(first.candidates.length).toBeLessThanOrEqual(3);
    for(const candidate of first.candidates)expect(candidate.questionIds.length).toBeLessThanOrEqual(3);
    expect(JSON.stringify(first.candidates)).not.toMatch(/expected|answer|groupCounts|合计15|21条|55/);
  });

  it("rejects missing scopes, extra write fields, fabricated candidate ownership and invalid dates",()=>{
    const base=input(),plan=buildKnowledgeGuidance(base);
    expect(()=>buildKnowledgeGuidance({...base,entries:[base.entries[0]!,base.entries[0]!]})).toThrow();
    expect(()=>buildKnowledgeGuidance({...base,sourceDigest:"invalid"})).toThrow();
    expect(()=>buildKnowledgeGuidance({...base,lastCoreObservationAt:{[enumeration]:time(9)}})).toThrow();
    expect(()=>knowledgeGuidanceSchema.parse({...plan,setStatus:"mastered"})).toThrow();
    expect(()=>knowledgeGuidanceSchema.parse({...plan,candidates:[{...plan.candidates[0],knowledgeId:enumeration}]})).toThrow();
    expect(()=>knowledgeGuidanceSchema.parse({...plan,candidates:[{...plan.candidates[0],questionIds:["invented"]}]})).toThrow();
  });
});
