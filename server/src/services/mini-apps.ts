import { z } from 'zod';
import { createHash } from 'node:crypto';
import type { Db, Queryable } from '../db/db.js';
import { GenerationStore, type GenerationJob } from '../generation/store.js';
import { GenerationError, MAX_SOURCES, type GenerationSnapshot } from '../generation/types.js';
import { validateMiniAppDocument, validateMiniAppOutput, rawFromMiniAppDocument } from '../generation/mini-app.js';
import { requireVisibleSet } from './set-visibility.js';

const uuid = z.uuid().transform(value => value.toLowerCase());
const version = z.number().int().min(1).max(2147483646);
export const miniAppBuildInput = z.object({
  clientRequestId: uuid,
  request: z.string().trim().min(1).max(2000).refine(value => !/[\u0000\uD800-\uDFFF]/u.test(value)),
  language: z.enum(['zh-CN', 'en']), theme: z.enum(['cream', 'teal', 'purple']), font: z.enum(['sans', 'serif']),
  baseVersion: version.nullable(),
  sources: z.array(z.object({materialId: uuid, version}).strict()).min(1).max(MAX_SOURCES)
    .refine(values => new Set(values.map(value => value.materialId)).size === values.length),
}).strict();
export const miniAppSaveInput = z.object({jobId: uuid}).strict();
export const miniAppBuildQuery = z.object({cursor: uuid.optional()}).strict();
export const miniAppVersionQuery = z.object({cursor: z.string().regex(/^[1-9]\d{0,9}$/).transform(Number).pipe(version).optional()}).strict();
type Row = Record<string, any>;
const missing = () => new GenerationError('not_found', '没有找到这个学习应用或版本。');
const invalid = () => new GenerationError('invalid_input', '应用内容或来源校验失败，请重新生成。');
const conflict = () => new GenerationError('job_conflict', '只有生成成功的应用候选可以保存。');
const canonical = (value: unknown): string => Array.isArray(value) ? `[${value.map(canonical).join(',')}]` : value && typeof value === 'object'
  ? `{${Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`).join(',')}}` : JSON.stringify(value);
const timestamp = (value: Date) => value.toISOString();

async function ownedApp(q: Queryable, user: string, set: string, appId: string) {
  await requireVisibleSet(q, user, set);
  const [app] = await q.query<Row>('SELECT * FROM study_experiences WHERE id=$1 AND user_id=$2 AND study_set_id=$3 AND kind=\'app\' AND archived_at IS NULL FOR SHARE', [appId, user, set]);
  if (!app) throw missing();
  return app;
}
async function ownedBuild(q: Queryable, user: string, set: string, appId: string, jobId: string) {
  const [row] = await q.query<Row>('SELECT * FROM study_mini_app_builds WHERE job_id=$1 AND user_id=$2 AND study_set_id=$3 AND app_id=$4', [jobId, user, set, appId]);
  if (!row) throw missing();
  return row;
}
async function ownedVersion(q: Queryable, user: string, set: string, appId: string, value: number) {
  const [row] = await q.query<Row>('SELECT * FROM study_mini_app_versions WHERE app_id=$1 AND version=$2 AND user_id=$3 AND study_set_id=$4', [appId, value, user, set]);
  if (!row) throw missing();
  return row;
}
function summary(row: Row) {
  return {appId: row.app_id, studySetId: row.study_set_id, version: row.version, baseVersion: row.base_version,
    jobId: row.job_id, title: row.definition.title, createdAt: timestamp(row.created_at)};
}

/** The existing generation lock makes app/job creation and materialization atomic with the queue. */
export class MiniAppService {
  constructor(private db: Db, private generations: GenerationStore) {}

  private async presentBuild(q: Queryable, row: Row, job: GenerationJob, detail = true) {
    const [saved] = await q.query<{version: number}>('SELECT version FROM study_mini_app_versions WHERE user_id=$1 AND app_id=$2 AND job_id=$3', [row.user_id, row.app_id, row.job_id]);
    const {inputSnapshot, ...shortJob} = job;
    return {appId: row.app_id, jobId: row.job_id, baseVersion: row.base_version, createdAt: timestamp(row.created_at), savedVersion: saved?.version ?? null,
      job: detail ? job : {...shortJob, result: null}};
  }

  async createBuild(user: string, set: string, appId: string, raw: unknown) {
    const input = miniAppBuildInput.parse(raw);
    return this.db.tx(async q => {
      await ownedApp(q, user, set, appId);
      const baseDocument = input.baseVersion === null ? null : (await ownedVersion(q, user, set, appId, input.baseVersion)).definition;
      if (baseDocument) validateMiniAppDocument(baseDocument);
      const {job, replayed} = await this.generations.createInTransaction(q, user, set, {
        clientRequestId: input.clientRequestId, kind: 'mini_app', sources: input.sources,
        config: {language: input.language, request: input.request, theme: input.theme, font: input.font, baseDocument},
      });
      const [existing] = await q.query<Row>('SELECT * FROM study_mini_app_builds WHERE job_id=$1', [job.id]);
      if (existing && (existing.app_id !== appId || existing.user_id !== user || existing.study_set_id !== set || existing.base_version !== input.baseVersion)) {
        throw new GenerationError('idempotency_conflict', '同一次生成请求已用于其他应用或基底版本。');
      }
      const row = existing ?? (await q.query<Row>('INSERT INTO study_mini_app_builds(job_id,user_id,study_set_id,app_id,base_version) VALUES($1,$2,$3,$4,$5) RETURNING *', [job.id, user, set, appId, input.baseVersion]))[0]!;
      return {build: await this.presentBuild(q, row, job), replayed};
    }, 'studyc:generations');
  }

  async getBuild(user: string, set: string, appId: string, jobId: string) {
    return this.db.tx(async q => {
      await ownedApp(q, user, set, appId);
      const row = await ownedBuild(q, user, set, appId, jobId);
      const job = await this.generations.getInTransaction(q, user, set, jobId);
      return this.presentBuild(q, row, job);
    }, 'studyc:generations');
  }

  async listBuilds(user: string, set: string, appId: string, raw: unknown = {}) {
    const input = miniAppBuildQuery.parse(raw);
    return this.db.tx(async q => {
      await ownedApp(q, user, set, appId);
      if (input.cursor) await ownedBuild(q, user, set, appId, input.cursor);
      const rows = await q.query<Row>(`SELECT * FROM study_mini_app_builds WHERE user_id=$1 AND study_set_id=$2 AND app_id=$3
        ${input.cursor ? 'AND (created_at,job_id)<(SELECT created_at,job_id FROM study_mini_app_builds WHERE job_id=$4 AND user_id=$1)' : ''}
        ORDER BY created_at DESC,job_id DESC LIMIT 11`, [user, set, appId, ...(input.cursor ? [input.cursor] : [])]);
      const items = [];
      for (const row of rows.slice(0, 10)) items.push(await this.presentBuild(q, row, await this.generations.getInTransaction(q, user, set, row.job_id), false));
      return {items, nextCursor: rows.length > 10 ? rows[9]!.job_id : null};
    }, 'studyc:generations');
  }

  private async detail(q: Queryable, row: Row) {
    const [job] = await q.query<Row>('SELECT input_snapshot FROM study_generation_jobs WHERE id=$1 AND user_id=$2 AND study_set_id=$3', [row.job_id, row.user_id, row.study_set_id]);
    if (!job) throw missing();
    return {...summary(row), definition: validateMiniAppDocument(row.definition), sourceSnapshots: (job.input_snapshot as GenerationSnapshot).sources};
  }

  async listVersions(user: string, set: string, appId: string, raw: unknown = {}) {
    const input = miniAppVersionQuery.parse(raw);
    return this.db.tx(async q => {
      await ownedApp(q, user, set, appId);
      if (input.cursor) await ownedVersion(q, user, set, appId, input.cursor);
      const rows = await q.query<Row>(`SELECT * FROM study_mini_app_versions WHERE app_id=$1 AND user_id=$2 AND study_set_id=$3 ${input.cursor ? 'AND version<$4' : ''} ORDER BY version DESC LIMIT 21`, [appId, user, set, ...(input.cursor ? [input.cursor] : [])]);
      return {items: rows.slice(0, 20).map(summary), nextCursor: rows.length > 20 ? String(rows[19]!.version) : null};
    });
  }
  async getVersion(user: string, set: string, appId: string, value: number) {
    version.parse(value);
    return this.db.tx(async q => {
      await ownedApp(q, user, set, appId);
      return this.detail(q, await ownedVersion(q, user, set, appId, value));
    });
  }

  async saveVersion(user: string, set: string, appId: string, raw: unknown) {
    const input = miniAppSaveInput.parse(raw);
    return this.db.tx(async q => {
      await ownedApp(q, user, set, appId);
      const build = await ownedBuild(q, user, set, appId, input.jobId);
      const [existing] = await q.query<Row>('SELECT * FROM study_mini_app_versions WHERE user_id=$1 AND job_id=$2', [user, input.jobId]);
      if (existing) return {version: await this.detail(q, existing), replayed: true};
      const job = await this.generations.getInTransaction(q, user, set, input.jobId);
      if (job.kind !== 'mini_app' || job.status !== 'succeeded' || !job.result || !job.inputSnapshot) throw conflict();
      const snapshot = job.inputSnapshot;
      if (snapshot.promptVersion !== 'mini-app-v1') throw invalid();
      for (const source of snapshot.sources) {
        if (typeof source.body !== 'string' || createHash('sha256').update(source.body).digest('hex') !== source.bodySha256) throw invalid();
      }
      let definition;
      try {
        definition = validateMiniAppOutput(JSON.stringify(rawFromMiniAppDocument(validateMiniAppDocument(job.result))), snapshot);
        if (canonical(definition) !== canonical(job.result)) throw invalid();
      } catch { throw invalid(); }
      const [size] = await q.query<{fits:boolean}>('SELECT octet_length($1::jsonb::text)<=65536 AS fits', [JSON.stringify(definition)]);
      if (!size?.fits) throw invalid();
      const [head] = await q.query<{version: number}>('SELECT coalesce(max(version),0)::integer AS version FROM study_mini_app_versions WHERE app_id=$1 AND user_id=$2', [appId, user]);
      const next = (head?.version ?? 0) + 1;
      if (next > 2147483646) throw new GenerationError('job_conflict', '应用版本数量已达上限。');
      const [row] = await q.query<Row>('INSERT INTO study_mini_app_versions(app_id,user_id,study_set_id,version,base_version,job_id,definition) VALUES($1,$2,$3,$4,$5,$6,$7::jsonb) RETURNING *', [appId, user, set, next, build.base_version, input.jobId, JSON.stringify(definition)]);
      return {version: await this.detail(q, row!), replayed: false};
    }, 'studyc:generations');
  }
}
