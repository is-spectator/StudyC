import type { SegmentGraph } from "./segment-counting.js";

export type CourseStepKind = "diagnostic" | "teaching" | "practice" | "assessment" | "reflection" | "review";
export type CourseStepUsage = "core" | "support" | "alternative" | "followup";
export interface StudentStepView {
  id: string;
  questionId: string;
  title: string;
  kind: CourseStepKind;
  graph: SegmentGraph | null;
  prompt: string;
  scaffold: { type: "group_table"; startLabels: string[] } | null;
  usesPreviousGraph: boolean;
}
export interface ParentCourseStep {
  id: string;
  title: string;
  kind: CourseStepKind;
  questionId: string;
  usage: CourseStepUsage;
  contextQuestionIds: string[];
  graph: SegmentGraph | null;
  scaffold: StudentStepView["scaffold"];
  usesPreviousGraph: boolean;
  childPrompt: string;
  parentScript: string;
  reason: string;
}
export interface CoursePreview {
  goal: string;
  prerequisites: string[];
  estimatedMinutes: number;
  adultSupport: string[];
  adaptationNote: string;
  recommendedQuestionIds: string[];
  steps: ParentCourseStep[];
}
export interface CourseSummary {
  id: string;
  version: number;
  learnerId: string;
  learnerCardVersion: number;
  title: string;
  templateId: "segment-counting-v1";
  sourceKind: "reviewed_template";
  status: "draft" | "confirmed";
  createdAt: string;
  confirmedAt: string | null;
}
export interface ParentCourseView extends CourseSummary { preview: CoursePreview }
