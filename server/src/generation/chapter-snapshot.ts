import { z } from "zod";
import {
  validateRetrievedSource,
  validateRetrievalAuthority,
  stableResult,
} from "./retrieval-snapshot.js";
import { sha256, utf16Boundary } from "../services/material-chunks.js";
import type { IndexedMaterial } from "../services/material-index.js";
import type {
  GenerationSnapshot,
  SourceSnapshot,
  OutlineConfig,
} from "./types.js";
const hash = z.string().regex(/^[a-f0-9]{64}$/),
  n = z.number().int().nonnegative().max(1048576);
const chapter = z
  .object({
    key: hash,
    sourceId: z.string().max(64),
    title: z.string().min(1).max(180),
    start: n,
    end: n,
    selected: z.boolean(),
    fragmentKeys: z.array(hash).max(2),
  })
  .strict();
export const chapterPlanSchema = z
  .object({
    schemaVersion: z.literal(1),
    strategy: z.literal("chapter-samples-v1"),
    phase: z.enum(["summary", "plan"]),
    fingerprint: hash,
    materials: z
      .array(
        z
          .object({
            sourceId: z.string().max(64),
            totalChapters: z.number().int().positive().max(1048576),
            unlistedChapters: n,
          })
          .strict(),
      )
      .min(1)
      .max(5),
    chapters: z.array(chapter).min(1).max(60),
    guidance: z
      .array(
        z
          .object({
            chapterKey: hash,
            cacheKey: hash,
            text: z.string().min(1).max(1200),
          })
          .strict(),
      )
      .max(9)
      .optional(),
  })
  .strict();
