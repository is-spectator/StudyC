import type { SegmentGraph } from "./segment-counting.js";
import type { AdaptivePlan } from "./adaptive-segment-course.js";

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
  presentation?: {
    instructionChunks: string[];
    expressionPreference: "point" | "written";
    readingSupport: "self_read" | "adult_read" | "unknown";
    density: "one_action" | "compact";
    notice: string;
  };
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
  adaptivePlan?: AdaptivePlan;
  goal: string;
  prerequisites: string[];
  estimatedMinutes: number;
  adultSupport: string[];
  adaptationNote: string;
  recommendedQuestionIds: string[];
  steps: ParentCourseStep[];
}
export interface CourseSummary {
  preparationId?:string;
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
