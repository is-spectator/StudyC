import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { assessLessonAnswer } from "../src/teaching/lesson-assessment.js";
import { EMPTY_LESSON_DRAFT, type LessonChecks } from "../src/teaching/lesson-session-contracts.js";
import { createSegmentLessonPack, type SegmentQuestionId } from "../src/teaching/segment-lesson-pack.js";
import { reviewedSegmentCourse } from "../src/teaching/segment-course-template.js";
import { enumerateSegments } from "../src/teaching/segment-counting.js";
import {
  SEGMENT_KNOWLEDGE_IDS, SEGMENT_KNOWLEDGE_OBJECTIVES, SEGMENT_KNOWLEDGE_STANDARD_VERSION,
  SEGMENT_QUESTION_EVIDENCE, knowledgeObjective, unassessedRequiredCriteria, type SegmentCheck,
} from "../src/teaching/knowledge-objectives.js";
import { classifyKnowledgeEvidence, knowledgeEvidenceSchema, segmentCheckOutcome } from "../src/teaching/knowledge-evidence.js";

const userId = "10000000-0000-4000-8000-000000000001";
const learnerId = "20000000-0000-4000-8000-000000000001";
const independentHelp = {
  adultHelp: "none", acknowledgedLevel: "I", pendingDelivery: false,
  priorQuestionSeen: false, priorGraphSeen: false, priorExposureLevel: "none", independence: "I",
};
function observation(questionId: SegmentQuestionId = "D03", check: SegmentCheck = "coverage", checks: LessonChecks = { coverage: "complete", validity: "valid", deduplication: "unique" }) {
  const question = SEGMENT_QUESTION_EVIDENCE[questionId], target = question.checks[check]!;
  const template = reviewedSegmentCourse();
  const graph = template.questions.find(q => q.student.questionId === questionId)!.student.graph
    ?? (question.contextQuestionIds.length ? template.questions.find(q => q.student.questionId === question.contextQuestionIds[0])!.student.graph : null);
  const fixtureResponse = { ...structuredClone(EMPTY_LESSON_DRAFT), pairs: graph && ["enumeration", "grouping"].includes(question.responseKind) ? enumerateSegments(graph) : [] };
  return {
    schemaVersion: 1, standardVersion: SEGMENT_KNOWLEDGE_STANDARD_VERSION, userId, learnerId,
    knowledgeId: target.knowledgeId, criterionId: target.criterionId, check, checks, grader: "segment-rules.v1", quality: "valid",
    source: {
      kind: "segment_lesson_attempt", attemptId: "30000000-0000-4000-8000-000000000001", attemptNumber: 1,
      sessionId: "40000000-0000-4000-8000-000000000001", courseId: "50000000-0000-4000-8000-000000000001", courseVersion: 1,
      questionId, questionVersion: 1, contextQuestionId: question.contextQuestionIds[0] ?? null,
      courseContentSha256: "a".repeat(64), questionFingerprint: "b".repeat(64), graphFingerprint: question.responseKind === "sum_check" ? null : "c".repeat(64),
      submittedPairCount: fixtureResponse.pairs.length,
      submittedAt: "2026-12-04T08:00:00.000Z",
    }, help: { ...independentHelp },
  };
}

