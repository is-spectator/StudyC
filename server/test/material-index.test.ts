import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Db } from "../src/db/db.js";
import { migrate, checkMigrations } from "../src/db/migrations.js";
import { openTestDb, dropAdditionsAfter } from "./database.js";
import {
  chunkMaterial,
  sha256,
  CHUNK_LIMITS,
  utf16Boundary,
} from "../src/services/material-chunks.js";
import { MaterialIndexService } from "../src/services/material-index.js";
import {
  createStudySet,
  createTextMaterial,
  updateTextMaterial,
} from "../src/services/study-data.js";
import { MaterialVersionService } from "../src/services/experiences.js";
import { TrashService } from "../src/services/trash.js";
import { uploadPdf } from "../src/services/study-files.js";
import { textPdf } from "./fixtures/text-pdf.js";
const text =
  "# 第一章 水与城市\r\n蒸发由太阳辐射驱动。😀英语术语 evaporation。\n" +
  "水在海洋、陆地和大气之间转移。Mixed English and 中文。".repeat(80) +
  "\r\n# 第二章 路面影响\n不透水路面使下渗减少，暴雨径流增加。🧑🏽‍🔬";
describe("literal versioned chunk index lifecycle", () => {
  let db: Db,
    user: string,
    bob: string,
    set: string,
    otherSet: string,
    material: string,
    index: MaterialIndexService,
    dir: string;
  beforeEach(async () => {
    db = await openTestDb();
    [user, bob] = (
      await db.query<{ id: string }>(
        "INSERT INTO users(id) VALUES(DEFAULT),(DEFAULT) RETURNING id",
      )
    ).map((r) => r.id) as [string, string];
    set = (
      await createStudySet(db, user, {
        clientRequestId: randomUUID(),
        title: "同名课程",
      })
    ).studySet.id;
    otherSet = (
      await createStudySet(db, bob, {
        clientRequestId: randomUUID(),
        title: "同名课程",
      })
    ).studySet.id;
    material = (
      await createTextMaterial(db, user, set, {
        clientRequestId: randomUUID(),
        title: "同名资料",
        body: text,
      })
    ).material.id;
    index = new MaterialIndexService(db);
    dir = await mkdtemp(join(tmpdir(), "studyc-index-pdf-"));
  }, 30000);
  afterEach(async () => {
    await db.close();
    await rm(dir, { recursive: true, force: true });
  });
  it("queues every new immutable version and indexes original UTF-16 slices, stable keys and exact hashes idempotently", async () => {
    expect(await db.query("SELECT status FROM study_material_indexes")).toEqual(
      [{ status: "queued" }],
    );
    const first = await index.ensure(user, set, material);
    expect(first.cached).toBe(false);
    expect(first.bodySha256).toBe(sha256(text));
    const covered = new Uint8Array(text.length);
    for (const c of first.chunks) {
      expect(c.text).toBe(text.slice(c.start, c.end));
      expect(c.sha256).toBe(sha256(c.text));
      expect(utf16Boundary(text, c.start)).toBe(c.start);
      expect(utf16Boundary(text, c.end)).toBe(c.end);
      covered.fill(1, c.start, c.end);
      expect(c.page).toBeNull();
    }
    expect(covered.every((x) => x === 1)).toBe(true);
    const again = await index.ensure(user, set, material);
    expect(again.cached).toBe(true);
    expect(again.chunks).toEqual(first.chunks);
    expect(
      await db.query("SELECT ordinal FROM study_material_chunks"),
    ).toHaveLength(first.chunks.length);
  });
  it("uses real extracted PDF page ranges only for original v1, never inventing page numbers after text edits", async () => {
    const upload = await uploadPdf(db, dir, user, set, {
      clientRequestId: randomUUID(),
      filename: "pages.pdf",
      bytes: textPdf([
        "Original first page evaporation observation.",
        "Second page urban runoff observation.",
      ]),
    });
    expect(upload.file.status).toBe("ready");
    const id = upload.file.materialId!;
    const original = await index.ensure(user, set, id);
    expect(original.pageProvenance).toBe("original_pdf");
    expect(original.chunks.some((c) => c.page === 1)).toBe(true);
    expect(original.chunks.some((c) => c.page === 2)).toBe(true);
    for (const c of original.chunks.filter((c) => c.page !== null)) {
      const p = original.pages.find((p) => p.page === c.page)!;
      expect(c.start).toBeGreaterThanOrEqual(p.start);
      expect(c.end).toBeLessThanOrEqual(p.end);
    }
    await updateTextMaterial(db, user, set, id, {
      version: 1,
      title: "编辑标题后也是新版本",
    });
    const edited = await index.ensure(user, set, id);
    expect(edited.version).toBe(2);
    expect(edited.pageProvenance).toBe("edited_material");
    expect(edited.pages).toEqual([]);
    expect(edited.chunks.every((c) => c.page === null)).toBe(true);
    expect((await index.ensure(user, set, id, 1)).chunks).toEqual(
      original.chunks,
    );
  });
  it("separates edited and restored versions even when a restored body has the same hash", async () => {
    const first = await index.ensure(user, set, material);
    await updateTextMaterial(db, user, set, material, {
      version: 1,
      body: "第二版独有信息：晨光-283。",
    });
    const second = await index.ensure(user, set, material);
    expect(second.version).toBe(2);
    expect(second.chunks.map((c) => c.text).join("")).toContain("晨光-283");
    await expect(
      index.ensure(user, set, material, 1, { currentOnly: true }),
    ).rejects.toMatchObject({ code: "version_conflict" });
    await new MaterialVersionService(db).restore(user, set, material, 1, {
      clientRequestId: randomUUID(),
      version: 2,
    });
    const restored = await index.ensure(user, set, material);
    expect(restored.version).toBe(3);
    expect(restored.bodySha256).toBe(first.bodySha256);
    expect(restored.chunks[0]!.key).not.toBe(first.chunks[0]!.key);
    expect((await index.ensure(user, set, material, 1)).body).toBe(text);
    expect(restored.chunks.some((c) => c.text.includes("晨光-283"))).toBe(
      false,
    );
  });
  it("revokes even ready caches while trashed, rechecks on restoration, and cascades physical deletion", async () => {
    const built = await index.ensure(user, set, material),
      trash = new TrashService(db);
    await trash.change(user, set, {
      clientRequestId: randomUUID(),
      version: 0,
      deleted: true,
    });
    await expect(index.ensure(user, set, material)).rejects.toMatchObject({
      code: "not_found",
    });
    await trash.change(user, set, {
      clientRequestId: randomUUID(),
      version: 1,
      deleted: false,
    });
    expect((await index.ensure(user, set, material)).chunks).toEqual(
      built.chunks,
    );
    await db.query("DELETE FROM study_materials WHERE id=$1", [material]);
    expect(
      await db.query(
        "SELECT 1 FROM study_material_indexes WHERE material_id=$1",
        [material],
      ),
    ).toHaveLength(0);
    expect(
      await db.query(
        "SELECT 1 FROM study_material_chunks WHERE material_id=$1",
        [material],
      ),
    ).toHaveLength(0);
    await expect(index.ensure(user, set, material)).rejects.toMatchObject({
      code: "not_found",
    });
  });
  it("rejects identical-name/body cross-account cache hits and direct mapping tampering", async () => {
    const other = (
      await createTextMaterial(db, bob, otherSet, {
        clientRequestId: randomUUID(),
        title: "同名资料",
        body: text,
      })
    ).material.id;
    const a = await index.ensure(user, set, material),
      b = await index.ensure(bob, otherSet, other);
    expect(a.bodySha256).toBe(b.bodySha256);
    expect(a.chunks[0]!.key).not.toBe(b.chunks[0]!.key);
    await expect(index.ensure(bob, set, material)).rejects.toMatchObject({
      code: "not_found",
    });
    await expect(index.ensure(user, set, other)).rejects.toMatchObject({
      code: "not_found",
    });
    await expect(
      db.query(
        "UPDATE study_material_indexes SET user_id=$2 WHERE material_id=$1",
        [material, bob],
      ),
    ).rejects.toBeTruthy();
    await expect(
      db.query(
        "UPDATE study_material_chunks SET text='伪造片段' WHERE material_id=$1",
        [material],
      ),
    ).rejects.toBeTruthy();
    await db.query("UPDATE users SET deleted_at=now() WHERE id=$1", [bob]);
    await expect(index.ensure(bob, otherSet, other)).rejects.toBeTruthy();
  });
  it("rolls back partial chunk creation and preserves a prior complete index across a failed rebuild", async () => {
    const broken = new MaterialIndexService(db, {
      beforeReady: async () => {
        throw Error("crash before manifest commit");
      },
    });
    await expect(broken.ensure(user, set, material)).rejects.toThrow("crash");
    expect(
      await db.query("SELECT status,chunk_count FROM study_material_indexes"),
    ).toEqual([{ status: "queued", chunk_count: 0 }]);
    expect(
      await db.query("SELECT ordinal FROM study_material_chunks"),
    ).toHaveLength(0);
    const ready = await index.ensure(user, set, material);
    await expect(
      broken.ensure(user, set, material, 1, { rebuild: true }),
    ).rejects.toThrow("crash");
    expect((await index.ensure(user, set, material)).chunks).toEqual(
      ready.chunks,
    );
    expect(await db.query("SELECT status FROM study_material_indexes")).toEqual(
      [{ status: "ready" }],
    );
  });
  it("rebuilds missing cache rows from immutable source data instead of exposing a half index", async () => {
    const before = await index.ensure(user, set, material);
    await db.query(
      "DELETE FROM study_material_chunks WHERE material_id=$1 AND ordinal=0",
      [material],
    );
    const after = await index.ensure(user, set, material);
    expect(after.cached).toBe(false);
    expect(after.chunks).toEqual(before.chunks);
  });
  it("backfills genuine v28 without rewriting earlier fingerprints, skips inactive identities and detects new trigger drift", async () => {
    await db.query("UPDATE users SET deleted_at=now() WHERE id=$1", [user]);
    await dropAdditionsAfter(db, 28);
    const old = await db.query(
      "SELECT * FROM studyc_schema_migrations ORDER BY version",
    );
    await migrate(db);
    await migrate(db);
    await checkMigrations(db);
    expect(
      await db.query(
        "SELECT * FROM studyc_schema_migrations WHERE version<=28 ORDER BY version",
      ),
    ).toEqual(old);
    expect(
      await db.query("SELECT 1 FROM study_material_indexes WHERE user_id=$1", [
        user,
      ]),
    ).toHaveLength(0);
    await db.exec(
      "ALTER TABLE study_material_versions DISABLE TRIGGER studyc_material_index_queue",
    );
    await expect(checkMigrations(db)).rejects.toThrow("drift");
  });
});
it("preserves Chinese/English/emoji/CRLF and code-point boundaries without byte/UTF-16 conversion", () => {
  const source = "😀\r\n" + "abc中文👨‍👩‍👧‍👦\n".repeat(210);
  const out = chunkMaterial(randomUUID(), 1, source);
  const coverage = new Uint8Array(source.length);
  for (const c of out.chunks) {
    expect(c.text).toBe(source.slice(c.start, c.end));
    expect(c.end - c.start).toBeLessThanOrEqual(CHUNK_LIMITS.size);
    expect(c.text).not.toMatch(/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/u);
    coverage.fill(1, c.start, c.end);
  }
  expect(coverage.every((x) => x === 1)).toBe(true);
  expect(sha256(source)).not.toBe(sha256(source.replaceAll("\r\n", "\n")));
  const emoji = "a😀b";
  expect(() =>
    chunkMaterial(randomUUID(), 1, emoji, [{ page: 1, start: 0, end: 2 }]),
  ).toThrow("invalid_original_pages");
});
it("bounds indexing of a 1 MiB source and explicitly records omitted headings without losing tail text", () => {
  const full = "a".repeat(1048576),
    out = chunkMaterial(randomUUID(), 1, full);
  expect(out.chunks.length).toBeLessThan(CHUNK_LIMITS.maxChunks);
  expect(out.chunks.at(-1)!.end).toBe(full.length);
  expect(
    out.chunks.reduce((n, c) => n + Buffer.byteLength(c.text), 0),
  ).toBeLessThan(1.5 * 1048576);
  const chapters = Array.from(
      { length: 600 },
      (_, i) => `# Chapter ${i}\n内容${i}。\n`,
    ).join(""),
    indexed = chunkMaterial(randomUUID(), 1, chapters);
  expect(indexed.warnings).toEqual({
    detectedHeadings: 600,
    retainedHeadings: 512,
    omittedHeadings: 88,
  });
  expect(indexed.chunks.at(-1)!.text).toContain("内容599");
});
