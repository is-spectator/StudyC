import { z } from "zod";
import type { Db, Queryable } from "../db/db.js";
import { requireActiveUser } from "./identity.js";
import { DomainError } from "./errors.js";
import { ensureLearnerIdentity } from "./learner-identity.js";
import {
  unobservedTeachingSkills,
  type UnobservedTeachingSkill,
} from "../teaching/contracts.js";

const text = (max: number, multiline = false) =>
  z.string().transform((value) => multiline ? value.replace(/\r\n/g, "\n") : value)
  .pipe(z.string().max(max).refine(
    (value) => !(multiline
      ? /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\uD800-\uDFFF]/u
      : /[\u0000-\u001f\u007f-\u009f\uD800-\uDFFF]/u).test(value),
    "文本包含不支持的字符。",
  )).transform((value) => multiline ? value : value.trim());

export const learnerFields = z.object({
  nickname: text(40),
  ageMonths: z.number().int().min(0).max(1200).nullable(),
  language: z.enum(["zh-CN", "en"]).nullable(),
  readingSupport: z.enum(["self_read", "adult_read"]).nullable(),
  responseMode: z.enum(["point", "speak", "write"]).nullable(),
  sessionMinutes: z.number().int().min(5).max(60).nullable(),
  learningGoal: text(1000, true),
  parentDescription: text(1000, true),
  presentationPreference: z.enum(["try_first", "example_first", "concise"]).nullable(),
}).strict();
export type LearnerFields = z.infer<typeof learnerFields>;
export const learnerEdit = z.object({
  expectedVersion: z.number().int().min(0).max(2147483646),
  fields: learnerFields,
}).strict();
export const EMPTY_LEARNER_FIELDS: LearnerFields = {
  nickname: "",
  ageMonths: null,
  language: null,
  readingSupport: null,
  responseMode: null,
  sessionMinutes: null,
  learningGoal: "",
  parentDescription: "",
  presentationPreference: null,
};
export interface LearnerCard {
  id: string | null;
  version: number;
  fields: LearnerFields;
  source: "parent" | null;
  confirmed: boolean;
  updatedAt: string | null;
  skills: UnobservedTeachingSkill[];
  hypotheses: [];
}
type LearnerRow = {
  id: string;
  version: number;
  fields: LearnerFields;
  source: "parent";
  confirmed: true;
  updated_at: Date | string;
};
const conflict = () => new DomainError(
  "version_conflict",
  "孩子学习卡已在其他窗口更新。请重新读取后再保存。",
);

export class LearnerService {
  constructor(private readonly db: Db) {}
  private async read(q: Queryable, user: string): Promise<LearnerCard> {
    await requireActiveUser(q, user);
    const [row] = await q.query<LearnerRow>(
      "SELECT id,version,fields,source,confirmed,updated_at FROM study_learners WHERE user_id=$1",
      [user],
    );
    return {
      id: row?.id ?? null,
      version: row?.version ?? 0,
      fields: row ? learnerFields.parse(row.fields) : { ...EMPTY_LEARNER_FIELDS },
      source: row?.source ?? null,
      confirmed: row?.confirmed ?? false,
      updatedAt: row ? new Date(row.updated_at).toISOString() : null,
      // TC-001 stores parent facts only. No simulated or inferred learning state.
      skills: unobservedTeachingSkills(),
      hypotheses: [],
    };
  }
  async get(user: string): Promise<LearnerCard> {
    return this.db.tx((q) => this.read(q, user));
  }
  async edit(user: string, raw: unknown): Promise<LearnerCard> {
    const input = learnerEdit.parse(raw);
    return this.db.tx(async (q) => {
      const current = await this.read(q, user);
      if (current.version !== input.expectedVersion) throw conflict();
      const identityId = current.id ?? await ensureLearnerIdentity(q, user);
      const fields = JSON.stringify(input.fields);
      const rows = current.id === null
        ? await q.query<LearnerRow>(
          `INSERT INTO study_learners(user_id,version,fields,source,confirmed,id)
           VALUES($1,1,$2,'parent',true,$3) ON CONFLICT(user_id) DO NOTHING
           RETURNING id,version,fields,source,confirmed,updated_at`,
          [user, fields, identityId],
        )
        : await q.query<LearnerRow>(
          `UPDATE study_learners SET version=version+1,fields=$3,updated_at=clock_timestamp()
           WHERE user_id=$1 AND version=$2 RETURNING id,version,fields,source,confirmed,updated_at`,
          [user, input.expectedVersion, fields],
        );
      const saved = rows[0];
      if (!saved) throw conflict();
      await q.query(
        `INSERT INTO study_learner_card_versions(learner_id,user_id,version,fields,source,confirmed)
         VALUES($1,$2,$3,$4,'parent',true)`,
        [saved.id, user, saved.version, fields],
      );
      return this.read(q, user);
    }, `studyc:learner:${user}`);
  }
}