describe("KS-001 versioned knowledge objectives and question mapping", () => {
  it("targets exactly two real leaf IDs without expanding C3 or C5 into broader skills", () => {
    const tree = JSON.parse(readFileSync(new URL("../../src/slim/knowledge/primary-math.json", import.meta.url), "utf8"));
    const leaves = new Map<string, string>();
    const walk = (node: {id:string;label:string;children?:typeof node[]}) => node.children ? node.children.forEach(walk) : leaves.set(node.id,node.label);
    tree.topics.forEach(walk);
    expect(SEGMENT_KNOWLEDGE_OBJECTIVES.map(x => x.knowledgeId)).toEqual([...SEGMENT_KNOWLEDGE_IDS]);
    for (const objective of SEGMENT_KNOWLEDGE_OBJECTIVES) expect(leaves.get(objective.knowledgeId)).toBe(objective.title);
    const mappings = Object.values(SEGMENT_QUESTION_EVIDENCE).flatMap(q => Object.values(q.checks));
    expect(new Set(mappings.flatMap(x => x!.knowledgeId ? [x!.knowledgeId] : []))).toEqual(new Set(SEGMENT_KNOWLEDGE_IDS));
    expect(mappings.some(x => String(x!.criterionId).includes("C5"))).toBe(false);
    expect(knowledgeObjective("math-3a-u09-02")).toBeNull();
  });

  it("accounts for every check actually emitted by each of the 16 reviewed questions", () => {
    const course = reviewedSegmentCourse(), pack = createSegmentLessonPack();
    expect(Object.keys(SEGMENT_QUESTION_EVIDENCE)).toEqual(course.questions.map(q => q.student.questionId));
    for (const q of course.questions) {
      const id = q.student.questionId as SegmentQuestionId, mapping = SEGMENT_QUESTION_EVIDENCE[id];
      const graph = q.student.graph ?? (q.student.usesPreviousGraph ? course.questions.find(x => x.student.questionId === "I01")!.student.graph : null);
      const result = assessLessonAnswer(id, pack[id].responseKind, graph, structuredClone(EMPTY_LESSON_DRAFT));
      expect(mapping.responseKind, id).toBe(pack[id].responseKind);
      expect(Object.keys(mapping.checks).sort(), id).toEqual(Object.keys(result.checks).sort());
      for (const value of Object.values(mapping.checks)) {
        expect(value!.scope.length).toBeGreaterThan(0);
        if (value!.use === "excluded") expect(value!.criterionId).toBeNull();
        else expect(knowledgeObjective(value!.knowledgeId!)!.criteria.some(c => c.id === value!.criterionId)).toBe(true);
      }
    }
  });

  it("keeps unassessed concept and method targets visible instead of claiming full coverage", () => {
    expect(unassessedRequiredCriteria("math-2a-u01-04").map(c => c.id)).toEqual(["segment.straight_finite", "segment.distinguish_lines"]);
    expect(unassessedRequiredCriteria("studyc-count-segments").map(c => c.id)).toEqual(["enumeration.method"]);
    expect(SEGMENT_QUESTION_EVIDENCE.D02.checks.endpoints!.criterionId).toBe("segment.endpoints");
    expect(SEGMENT_QUESTION_EVIDENCE.D02.checks.between!.criterionId).toBe("segment.interior");
    expect(SEGMENT_QUESTION_EVIDENCE.G02.checks.groups!.criterionId).toBe("enumeration.group_counts");
  });

  it("uses shared families and actual context so label changes and reflection cannot create new task families", () => {
    expect(SEGMENT_QUESTION_EVIDENCE.D01.taskFamilyId).toBe(SEGMENT_QUESTION_EVIDENCE.R01.taskFamilyId);
    expect(SEGMENT_QUESTION_EVIDENCE.I01.taskFamilyId).toBe(SEGMENT_QUESTION_EVIDENCE.I02.taskFamilyId);
    expect(SEGMENT_QUESTION_EVIDENCE.I03.isNewTaskCandidate).toBe(false);
    expect(SEGMENT_QUESTION_EVIDENCE.I04.isNewTaskCandidate).toBe(false);
    const input = observation("I04", "groups", { groups: "correct" }); input.source.contextQuestionId = "I02";
    expect(classifyKnowledgeEvidence(input)).toMatchObject({ taskBasisQuestionId: "I02", independent: false, helpLevel: "P" });
    expect(SEGMENT_QUESTION_EVIDENCE.R01.followupCandidate).toBe(true);
  });
});

