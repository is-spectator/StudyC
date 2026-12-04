import { generationResultSchema } from "../generation/provider.js";
import { createPassageGrounding } from "../generation/passage-grounding.js";
import type { ClaimedGeneration } from "../generation/types.js";
import { teachingOutputContract } from "./teaching-output-contract.js";
const record = (x: unknown): x is Record<string, any> =>
  !!x && typeof x === "object" && !Array.isArray(x);
/** v1 is unchanged. v2 accepts an empty explanation ONLY for explicitly
 * insufficient evidence, then delegates the displayed message to the existing
 * canonical insufficient-evidence validator. Supported answers stay nonempty. */
export function lettaOutputContract(
  claim: Pick<ClaimedGeneration, "providerConfig" | "snapshot">,
) {
  if (claim.snapshot.promptVersion === "lesson-turn-v1") {
    if (claim.providerConfig.provider !== "bailian" || claim.providerConfig.execution !== "letta" || claim.providerConfig.protocolVersion !== "letta-teaching-v1") throw new Error("Invalid teaching execution contract");
    return teachingOutputContract(claim);
  }
  if (claim.providerConfig.provider === "bailian" && claim.providerConfig.execution === "letta" && claim.providerConfig.protocolVersion === "letta-teaching-v1") throw new Error("Invalid teaching execution contract");
  const v2 =
    claim.providerConfig.provider === "bailian" &&
    claim.providerConfig.execution === "letta" &&
    ["letta-scoped-passages-v2", "letta-retrieval-v3"].includes(
      claim.providerConfig.protocolVersion,
    ) &&
    claim.snapshot.promptVersion === "chat-answer-v1";
  const schema = structuredClone(
    generationResultSchema(claim.snapshot),
  ) as Record<string, any>;
  if (v2) {
    schema.properties.answer.minLength = 0;
    schema.anyOf = [
      {
        properties: {
          insufficientEvidence: { const: true },
          citations: { maxItems: 0 },
        },
      },
      {
        properties: {
          insufficientEvidence: { const: false },
          answer: { minLength: 1 },
          citations: { minItems: 1 },
        },
      },
    ];
  }
  const grounding = createPassageGrounding(claim.snapshot, schema);
  return {
    ...grounding,
    resolve(content: string) {
      if (!v2) return grounding.resolve(content);
      const value: unknown = JSON.parse(content);
      if (
        record(value) &&
        value.insufficientEvidence === true &&
        typeof value.answer === "string" &&
        value.answer.length <= 8000 &&
        !value.answer.trim() &&
        Array.isArray(value.citations) &&
        value.citations.length === 0
      ) {
        // Placeholder is never displayed: shared validation replaces it with the
        // fixed, language-appropriate insufficient-material message.
        return grounding.resolve(
          JSON.stringify({ ...value, answer: "Insufficient evidence." }),
        );
      }
      return grounding.resolve(content);
    },
  };
}
