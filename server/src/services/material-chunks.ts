import { createHash } from "node:crypto";
export const MATERIAL_INDEX_VERSION = "utf16-literal-chunks-v1" as const;
export const CHUNK_LIMITS = Object.freeze({
  size: 1000,
  overlap: 120,
  maxChunks: 4096,
  maxHeadings: 512,
});
export type PageRange = { page: number; start: number; end: number };
export type MaterialChunk = {
  ordinal: number;
  key: string;
  start: number;
  end: number;
  text: string;
  sha256: string;
  page: number | null;
  heading: string | null;
};
export const sha256 = (value: string) =>
  createHash("sha256").update(value).digest("hex");
export const utf16Boundary = (body: string, n: number) =>
  n > 0 && n < body.length && /[\uDC00-\uDFFF]/.test(body[n]!) ? n - 1 : n;
export function validatePageRanges(body: string, pages: PageRange[]) {
  let end = 0,
    last = 0;
  for (const p of pages) {
    if (
      !Number.isInteger(p.page) ||
      p.page <= last ||
      p.page > 30 ||
      !Number.isInteger(p.start) ||
      !Number.isInteger(p.end) ||
      p.start < end ||
      p.end < p.start ||
      p.end > body.length ||
      utf16Boundary(body, p.start) !== p.start ||
      utf16Boundary(body, p.end) !== p.end
    )
      throw Error("invalid_original_pages");
    end = p.end;
    last = p.page;
  }
}
export function chunkMaterial(
  materialId: string,
  version: number,
  body: string,
  pages: PageRange[] = [],
) {
  if (
    !body.length ||
    Buffer.byteLength(body) > 1048576 ||
    /[\u0000\uD800-\uDFFF]/u.test(body)
  )
    throw Error("body_not_indexable");
  validatePageRanges(body, pages);
  const headings: { start: number; title: string }[] = [];
  let detected = 0;
  const pattern =
    /^(?:#{1,6}[ \t]+[^\r\n]+|第[一二三四五六七八九十百零〇0-9]+(?:章|节|单元)[^\r\n]*|chapter[ \t]+\d+[^\r\n]*|\d+(?:\.\d+){0,3}[.、][ \t]+[^\r\n]+)$/gimu;
  for (const m of body.matchAll(pattern)) {
    detected++;
    if (headings.length < CHUNK_LIMITS.maxHeadings) {
      const title = m[0].trim();
      headings.push({
        start: m.index,
        title: title.slice(0, utf16Boundary(title, 160)),
      });
    }
  }
  const zones = [
      ...new Set([
        0,
        body.length,
        ...pages.flatMap((p) => [p.start, p.end]),
        ...headings.map((h) => h.start),
      ]),
    ].sort((a, b) => a - b),
    chunks: MaterialChunk[] = [];
  const fullHash = sha256(body);
  let headingIndex = -1;
  for (let zone = 0; zone < zones.length - 1; zone++) {
    const from = zones[zone]!,
      to = zones[zone + 1]!;
    while (
      headingIndex + 1 < headings.length &&
      headings[headingIndex + 1]!.start <= from
    )
      headingIndex++;
    for (let start = from; start < to; ) {
      const end = utf16Boundary(body, Math.min(to, start + CHUNK_LIMITS.size));
      if (end <= start) throw Error("invalid_chunk_boundary");
      const text = body.slice(start, end),
        ordinal = chunks.length,
        page =
          pages.find((p) => start >= p.start && end <= p.end)?.page ?? null;
      const key = sha256(
        JSON.stringify([
          MATERIAL_INDEX_VERSION,
          materialId.toLowerCase(),
          version,
          fullHash,
          ordinal,
          start,
          end,
        ]),
      );
      chunks.push({
        ordinal,
        key,
        start,
        end,
        text,
        sha256: sha256(text),
        page,
        heading: headingIndex >= 0 ? headings[headingIndex]!.title : null,
      });
      if (chunks.length > CHUNK_LIMITS.maxChunks) throw Error("chunk_limit");
      if (end === to) break;
      start = Math.max(
        start + 1,
        utf16Boundary(body, end - CHUNK_LIMITS.overlap),
      );
    }
  }
  const manifestHash = sha256(
    JSON.stringify(
      chunks.map((c) => [
        c.ordinal,
        c.key,
        c.start,
        c.end,
        c.sha256,
        c.page,
        c.heading,
      ]),
    ),
  );
  return {
    chunks,
    bodySha256: fullHash,
    bodyUtf16Length: body.length,
    chunkSetSha256: manifestHash,
    warnings: {
      detectedHeadings: detected,
      retainedHeadings: headings.length,
      omittedHeadings: detected - headings.length,
    },
  };
}
