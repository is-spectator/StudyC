/** TC-001 contracts only. These references do not create courses or evidence. */
export const SEGMENT_COUNTING_UNIT = "segment_counting.v1" as const;
export const SEGMENT_COUNTING_CAPABILITIES = [
  { id: "C1", label: "线段与端点" },
  { id: "C2", label: "有序枚举" },
  { id: "C3", label: "避免重复" },
  { id: "C4", label: "加法汇总" },
  { id: "C5", label: "新图迁移" },
] as const;
export type TeachingCapabilityId =
  (typeof SEGMENT_COUNTING_CAPABILITIES)[number]["id"];
export type TeachingUnitId = typeof SEGMENT_COUNTING_UNIT;
export interface TeachingVersionRef {
  id: string;
  version: number;
}
/** Future evidence must identify its learner, unit and immutable content versions. */
export interface TeachingEvidenceRef {
  id: string;
  learnerId: string;
  unit: TeachingUnitId;
  capabilities: TeachingCapabilityId[];
  course: TeachingVersionRef;
  question: TeachingVersionRef;
}
export interface UnobservedTeachingSkill {
  id: TeachingCapabilityId;
  unit: TeachingUnitId;
  label: string;
  status: "unobserved";
  evidenceCount: 0;
}
export function unobservedTeachingSkills(): UnobservedTeachingSkill[] {
  return SEGMENT_COUNTING_CAPABILITIES.map((capability) => ({
    ...capability,
    unit: SEGMENT_COUNTING_UNIT,
    status: "unobserved",
    evidenceCount: 0,
  }));
}
