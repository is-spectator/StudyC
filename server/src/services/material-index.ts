import { z } from "zod";
import type { Db, Transaction } from "../db/db.js";
import { GenerationError } from "../generation/types.js";
import { requireVisibleSet } from "./set-visibility.js";
import {
  chunkMaterial,
  sha256,
  MATERIAL_INDEX_VERSION,
  type PageRange,
  type MaterialChunk,
} from "./material-chunks.js";
const uuid = z.uuid().transform((s) => s.toLowerCase()),
  positive = z.number().int().positive().max(2147483647);
const missing = () =>
  new GenerationError("not_found", "没有找到这份资料或资料版本。");
export type IndexedMaterial = {
  materialId: string;
  studySetId: string;
  version: number;
  title: string;
  body: string;
  bodySha256: string;
  bodyUtf16Length: number;
  sourceFileId: string | null;
  pageProvenance: "original_pdf" | "edited_material" | "plain_text";
  pages: PageRange[];
  chunks: MaterialChunk[];
  indexVersion: typeof MATERIAL_INDEX_VERSION;
  warnings: {
    detectedHeadings: number;
    retainedHeadings: number;
    omittedHeadings: number;
  };
  cached: boolean;
};
type IndexRow = {
  status: string;
  body_sha256: string | null;
  body_utf16_length: number | null;
  metadata_sha256: string | null;
  chunk_set_sha256: string | null;
  chunk_count: number;
};
/** Internal index service. Every cache hit revalidates owner, visibility, exact
 * immutable version, original metadata and UTF-16 slices; hash alone is never auth. */
