import { z } from "zod";
import type { Db, Queryable } from "../db/db.js";
import { requireActiveUser } from "./identity.js";
import { DomainError } from "./errors.js";
export const learningProfileFields = z
  .object({
    goal: z
      .string()
      .trim()
      .max(1000)
      .refine((s) => !/[\u0000\uD800-\uDFFF]/u.test(s)),
    dailyMinutes: z
      .union([z.literal(15), z.literal(30), z.literal(45), z.literal(60)])
      .nullable(),
    language: z.enum(["zh-CN", "en"]).nullable(),
    explanationStyle: z
      .enum(["examples_first", "steps_first", "concise"])
      .nullable(),
  })
  .strict();
export type LearningProfileFields = z.infer<typeof learningProfileFields>;
export const profileEdit = z
  .object({
    expectedVersion: z.number().int().min(0).max(2147483646),
    fields: learningProfileFields,
  })
  .strict();
export const EMPTY_PROFILE: LearningProfileFields = {
  goal: "",
  dailyMinutes: null,
  language: null,
  explanationStyle: null,
};
type Row = {
  version: number;
  fields: LearningProfileFields;
  updated_at: Date | string;
  source: "user";
  confirmed: true;
};
export class LearningProfileService {
  constructor(private db: Db) {}
  async readInTransaction(q: Queryable, user: string) {
    await requireActiveUser(q, user);
    const [row] = await q.query<Row>(
      "SELECT * FROM study_learning_profiles WHERE user_id=$1",
      [user],
    );
    return row
      ? {
          version: row.version,
          fields: learningProfileFields.parse(row.fields),
          source: row.source,
          confirmed: row.confirmed,
          updatedAt: new Date(row.updated_at).toISOString(),
        }
      : {
          version: 0,
          fields: { ...EMPTY_PROFILE },
          source: null,
          confirmed: false,
          updatedAt: null,
        };
  }
  async get(user: string) {
    return this.db.tx(
      (q) => this.readInTransaction(q, user),
      "studyc:generations",
    );
  }
  async edit(user: string, raw: unknown) {
    const input = profileEdit.parse(raw);
    return this.db.tx(async (q) => {
      const current = await this.readInTransaction(q, user);
      if (current.version !== input.expectedVersion)
        throw new DomainError(
          "version_conflict",
          "学习档案已在其他窗口更新。请重新读取后再保存。",
        );
      const version = current.version + 1;
      await q.query(
        `INSERT INTO study_learning_profiles(user_id,version,fields,source,confirmed) VALUES($1,$2,$3,'user',true) ON CONFLICT(user_id) DO UPDATE SET version=excluded.version,fields=excluded.fields,source='user',confirmed=true,updated_at=now()`,
        [user, version, JSON.stringify(input.fields)],
      );
      await q.query(
        `INSERT INTO study_learning_profile_versions(user_id,version,fields,source,confirmed) VALUES($1,$2,$3,'user',true)`,
        [user, version, JSON.stringify(input.fields)],
      );
      return this.readInTransaction(q, user);
    }, "studyc:generations");
  }
}