describe("KS-001 single observation eligibility (no mastery aggregation)", () => {
  it("allows access-only assistance but not mathematical hints, answers or unknown help to qualify as independent", () => {
    const base = observation();
    expect(classifyKnowledgeEvidence(base)).toMatchObject({ outcome: "correct", observed: true, independent: true, helpLevel: "I" });
    expect(classifyKnowledgeEvidence({ ...base, help: { ...base.help, adultHelp: "access_only" } }).independent).toBe(true);
    for (const patch of [{adultHelp:"math_hint"},{adultHelp:"answer"},{adultHelp:"unknown"},{acknowledgedLevel:"P"},{pendingDelivery:true},{independence:"unknown"},{priorExposureLevel:"E"}]) {
      expect(classifyKnowledgeEvidence({ ...base, help: { ...base.help, ...patch } }).independent).toBe(false);
    }
    expect(classifyKnowledgeEvidence({ ...base, help: { ...base.help, adultHelp: "unknown", acknowledgedLevel: "P" } }).helpLevel).toBe("unknown");
  });

  it("retains first versus retry and prior exposure without allowing a clean final answer to erase help", () => {
    const base = observation();
    expect(classifyKnowledgeEvidence({...base,source:{...base.source,attemptNumber:2}})).toMatchObject({ observed:true,independent:false,reasons:["repeated_attempt"] });
    for (const patch of [{priorQuestionSeen:true},{priorGraphSeen:true},{priorExposureLevel:"seen"}]) {
      expect(classifyKnowledgeEvidence({...base,help:{...base.help,...patch}}).reasons).toContain("prior_exposure");
    }
    expect(classifyKnowledgeEvidence(observation("G04", "total", {total:"correct"}))).toMatchObject({outcome:"correct",independent:false,helpLevel:"E"});
    expect(classifyKnowledgeEvidence(observation("G01", "endpoints", {endpoints:"correct"})).independent).toBe(false);
  });

  it("does not turn missing observations, ungraded explanations or uncertain recognition into correct independent evidence", () => {
    expect(classifyKnowledgeEvidence(observation("D03", "coverage", {coverage:"unobserved"}))).toMatchObject({outcome:"unobserved",observed:false,independent:false});
    expect(classifyKnowledgeEvidence(observation("I03", "explanation", {explanation:"recorded"}))).toMatchObject({outcome:"ungraded",observed:false,independent:false});
    expect(classifyKnowledgeEvidence(observation("I03", "explanation", {explanation:"unobserved"}))).toMatchObject({outcome:"unobserved",observed:false,independent:false});
    for (const quality of ["invalid_input","recognition_uncertain","grading_uncertain"]) {
      expect(classifyKnowledgeEvidence({...observation(),quality})).toMatchObject({observed:false,independent:false});
    }
    expect(segmentCheckOutcome("G05", "explanation", {explanation:"recorded"})).toBe("ungraded");
  });

  it("keeps a correct total or sum separate from enumeration and ordered method", () => {
    const course=reviewedSegmentCourse(), q=course.questions.find(x=>x.student.questionId==="G04")!;
    const result=assessLessonAnswer("G04","grouping",q.student.graph,{...structuredClone(EMPTY_LESSON_DRAFT),total:55});
    expect(result.checks).toMatchObject({coverage:"unobserved",deduplication:"unobserved",validity:"unobserved",groups:"unobserved",total:"correct",addition:"unobserved"});
    expect(SEGMENT_QUESTION_EVIDENCE.G05.checks.total!.criterionId).toBe("enumeration.addition");
    expect(knowledgeObjective("studyc-count-segments")!.criteria.find(c=>c.id==="enumeration.addition")!.required).toBe(false);
    expect(segmentCheckOutcome("G04","coverage",result.checks)).toBe("unobserved");
  });

  it("does not count one unique pair as complete deduplication and preserves enumeration when arithmetic is wrong", () => {
    expect(classifyKnowledgeEvidence(observation("D03","deduplication",{coverage:"incomplete",validity:"valid",deduplication:"unique"}))).toMatchObject({observed:false,outcome:"unobserved"});
    expect(classifyKnowledgeEvidence(observation("D03","deduplication",{coverage:"incomplete",validity:"valid",deduplication:"repeated"}))).toMatchObject({observed:true,outcome:"incorrect"});
    const q=reviewedSegmentCourse().questions.find(x=>x.student.questionId==="D03")!;
    const {checks}=assessLessonAnswer("D03","enumeration",q.student.graph,{...structuredClone(EMPTY_LESSON_DRAFT),pairs:enumerateSegments(q.student.graph!),groupCounts:[{startId:"K",count:3},{startId:"L",count:2},{startId:"M",count:1}],total:7});
    expect(segmentCheckOutcome("D03","coverage",checks)).toBe("correct");
    expect(segmentCheckOutcome("D03","deduplication",checks)).toBe("correct");
    expect(segmentCheckOutcome("D03","addition",checks)).toBe("incorrect");
  });

  it("does not treat an emptied selection as valid-pair evidence, while retaining a nonempty partial selection", () => {
    const graph = reviewedSegmentCourse().questions.find(q => q.student.questionId === "D03")!.student.graph!;
    const withdrawn = { ...structuredClone(EMPTY_LESSON_DRAFT), pairs: [], pairEvents: [
      {kind:"add" as const,from:"K",to:"L"}, {kind:"remove" as const,from:"K",to:"L"},
    ] };
    const {checks} = assessLessonAnswer("D03","enumeration",graph,withdrawn);
    expect(checks).toMatchObject({coverage:"incomplete",validity:"valid",deduplication:"unique"});
    const empty = observation("D03","validity",checks);
    empty.source.submittedPairCount = withdrawn.pairs.length;
    expect(classifyKnowledgeEvidence(empty)).toMatchObject({outcome:"unobserved",observed:false,independent:false});
    expect(segmentCheckOutcome("D03","validity",checks)).toBe("unobserved");
    expect(classifyKnowledgeEvidence({...empty,source:{...empty.source,submittedPairCount:undefined}})).toMatchObject({outcome:"unobserved",observed:false,independent:false});
    expect(classifyKnowledgeEvidence({...empty,source:{...empty.source,submittedPairCount:null}})).toMatchObject({outcome:"unobserved",observed:false,independent:false});
    const partial = {...structuredClone(EMPTY_LESSON_DRAFT),pairs:[{from:"K",to:"L"}]};
    const partialChecks = assessLessonAnswer("D03","enumeration",graph,partial).checks;
    const nonempty = observation("D03","validity",partialChecks);
    nonempty.source.submittedPairCount = partial.pairs.length;
    expect(classifyKnowledgeEvidence(nonempty)).toMatchObject({outcome:"correct",observed:true,independent:true});
    expect(segmentCheckOutcome("D03","coverage",partialChecks)).toBe("incorrect");
    expect(segmentCheckOutcome("D03","deduplication",partialChecks)).toBe("unobserved");
  });

  it("requires a stable learner, original source versions and exact knowledge/check attribution", () => {
    const base=observation();
    const invalid=[
      {...base,learnerId:null}, {...base,knowledgeId:"math-3a-u09-02"}, {...base,criterionId:"segment.endpoints"},
      {...base,source:{...base.source,kind:"parent_mark"}}, {...base,source:{...base.source,questionVersion:2}},
      {...base,source:{...base.source,graphFingerprint:null}}, {...base,source:{...base.source,attemptNumber:0}},
      {...base,source:{...base.source,contextQuestionId:"I01"}}, {...base,source:{...base.source,courseContentSha256:"bad"}},
      {...base,source:{...base.source,submittedAt:"not-a-date"}}, {...base,checks:{coverage:"complete",sameSegment:"correct"}},
      ...[-1,0.5,301].map(submittedPairCount=>({...base,source:{...base.source,submittedPairCount}})),
      {...base,check:"explanation",checks:{explanation:"correct"}}, {...base,status:"mastered"},
      {...observation("I03","explanation",{explanation:"recorded"}),source:{...observation("I03","explanation",{explanation:"recorded"}).source,contextQuestionId:null}},
    ];
    for(const value of invalid) expect(knowledgeEvidenceSchema.safeParse(value).success).toBe(false);
    expect(knowledgeEvidenceSchema.parse(base)).toEqual(base);
  });
});
