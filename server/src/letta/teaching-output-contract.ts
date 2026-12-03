import type { ClaimedGeneration } from "../generation/types.js";
import { teachingResultJsonSchema, validateTeachingOutput, validateTeachingSnapshot } from "../teaching/agent-contracts.js";

/** The model selects an audited help ID, never authors child-visible text. */
export function teachingOutputContract(claim: Pick<ClaimedGeneration, "snapshot">) {
  const snapshot = validateTeachingSnapshot(claim.snapshot.teaching);
  return {
    hasEvidence: true,
    schema: teachingResultJsonSchema(snapshot),
    resolve(content: string) { return JSON.stringify(validateTeachingOutput(content, snapshot)); },
  };
}
