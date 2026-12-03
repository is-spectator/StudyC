import type { Queryable } from "../db/db.js";
import type {
  GenerationProviderConfig,
  GenerationStatus,
} from "../generation/types.js";
export type PublicExecution = {
  phase:
    | "queued"
    | "starting"
    | "answering"
    | "validating"
    | "stopping"
    | "recovering"
    | "completed"
    | "stopped"
    | "failed";
  blocksNewWork: boolean;
  contextMode: "clean_start";
};
/** Explicit allowlisted UI state only. Never serialize runtime IDs, checkpoints,
 * raw tools, reasoning, capability tokens or provider errors to the browser. */
export async function executionPresentation(
  q: Queryable,
  job: {
    provider_config: GenerationProviderConfig;
    status: GenerationStatus;
    user_id: string;
  },
  attempts: { id: string; status: string }[],
): Promise<PublicExecution | undefined> {
  if (
    job.provider_config.provider !== "bailian" ||
    job.provider_config.execution !== "letta"
  )
    return undefined;
  const [s] = await q.query<{ status: string }>(
    "SELECT status FROM study_letta_submissions WHERE attempt_id=$1 AND user_id=$2",
    [attempts.at(-1)?.id, job.user_id],
  );
  const pending = attempts.some((a) =>
    ["queued", "running"].includes(a.status),
  );
  const external =
    !!s &&
    [
      "intent",
      "accepted",
      "running",
      "unknown",
      "cancel_requested",
      "quarantined",
    ].includes(s.status);
  const blocksNewWork = pending || external;
  const phase: PublicExecution["phase"] =
    job.status === "succeeded"
      ? "completed"
      : s && ["unknown", "quarantined"].includes(s.status)
        ? "recovering"
        : job.status === "cancelled"
          ? blocksNewWork
            ? "stopping"
            : "stopped"
          : s?.status === "cancel_requested"
            ? "stopping"
            : job.status === "queued"
              ? "queued"
              : s?.status === "succeeded" && job.status === "running"
                ? "validating"
                : s &&
                    ["accepted", "running"].includes(s.status) &&
                    job.status === "running"
                  ? "answering"
                  : job.status === "running"
                    ? "starting"
                    : "failed";
  return { phase, blocksNewWork, contextMode: "clean_start" };
}
