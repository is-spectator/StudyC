import type { Db, Transaction } from "../db/db.js";
import type { SourceSnapshot } from "../generation/types.js";
import { MAX_SOURCE_BYTES, GenerationError } from "../generation/types.js";
import {
  MaterialIndexService,
  type IndexedMaterial,
} from "./material-index.js";
import { sha256, utf16Boundary } from "./material-chunks.js";
import {
  validateRetrievalAuthority,
  type RetrievedSource,
} from "../generation/retrieval-snapshot.js";
export const RETRIEVAL_POLICY = Object.freeze({
  strategy: "lexical-cjk-v1" as const,
  maxSources: 5,
  maxChunks: 12,
  maxPerSource: 8,
  maxTokens: 96,
  contextBytes: MAX_SOURCE_BYTES,
});
const stops = new Set([
  "what",
  "which",
  "when",
  "where",
  "why",
  "how",
  "does",
  "is",
  "are",
  "the",
  "and",
  "for",
  "from",
  "with",
  "this",
  "that",
  "have",
  "has",
  "please",
  "about",
  "in",
  "of",
  "to",
  "a",
  "an",
  "是什",
  "什么",
  "为何",
  "如何",
  "为什",
  "么是",
  "的是",
  "中的",
  "资料",
  "原文",
  "根据",
  "请问",
  "解释",
  "告诉",
  "一下",
  "关于",
  "这个",
  "哪些",
  "怎样",
  "是否",
]);
export function queryTerms(question: string) {
  const normalized = question.normalize("NFKC").toLocaleLowerCase("en-US"),
    out = new Set<string>();
  for (const m of normalized.matchAll(/[a-z0-9][a-z0-9_-]{1,40}/g))
    if (!stops.has(m[0])) out.add(m[0]);
  for (const m of normalized.matchAll(/[\p{Script=Han}]{2,}/gu)) {
    const chars = Array.from(m[0]);
    for (let i = 0; i < chars.length - 1; i++) {
      const token = chars[i]! + chars[i + 1]!;
      if (!stops.has(token)) out.add(token);
    }
  }
  return [...out].slice(0, RETRIEVAL_POLICY.maxTokens);
}
type Candidate = {
  source: number;
  chunk: number;
  start: number;
  end: number;
  text: string;
  key: string;
  score: number;
};
function uniqueSlice(
  doc: IndexedMaterial,
  chunk: number,
): Omit<Candidate, "source" | "score"> | null {
  const c = doc.chunks[chunk]!;
  let start = c.start,
    end = c.end;
  // Repeated sentences gain real neighbouring context, never a fabricated quote.
  for (let n = 0; n < 5; n++) {
    const text = doc.body.slice(start, end);
    if (
      Array.from(text.replace(/\s/gu, "")).length >= 12 &&
      text.length <= 1200 &&
      doc.body.indexOf(text) === start &&
      doc.body.lastIndexOf(text) === start
    )
      return {
        chunk,
        start,
        end,
        text,
        key: sha256(JSON.stringify([c.key, start, end, sha256(text)])),
      };
    let nextStart = utf16Boundary(doc.body, Math.max(0, start - 50)),
      nextEnd = utf16Boundary(doc.body, Math.min(doc.body.length, end + 50));
    if (c.page !== null) {
      const p = doc.pages.find((p) => p.page === c.page)!;
      nextStart = Math.max(p.start, nextStart);
      nextEnd = Math.min(p.end, nextEnd);
    }
    if (nextEnd - nextStart > 1200 || (nextStart === start && nextEnd === end))
      break;
    start = nextStart;
    end = nextEnd;
  }
  return null;
}
/** Pure ranking, only over the exact authorized version list supplied by the
 * controller. Quoted text itself is never normalized. */