export type ChapterPlanSnapshot = z.infer<typeof chapterPlanSchema>;
export function validChapterSnapshot(snapshot: GenerationSnapshot) {
  try {
    if (
      snapshot.schemaVersion !== 3 ||
      snapshot.retrieval ||
      !["chapter-summary-v1", "chapter-plan-v1"].includes(
        snapshot.promptVersion,
      ) ||
      !("pointCount" in snapshot.config)
    )
      return false;
    const c = chapterPlanSchema.parse(snapshot.chapterPlan),
      summary = c.phase === "summary";
    if (
      summary !== (snapshot.promptVersion === "chapter-summary-v1") ||
      (summary &&
        (snapshot.config.pointCount !== 1 ||
          c.chapters.length !== 1 ||
          snapshot.config.personalization))
    )
      return false;
    if (
      new Set(c.chapters.map((x) => x.key)).size !== c.chapters.length ||
      new Set(c.materials.map((x) => x.sourceId)).size !== c.materials.length ||
      c.chapters.filter((x) => x.selected).length > 9
    )
      return false;
    if (
      c.materials.length !== snapshot.sources.length ||
      snapshot.sources.reduce((n, s) => n + Buffer.byteLength(s.body), 0) >
        32768
    )
      return false;
    const keys = new Set<string>();
    for (const s of snapshot.sources) {
      const r = validateRetrievedSource(s),
        m = c.materials.find((x) => x.sourceId === s.sourceId);
      if (
        !m ||
        r.strategy !== "chapter-samples-v1" ||
        r.querySha256 !== c.fingerprint
      )
        return false;
      const cs = c.chapters.filter((x) => x.sourceId === s.sourceId);
      if (!summary && cs.length + m.unlistedChapters !== m.totalChapters)
        return false;
      for (const x of cs) {
        if (
          x.end <= x.start ||
          x.end > r.originalCharacters ||
          x.selected !== x.fragmentKeys.length > 0
        )
          return false;
        for (const k of x.fragmentKeys) {
          const a = r.segments.find((y) => y.chunkKey === k);
          if (
            !a ||
            a.originalStart < x.start ||
            a.originalEnd > x.end ||
            keys.has(k)
          )
            return false;
          keys.add(k);
        }
      }
      if (r.segments.some((x) => !keys.has(x.chunkKey))) return false;
    }
    if (
      c.chapters.some(
        (x) => !snapshot.sources.some((s) => s.sourceId === x.sourceId),
      )
    )
      return false;
    if (
      c.guidance &&
      (summary ||
        new Set(c.guidance.map((x) => x.chapterKey)).size !==
          c.guidance.length ||
        c.guidance.some(
          (g) => !c.chapters.some((x) => x.key === g.chapterKey && x.selected),
        ))
    )
      return false;
    return true;
  } catch {
    return false;
  }
}
function headings(body: string) {
  return [
    ...body.matchAll(
      /^(?:#{1,6}[ \t]+[^\r\n]+|第[一二三四五六七八九十百零〇0-9]+(?:章|节|单元)[^\r\n]*|chapter[ \t]+\d+[^\r\n]*|\d+(?:\.\d+){0,3}[.、][ \t]+[^\r\n]+)$/gimu,
    ),
  ].map((x) => ({ start: x.index!, title: x[0].trim().slice(0, 160) }));
}
function spread<T>(list: T[], count: number): T[] {
  if (list.length <= count) return list;
  if (count === 1) return [list[0]!];
  return Array.from(
    { length: count },
    (_, i) => list[Math.round((i * (list.length - 1)) / (count - 1))]!,
  );
}
export function materialChapters(m: IndexedMaterial, sourceId: string) {
  const hs = headings(m.body),
    starts = hs.length
      ? [...new Set([0, ...hs.map((h) => h.start)])]
      : Array.from({ length: Math.ceil(m.body.length / 6000) }, (_, i) =>
          utf16Boundary(m.body, i * 6000),
        );
  return starts.map((start, i) => ({
    key: sha256(
      JSON.stringify([
        "chapter-samples-v1",
        m.materialId,
        m.version,
        m.bodySha256,
        start,
        starts[i + 1] ?? m.body.length,
      ]),
    ),
    sourceId,
    title:
      hs.find((h) => h.start === start)?.title ??
      (hs.length ? "开篇" : `分段 ${i + 1}`),
    start,
    end: starts[i + 1] ?? m.body.length,
    selected: false,
    fragmentKeys: [] as string[],
  }));
}
function unique(
  m: IndexedMaterial,
  start: number,
  end: number,
  left: number,
  right: number,
) {
  let a = utf16Boundary(m.body, start),
    b = utf16Boundary(m.body, end);
  for (let i = 0; i < 5; i++) {
    const t = m.body.slice(a, b);
    if (
      t.replace(/\s/gu, "").length >= 12 &&
      m.body.indexOf(t) === a &&
      m.body.lastIndexOf(t) === a
    )
      return { start: a, end: b, text: t };
    a = utf16Boundary(m.body, Math.max(left, a - 40));
    b = utf16Boundary(m.body, Math.min(right, b + 40));
    if (b - a > 720) break;
  }
  return null;
}
export function chapterSnapshot(
  materials: IndexedMaterial[],
  config: OutlineConfig,
): GenerationSnapshot {
  const fingerprint = sha256(
      stableResult(
        materials.map((m) => [m.materialId, m.version, m.bodySha256]),
      ),
    ),
    chapters: ChapterPlanSnapshot["chapters"] = [],
    manifests: ChapterPlanSnapshot["materials"] = [],
    sources: SourceSnapshot[] = [];
  materials.forEach((m, i) => {
    const sourceId = `s${i + 1}`,
      all = materialChapters(m, sourceId),
      retained = spread(all, Math.floor(60 / materials.length)),
      chosen = new Set(
        spread(retained, Math.floor(9 / materials.length)).map((x) => x.key),
      ),
      segments: NonNullable<SourceSnapshot["retrieval"]>["segments"] = [];
    let body = "";
    for (const x of retained) {
      if (chosen.has(x.key)) {
        const ranges = [
          unique(m, x.start, Math.min(x.end, x.start + 400), x.start, x.end),
          unique(m, Math.max(x.start, x.end - 400), x.end, x.start, x.end),
        ].filter((s): s is NonNullable<typeof s> => !!s);
        for (const span of ranges) {
          if (
            segments.some(
              (s) => span.start >= s.originalStart && span.end <= s.originalEnd,
            )
          )
            continue;
          const text = (body ? "\n\n" : "") + span.text;
          if (
            Buffer.byteLength(body + text) >
            Math.floor(32768 / materials.length)
          )
            break;
          const key = sha256(JSON.stringify([x.key, span.start, span.end]));
          body += body ? "\n\n" : "";
          const from = body.length;
          body += span.text;
          segments.push({
            chunkKey: key,
            originalStart: span.start,
            originalEnd: span.end,
            contextStart: from,
            contextEnd: body.length,
            textSha256: sha256(span.text),
            uniqueInOriginal: true,
          });
          x.fragmentKeys.push(key);
        }
        x.selected = x.fragmentKeys.length > 0;
      }
      chapters.push(x);
    }
    if (!body) body = m.body.slice(0, utf16Boundary(m.body, 400));
    let covered = 0,
      last = 0;
    for (const s of [...segments].sort(
      (a, b) => a.originalStart - b.originalStart,
    )) {
      covered += Math.max(0, s.originalEnd - Math.max(last, s.originalStart));
      last = Math.max(last, s.originalEnd);
    }
    sources.push({
      sourceId,
      materialId: m.materialId,
      version: m.version,
      title: m.title,
      body,
      bodySha256: sha256(body),
      sourceFileId: m.sourceFileId,
      pages: m.pages,
      pageProvenance: m.pageProvenance,
      coverage: { originalCharacters: m.body.length, usedCharacters: covered },
      retrieval: {
        schemaVersion: 1,
        strategy: "chapter-samples-v1",
        querySha256: fingerprint,
        originalBodySha256: m.bodySha256,
        originalCharacters: m.body.length,
        selectionReason: "matched",
        segments,
      },
    });
    manifests.push({
      sourceId,
      totalChapters: all.length,
      unlistedChapters: all.length - retained.length,
    });
  });
  const result: GenerationSnapshot = {
    schemaVersion: 3,
    promptVersion: "chapter-plan-v1",
    sources,
    config,
    chapterPlan: {
      schemaVersion: 1,
      strategy: "chapter-samples-v1",
      phase: "plan",
      fingerprint,
      materials: manifests,
      chapters,
    },
  };
  if (!validChapterSnapshot(result)) throw Error("invalid_chapter_snapshot");
  materials.forEach((m, i) => validateRetrievalAuthority(sources[i]!, m.body));
  return result;
}
export function chapterChild(
  parent: GenerationSnapshot,
  key: string,
): GenerationSnapshot {
  const p = chapterPlanSchema.parse(parent.chapterPlan),
    c = p.chapters.find((x) => x.key === key && x.selected);
  if (!c) throw Error("chapter_not_selected");
  const original = parent.sources.find((s) => s.sourceId === c.sourceId)!,
    source = structuredClone(original),
    r = source.retrieval!;
  let body = "";
  r.segments = r.segments
    .filter((s) => c.fragmentKeys.includes(s.chunkKey))
    .map((s) => {
      const text = original.body.slice(s.contextStart, s.contextEnd);
      if (body) body += "\n\n";
      const start = body.length;
      body += text;
      return { ...s, contextStart: start, contextEnd: body.length };
    });
  source.body = body;
  source.bodySha256 = sha256(body);
  let used = 0,
    last = 0;
  for (const s of [...r.segments].sort(
    (a, b) => a.originalStart - b.originalStart,
  )) {
    used += Math.max(0, s.originalEnd - Math.max(last, s.originalStart));
    last = Math.max(last, s.originalEnd);
  }
  source.coverage = {
    originalCharacters: r.originalCharacters,
    usedCharacters: used,
  };
  return {
    schemaVersion: 3,
    promptVersion: "chapter-summary-v1",
    sources: [source],
    config: { language: parent.config.language, pointCount: 1 },
    chapterPlan: {
      ...p,
      phase: "summary",
      materials: p.materials.filter((x) => x.sourceId === c.sourceId),
      chapters: [c],
      guidance: undefined,
    },
  };
}
