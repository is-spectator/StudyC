import { z } from "zod";
import { createHash } from "node:crypto";
import type {
  SourceSnapshot,
  GenerationSnapshot,
  GenerationCitation,
  GenerationResult,
} from "./types.js";
const digest = (s: string) => createHash("sha256").update(s).digest("hex");
const hash = z.string().regex(/^[a-f0-9]{64}$/),
  integer = z.number().int().min(0).max(1048576);
export const retrievalSourceSchema = z
  .object({
    schemaVersion: z.literal(1),
    strategy: z.enum(["lexical-cjk-v1","chapter-samples-v1"]),
    querySha256: hash,
    originalBodySha256: hash,
    originalCharacters: z.number().int().positive().max(1048576),
    selectionReason: z.enum(["matched", "fallback"]),
    segments: z
      .array(
        z
          .object({
            chunkKey: hash,
            originalStart: integer,
            originalEnd: integer,
            contextStart: integer,
            contextEnd: integer,
            textSha256: hash,
            uniqueInOriginal: z.literal(true),
          })
          .strict(),
      )
      .max(12),
  })
  .strict();
export type RetrievedSource = z.infer<typeof retrievalSourceSchema>;
export function validateRetrievedSource(source: SourceSnapshot) {
  const r = retrievalSourceSchema.parse(source.retrieval);
  let end = 0;
  const seen = new Set<string>();
  for (const s of r.segments) {
    if (
      s.contextStart < end ||
      s.contextEnd <= s.contextStart ||
      s.contextEnd > source.body.length ||
      s.originalEnd <= s.originalStart ||
      s.originalEnd > r.originalCharacters ||
      s.contextEnd - s.contextStart !== s.originalEnd - s.originalStart ||
      s.contextEnd - s.contextStart > 1200
    )
      throw Error("invalid_retrieval_range");
    const text = source.body.slice(s.contextStart, s.contextEnd);
    if (
      digest(text) !== s.textSha256 ||
      Array.from(text.replace(/\s/gu, "")).length < 12 ||
      /[\u0000\uD800-\uDFFF]/u.test(text) ||
      seen.has(s.chunkKey)
    )
      throw Error("invalid_retrieval_text");
    seen.add(s.chunkKey);
    end = s.contextEnd;
  }
  if (source.bodySha256 !== digest(source.body))
    throw Error("invalid_retrieval_hash");
  const ordered = [...r.segments].sort(
    (a, b) => a.originalStart - b.originalStart,
  );
  let covered = 0,
    lastEnd = 0;
  for (const segment of ordered) {
    covered += Math.max(
      0,
      segment.originalEnd - Math.max(segment.originalStart, lastEnd),
    );
    lastEnd = Math.max(lastEnd, segment.originalEnd);
  }
  if (
    !source.coverage ||
    source.coverage.originalCharacters !== r.originalCharacters ||
    source.coverage.usedCharacters !== covered
  )
    throw Error("invalid_retrieval_coverage");
  return r;
}
export function validateRetrievalAuthority(
  source: SourceSnapshot,
  original: string,
) {
  const r = validateRetrievedSource(source);
  if (
    digest(original) !== r.originalBodySha256 ||
    original.length !== r.originalCharacters
  )
    throw Error("retrieval_source_revoked");
  for (const s of r.segments) {
    const text = source.body.slice(s.contextStart, s.contextEnd);
    if (
      original.slice(s.originalStart, s.originalEnd) !== text ||
      original.indexOf(text) !== s.originalStart ||
      original.lastIndexOf(text) !== s.originalStart
    )
      throw Error("retrieval_original_mismatch");
  }
  return r;
}
/** v1 retains arbitrary uniquely matching literal quotes. v2 accepts only whole
 * frozen citable segments, so no synthetic join or unshown source span can pass. */
export function snapshotCitation(
  source: SourceSnapshot,
  quote: string,
): GenerationCitation {
  let start: number, end: number;
  if (source.retrieval) {
    const r = validateRetrievedSource(source),
      matches = r.segments.filter(
        (s) => source.body.slice(s.contextStart, s.contextEnd) === quote,
      );
    if (matches.length !== 1) throw Error("invalid_retrieval_citation");
    start = matches[0]!.originalStart;
    end = matches[0]!.originalEnd;
  } else {
    start = source.body.indexOf(quote);
    end = start + quote.length;
    if (start < 0 || source.body.indexOf(quote, start + 1) >= 0)
      throw Error("invalid_citation");
  }
  return {
    sourceId: source.sourceId,
    materialId: source.materialId,
    version: source.version,
    quote,
    start,
    end,
    page:
      source.pages.find((p) => p.start <= start && p.end >= end)?.page ?? null,
  };
}
export function validRetrievedSnapshot(snapshot: GenerationSnapshot) {
  if (
    snapshot.schemaVersion !== 2 || !!snapshot.chapterPlan ||
    !Array.isArray(snapshot.sources) ||
    snapshot.sources.length < 1 ||
    snapshot.sources.length > 5 ||
    new Set(snapshot.sources.map((s) => s.sourceId)).size !==
      snapshot.sources.length ||
    snapshot.sources.reduce((n, s) => n + Buffer.byteLength(s.body), 0) >
      32768 ||
    !snapshot.retrieval ||
    Object.keys(snapshot.retrieval).sort().join(",") !==
      "querySha256,strategy" ||
    snapshot.retrieval.strategy !== "lexical-cjk-v1" ||
    !("question" in snapshot.config) ||
    snapshot.retrieval.querySha256 !== digest(snapshot.config.question)
  )
    return false;
  try {
    for (const source of snapshot.sources) {
      const r = validateRetrievedSource(source);
      if (r.querySha256 !== snapshot.retrieval.querySha256) throw Error();
    }
    return true;
  } catch {
    return false;
  }
}
export function rawRetrievalResult(result: GenerationResult) {
  const convert = (x: any): any =>
    Array.isArray(x)
      ? x.map(convert)
      : x && typeof x === "object"
        ? Object.fromEntries(
            Object.entries(x)
              .filter(([k]) => k !== "schemaVersion")
              .map(([k, v]) => [
                k,
                k === "citations" && Array.isArray(v)
                  ? v.map((c) => ({ sourceId: c.sourceId, quote: c.quote }))
                  : convert(v),
              ]),
          )
        : x;
  return JSON.stringify(convert(result));
}
export const stableResult = (x: unknown): string =>
  Array.isArray(x)
    ? "[" + x.map(stableResult).join(",") + "]"
    : x && typeof x === "object"
      ? "{" +
        Object.entries(x)
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([k, v]) => JSON.stringify(k) + ":" + stableResult(v))
          .join(",") +
        "}"
      : JSON.stringify(x);