export class MaterialIndexService {
  constructor(
    private db: Db,
    private hooks: { beforeReady?: () => Promise<void> } = {},
  ) {}
  async ensureInTransaction(
    q: Transaction,
    user: string,
    set: string,
    id: string,
    wanted?: number,
    options: { currentOnly?: boolean; rebuild?: boolean } = {},
  ): Promise<IndexedMaterial> {
    uuid.parse(user);
    uuid.parse(set);
    uuid.parse(id);
    if (wanted !== undefined) positive.parse(wanted);
    await requireVisibleSet(q, user, set);
    const [current] = await q.query<{ version: number }>(
      "SELECT version FROM study_materials WHERE id=$1 AND user_id=$2 AND study_set_id=$3 FOR SHARE",
      [id, user, set],
    );
    if (!current) throw missing();
    const version = wanted ?? current.version;
    if (version > current.version) throw missing();
    if (options.currentOnly && version !== current.version)
      throw new GenerationError(
        "version_conflict",
        "资料已更新，请重新选择当前版本。",
      );
    const [v] = await q.query<{ body: string; title: string }>(
      "SELECT body,title FROM study_material_versions WHERE material_id=$1 AND version=$2 AND user_id=$3 AND study_set_id=$4",
      [id, version, user, set],
    );
    if (!v) throw missing();
    const files = await q.query<{
      id: string;
      status: string;
      page_count: number;
    }>(
      "SELECT id,status,page_count FROM study_source_files WHERE material_id=$1 AND user_id=$2 AND study_set_id=$3",
      [id, user, set],
    );
    if (files.length > 1 || files.some((f) => f.status !== "ready"))
      throw new GenerationError(
        "service_unavailable",
        "资料的原始页码还未就绪，请稍后重试。",
      );
    const file = files[0],
      pages: PageRange[] =
        file && version === 1
          ? await q.query(
              "SELECT page_number AS page,char_start AS start,char_end AS end FROM study_source_pages WHERE source_file_id=$1 AND user_id=$2 ORDER BY page_number",
              [file.id, user],
            )
          : [];
    if (
      file &&
      version === 1 &&
      (!pages.length ||
        pages.length > file.page_count ||
        pages.some((p) => p.page > file.page_count))
    )
      throw new GenerationError(
        "service_unavailable",
        "资料的原始页码记录不完整。",
      );
    const provenance = file
      ? version === 1
        ? "original_pdf"
        : "edited_material"
      : "plain_text";
    const meta = {
        sourceFileId: file?.id ?? null,
        pageProvenance: provenance,
        pages,
      },
      metadataHash = sha256(JSON.stringify(meta));
    const expected = chunkMaterial(id, version, v.body, pages);
    await q.query(
      "INSERT INTO study_material_indexes(material_id,version,user_id,study_set_id) VALUES($1,$2,$3,$4) ON CONFLICT(material_id,version) DO NOTHING",
      [id, version, user, set],
    );
    const [index] = await q.query<IndexRow>(
      "SELECT * FROM study_material_indexes WHERE material_id=$1 AND version=$2 AND user_id=$3 AND study_set_id=$4 FOR UPDATE",
      [id, version, user, set],
    );
    if (!index) throw missing();
    const result = (
      chunks: MaterialChunk[],
      cached: boolean,
    ): IndexedMaterial => ({
      materialId: id,
      studySetId: set,
      version,
      title: v.title,
      body: v.body,
      bodySha256: expected.bodySha256,
      bodyUtf16Length: expected.bodyUtf16Length,
      ...meta,
      pageProvenance: provenance,
      chunks,
      indexVersion: MATERIAL_INDEX_VERSION,
      warnings: expected.warnings,
      cached,
    });
    if (
      !options.rebuild &&
      index.status === "ready" &&
      index.body_sha256 === expected.bodySha256 &&
      index.body_utf16_length === v.body.length &&
      index.metadata_sha256 === metadataHash &&
      index.chunk_set_sha256 === expected.chunkSetSha256 &&
      index.chunk_count === expected.chunks.length
    ) {
      const stored = await q.query<{
        ordinal: number;
        chunk_key: string;
        char_start: number;
        char_end: number;
        text: string;
        text_sha256: string;
        page_number: number | null;
        heading: string | null;
      }>(
        "SELECT * FROM study_material_chunks WHERE material_id=$1 AND version=$2 AND user_id=$3 AND study_set_id=$4 ORDER BY ordinal",
        [id, version, user, set],
      );
      if (
        stored.length === expected.chunks.length &&
        stored.every((c, i) => {
          const e = expected.chunks[i]!;
          return (
            c.ordinal === e.ordinal &&
            c.chunk_key === e.key &&
            c.char_start === e.start &&
            c.char_end === e.end &&
            c.text === v.body.slice(c.char_start, c.char_end) &&
            c.text === e.text &&
            c.text_sha256 === e.sha256 &&
            c.page_number === e.page &&
            c.heading === e.heading
          );
        })
      )
        return result(expected.chunks, true);
    }
    await q.query(
      "UPDATE study_material_indexes SET status='building',body_sha256=$3,body_utf16_length=$4,metadata_sha256=$5,error_code=NULL,updated_at=now() WHERE material_id=$1 AND version=$2",
      [id, version, expected.bodySha256, v.body.length, metadataHash],
    );
    await q.query(
      "DELETE FROM study_material_chunks WHERE material_id=$1 AND version=$2",
      [id, version],
    );
    await q.query(
      `INSERT INTO study_material_chunks(material_id,version,user_id,study_set_id,ordinal,chunk_key,char_start,char_end,text,text_sha256,page_number,heading) SELECT $1,$2,$3,$4,x.ordinal,x.key,x.start,x."end",x.text,x.sha256,x.page,x.heading FROM jsonb_to_recordset($5::jsonb) AS x(ordinal integer,key text,start integer,"end" integer,text text,sha256 text,page integer,heading text)`,
      [id, version, user, set, JSON.stringify(expected.chunks)],
    );
    await this.hooks.beforeReady?.();
    await q.query(
      "UPDATE study_material_indexes SET status='ready',chunk_count=$3,chunk_set_sha256=$4,structural_warnings=$5,error_code=NULL,updated_at=now() WHERE material_id=$1 AND version=$2",
      [
        id,
        version,
        expected.chunks.length,
        expected.chunkSetSha256,
        JSON.stringify(expected.warnings),
      ],
    );
    return result(expected.chunks, false);
  }
  async ensure(
    user: string,
    set: string,
    id: string,
    version?: number,
    options: { currentOnly?: boolean; rebuild?: boolean } = {},
  ) {
    return this.db.tx(
      (q) => this.ensureInTransaction(q, user, set, id, version, options),
      "studyc:material-index:" + id,
    );
  }
  async indexPending(limit = 2) {
    z.number().int().min(1).max(100).parse(limit);
    const rows = await this.db.query<{
      material_id: string;
      version: number;
      user_id: string;
      study_set_id: string;
    }>(
      `SELECT i.material_id,i.version,i.user_id,i.study_set_id FROM study_material_indexes i JOIN users u ON u.id=i.user_id JOIN study_materials m ON m.id=i.material_id AND m.user_id=i.user_id AND m.study_set_id=i.study_set_id WHERE i.status='queued' AND u.deleted_at IS NULL AND NOT EXISTS(SELECT 1 FROM study_set_lifecycle l WHERE l.user_id=i.user_id AND l.study_set_id=i.study_set_id AND l.deleted_at IS NOT NULL) ORDER BY i.created_at,i.material_id,i.version LIMIT $1`,
      [limit],
    );
    let indexed = 0,
      failed = 0;
    for (const r of rows) {
      try {
        const out = await this.ensure(
          r.user_id,
          r.study_set_id,
          r.material_id,
          r.version,
        );
        if (!out.cached) indexed++;
      } catch {
        failed++;
        await this.db.query(
          "UPDATE study_material_indexes SET status='failed',error_code='index_build_failed',updated_at=now() WHERE material_id=$1 AND version=$2 AND status='queued'",
          [r.material_id, r.version],
        );
      }
    }
    return { scanned: rows.length, indexed, failed };
  }
}
export function startMaterialIndexer(
  db: Db,
  options: { enabled?: boolean; intervalMs?: number } = {},
) {
  let running: Promise<unknown> | undefined,
    closed = false;
  const service = new MaterialIndexService(db);
  const tick = () => {
    if (closed || running || options.enabled === false) return;
    running = service
      .indexPending(2)
      .catch(() => {})
      .finally(() => {
        running = undefined;
      });
  };
  const timer =
    options.enabled === false
      ? undefined
      : setInterval(tick, options.intervalMs ?? 4000);
  timer?.unref();
  tick();
  return {
    async stop() {
      closed = true;
      clearInterval(timer);
      await running;
    },
  };
}
export function materialIndexEnabled(env: NodeJS.ProcessEnv = process.env) {
  const flag = env.STUDYC_MATERIAL_INDEX_ENABLED;
  if (flag === undefined || flag === "true") return true;
  if (flag === "false") return false;
  throw Error("Invalid material indexing switch");
}