export function selectRetrieval(docs: IndexedMaterial[], question: string) {
  const terms = queryTerms(question),
    all = docs.flatMap((d, source) =>
      d.chunks.map((c, chunk) => ({
        source,
        chunk,
        text: c.text.normalize("NFKC").toLocaleLowerCase("en-US"),
        heading: (c.heading ?? "").normalize("NFKC").toLocaleLowerCase("en-US"),
      })),
    ),
    df = new Map(
      terms.map((t) => [
        t,
        all.reduce((n, c) => n + (c.text.includes(t) ? 1 : 0), 0),
      ]),
    );
  const candidates: Candidate[] = all
    .map((c) => {
      let score = 0;
      for (const t of terms) {
        if (c.text.includes(t))
          score += Math.log(1 + all.length / (1 + (df.get(t) ?? 0)));
        if (c.heading.includes(t)) score += 0.25;
      }
      const literal = uniqueSlice(docs[c.source]!, c.chunk);
      return literal ? { source: c.source, ...literal, score } : null;
    })
    .filter((c): c is Candidate => !!c);
  const selected: Candidate[][] = docs.map(() => []),
    budget = Math.floor(RETRIEVAL_POLICY.contextBytes / docs.length);
  let count = 0;
  for (let source = 0; source < docs.length; source++) {
    const ranked = candidates
        .filter((c) => c.source === source)
        .sort((a, b) => b.score - a.score || a.start - b.start),
      positive = ranked.filter((c) => c.score > 0),
      pool = positive.length ? positive : ranked.slice(0, 1);
    let bytes = 0;
    for (const c of pool) {
      if (
        count >= RETRIEVAL_POLICY.maxChunks ||
        selected[source]!.length >=
          Math.min(
            RETRIEVAL_POLICY.maxPerSource,
            Math.floor(RETRIEVAL_POLICY.maxChunks / docs.length),
          )
      )
        break;
      if (
        selected[source]!.some(
          (s) =>
            (c.start >= s.start && c.end <= s.end) ||
            (s.start >= c.start && s.end <= c.end),
        )
      )
        continue;
      const next =
        Buffer.byteLength(c.text) + (selected[source]!.length ? 2 : 0);
      if (bytes + next > budget) continue;
      selected[source]!.push(c);
      bytes += next;
      count++;
    }
  }
  const querySha256 = sha256(question);
  const sources: SourceSnapshot[] = docs.map((d, i) => {
    const chosen = selected[i]!.sort((a, b) => a.start - b.start),
      segments: RetrievedSource["segments"] = [];
    let body = "";
    for (const c of chosen) {
      if (body) body += "\n\n";
      const start = body.length;
      body += c.text;
      segments.push({
        chunkKey: c.key,
        originalStart: c.start,
        originalEnd: c.end,
        contextStart: start,
        contextEnd: body.length,
        textSha256: sha256(c.text),
        uniqueInOriginal: true,
      });
    }
    // A non-citable literal preview keeps a malformed/repetitive source explicit;
    // no evidenceId will be issued for it and no model request is dispatched.
    if (!body)
      body = d.body.slice(
        0,
        utf16Boundary(d.body, Math.min(600, d.body.length)),
      );
    const retrieval: RetrievedSource = {
      schemaVersion: 1,
      strategy: RETRIEVAL_POLICY.strategy,
      querySha256,
      originalBodySha256: d.bodySha256,
      originalCharacters: d.body.length,
      selectionReason: chosen.some((c) => c.score > 0) ? "matched" : "fallback",
      segments,
    };
    let covered = 0,
      lastEnd = 0;
    for (const segment of segments) {
      covered += Math.max(
        0,
        segment.originalEnd - Math.max(lastEnd, segment.originalStart),
      );
      lastEnd = Math.max(lastEnd, segment.originalEnd);
    }
    const source: SourceSnapshot = {
      sourceId: "s" + (i + 1),
      materialId: d.materialId,
      version: d.version,
      title: d.title,
      body,
      bodySha256: sha256(body),
      sourceFileId: d.sourceFileId,
      pages: d.pages,
      pageProvenance: d.pageProvenance,
      coverage: {
        originalCharacters: d.body.length,
        usedCharacters: covered,
      },
      retrieval,
    };
    validateRetrievalAuthority(source, d.body);
    return source;
  });
  if (
    sources.reduce((n, s) => n + Buffer.byteLength(s.body), 0) >
    MAX_SOURCE_BYTES
  )
    throw new GenerationError("invalid_input", "本轮检索片段超过上下文上限。");
  return {
    sources,
    retrieval: { strategy: RETRIEVAL_POLICY.strategy, querySha256 },
  };
}
export class MaterialRetrievalService {
  constructor(private db: Db) {}
  async snapshot(
    q: Transaction,
    user: string,
    set: string,
    wanted: { materialId: string; version: number }[],
    question: string,
  ) {
    if (
      !wanted.length ||
      wanted.length > 5 ||
      new Set(wanted.map((s) => s.materialId)).size !== wanted.length
    )
      throw new GenerationError("invalid_input", "请选择最多5份不同资料。");
    const docs: IndexedMaterial[] = [];
    for (const source of wanted)
      docs.push(
        await new MaterialIndexService(this.db).ensureInTransaction(
          q,
          user,
          set,
          source.materialId,
          source.version,
          { currentOnly: true },
        ),
      );
    return selectRetrieval(docs, question);
  }
}
