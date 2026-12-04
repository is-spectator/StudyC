import type { Queryable } from "../db/db.js";
import { requireActiveUser } from "./identity.js";

/** Server-only identity allocation, inside the caller's transaction. No parent facts are inferred. */
export async function ensureLearnerIdentity(q: Queryable, user: string): Promise<string> {
  await requireActiveUser(q, user);
  const [existing] = await q.query<{id:string}>("SELECT id FROM study_learner_identities WHERE user_id=$1", [user]);
  if (existing) return existing.id;
  const [created] = await q.query<{id:string}>(
    "INSERT INTO study_learner_identities(user_id) VALUES($1) ON CONFLICT(user_id) DO NOTHING RETURNING id", [user],
  );
  if (created) return created.id;
  // A competing profile save or classroom start committed the same child's ID.
  const [concurrent] = await q.query<{id:string}>("SELECT id FROM study_learner_identities WHERE user_id=$1", [user]);
  if (!concurrent) throw new Error("learner_identity_missing_after_creation");
  return concurrent.id;
}
