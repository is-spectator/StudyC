import type { Db, Transaction } from "../db/db.js";
import type { ClaimedGeneration } from "../generation/types.js";
import { authorizeLettaExecution, LettaToolGateway, LettaToolError, parseLettaToolArguments } from "./tools.js";
import { authorizeTeachingExecution, isTeachingClaim, TeachingToolGateway } from "./teaching-tools.js";
import { parseTeachingToolArguments } from "../teaching/agent-contracts.js";
import type { SubmissionMapping } from "./mappings.js";
import type { TeachingSubmissionMapping } from "./teaching-mappings.js";

export type ScopedSubmissionMapping = SubmissionMapping | TeachingSubmissionMapping;
export function isTeachingSubmission(submission: ScopedSubmissionMapping): submission is TeachingSubmissionMapping {
  return "execution_kind" in submission && submission.execution_kind === "teaching";
}
export async function authorizeScopedExecution(q: Transaction, claim: ClaimedGeneration, submissionId: string, now = new Date()): Promise<void> {
  if (isTeachingClaim(claim)) return authorizeTeachingExecution(q, claim, submissionId, now);
  if (claim.snapshot.promptVersion === "lesson-turn-v1" || claim.providerConfig.provider === "bailian" && claim.providerConfig.execution === "letta" && claim.providerConfig.protocolVersion === "letta-teaching-v1") throw new LettaToolError("tool_context_revoked");
  await authorizeLettaExecution(q, claim, submissionId, now);
}
export function scopedToolGateway(db: Db, claim: ClaimedGeneration, submissionId: string, now = () => new Date(), requireTicket = false) {
  return isTeachingClaim(claim)
    ? new TeachingToolGateway(db, claim, submissionId, now, requireTicket)
    : new LettaToolGateway(db, claim, submissionId, now, requireTicket);
}
export function parseScopedToolArguments(claim: ClaimedGeneration, name: string, args: unknown) {
  return isTeachingClaim(claim) ? parseTeachingToolArguments(name, args) : parseLettaToolArguments(name, args);
}
