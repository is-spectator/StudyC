import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";

// These pins describe only the reviewed input of PA-03. Replacing any of the
// four examples, the compiled lesson or the player requires a new review.
export const pins = {
  planSha256: "36177a91db9e779988fe6f93b97b9eb2be7bf7be96236bcb06820bc7f1abcebc",
  compilerCommit: "ccb424d538bc52dc4e18525c9d6036f7b2fd0e7d",
  playerSha256: "559006f2d3bc69651f5bb710b4cdac6434f2d5d9111c309819d21619de0cc5bc",
  // Exported template with the real title but with the JSON payload replaced by {}.
  shell: "7b34eacf5472a70e6251bf2bf17d13cc5c65e655be41a9aa879da4359c479368",
  // compileFractions(...).data without the two sets of audio fields.
  data: "857c29a6dbafaf28e2cf324a38b7dbe7101b397a6440b2e391ca6e40ca850c38",
  variationFingerprints: [
    "1f9c99cf00927aa9314cf51a571b8ca18a59e7ffa879dd696f27f9e170116a30",
    "9b5fbefc8c81e5611713a57dec01ec21cccfe4a39ed0bccbfdd72ed4ac59bab5",
    "7b1f2fe4580578d6beaf3cb8c8f9810b3949b94deef2ad3fc9c8947b81ad2d33",
    "b9a9d05533c6ce17a938edc36a0ceee0704807ec34cbd3fb2106c5f8c40231f5",
  ],
} as const;
export const digest = (bytes: string | Buffer) => createHash("sha256").update(bytes).digest("hex");
export const sha = z.string().regex(/^[a-f0-9]{64}$/);
export const mode = z.enum(["sponsored", "direct"]);
const voice = { model: "qwen-audio-3.1-tts-plus", voice: "longanfengyue_v3.1" };
function audioRecord(channel: z.infer<typeof mode>) {
  return { provider: "bailian", mode: channel, clips: 12, embedded: true,
    ...(channel === "direct" ? voice : {}) } as const;
}
const commonAudio = { provider: z.literal("bailian"), clips: z.literal(12), embedded: z.literal(true) };
const audio = z.discriminatedUnion("mode", [
  z.strictObject({ ...commonAudio, mode: z.literal("sponsored") }),
  z.strictObject({ ...commonAudio, mode: z.literal("direct"), model: z.literal(voice.model), voice: z.literal(voice.voice) }),
]);
const candidate = z.strictObject({
  sha256: sha, version: z.int().positive(), planSha256: z.literal(pins.planSha256),
  compilerCommit: z.literal(pins.compilerCommit), playerSha256: z.literal(pins.playerSha256),
  courseId: z.literal("fraction-bottles"), courseVersion: z.literal(1),
  stepId: z.literal("fraction-bottles:transfer"), trigger: z.literal("value_incorrect"),
  variationFingerprints: z.array(sha).refine(list => isDeepStrictEqual(list, pins.variationFingerprints)),
  durationMs: z.int().positive().max(720000), audio,
  scriptHashes: z.array(z.string().regex(/^sha256-[A-Za-z0-9+/]{43}=$/)).length(2),
});
export const reviewer = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$/);
const release = candidate.extend({
  status: z.enum(["approved", "revoked"]),
  review: z.strictObject({ reviewer, approvedAt: z.iso.datetime({ precision: 3 }) }),
});
export const registry = z.strictObject({
  schemaVersion: z.literal(1), current: sha.nullable(), releases: z.array(release),
}).refine(({ current, releases }) => new Set(releases.map(r => r.sha256)).size === releases.length
  && new Set(releases.map(r => r.version)).size === releases.length
  && (current === null || releases.some(r => r.sha256 === current && r.status === "approved")));
export type Registry = z.infer<typeof registry>;
export const candidateSchema = candidate;

// Both reports have to agree with the locked preflight, including the destination.
// The compiler can return JSON and create partial HTML even when the exit code is 2.
export function validateReport(actual: unknown, snapshot: Record<string, unknown>, channel: z.infer<typeof mode>, output: string | null) {
  const expected = { ...snapshot, output, audio: {
    ...audioRecord(channel), unique: 8, characters: 168, embedded: output !== null,
  } };
  if (!isDeepStrictEqual(actual, expected)) throw Error("release_report_mismatch");
}

const wavPrefix = "data:audio/wav;base64,";
function wavSeconds(source: unknown) {
  if (typeof source !== "string" || !source.startsWith(wavPrefix) || source.length > 3_841_000) throw Error("missing_clip");
  const b64 = source.slice(wavPrefix.length);
  const bytes = Buffer.from(b64, "base64");
  // Pinned Bailian adapter writes seekable 24 kHz mono 16-bit PCM.
  if (bytes.length < 2444 || bytes.length > 2_880_044 || bytes.length % 2 || bytes.toString("base64") !== b64
    || bytes.toString("latin1", 0, 4) !== "RIFF" || bytes.readUInt32LE(4) !== bytes.length - 8
    || bytes.toString("hex", 8, 40) !== "57415645666d74201000000001000100c05d000080bb00000200100064617461"
    || bytes.readUInt32LE(40) !== bytes.length - 44) throw Error("bad_clip");
  return (bytes.length - 44) / 48000;
}

// Independently check the bytes that will be served, not just the export report.
// Remove only the two exact audio projections before comparing every other byte.
export function inspectHtml(bytes: Buffer, expected: { shell: string; data: string } = pins) {
  const html = bytes.toString("utf8");
  const marker = '<script type="application/json" id="lesson-data">';
  const at = html.indexOf(marker) + marker.length, end = html.indexOf("</script>", at);
  if (at < marker.length || end < at || !Buffer.from(html).equals(bytes)) throw Error("incomplete_document");
  const shell = html.slice(0, at) + "{}" + html.slice(end);
  if (digest(shell) !== expected.shell) throw Error("player_mismatch");
  const text = html.slice(at, end);
  const data = JSON.parse(text);
  const canonical = JSON.stringify(data).replaceAll("<", "\\u003c").replaceAll(">", "\\u003e").replaceAll("&", "\\u0026");
  if (text !== canonical) throw Error("noncanonical_data");
  const lesson = data.questions[0].lesson;
  let seconds = 0;
  for (const part of [lesson.course, lesson]) {
    const { narration, clipSeconds } = part;
    if (!Array.isArray(clipSeconds) || clipSeconds.length !== 6 || !narration
      || Array.isArray(narration) || Object.keys(narration).length !== 6) throw Error("missing_clips");
    for (const [i, duration] of clipSeconds.entries()) {
      const actual = wavSeconds(narration[i]);
      if (duration !== actual) throw Error("bad_duration");
      seconds += actual;
    }
    delete part.narration;
    delete part.clipSeconds;
  }
  if (digest(JSON.stringify(data)) !== expected.data) throw Error("lesson_mismatch");
  const scriptHashes = [...shell.matchAll(/<script(?: type="module")?>([\s\S]*?)<\/script>/g)]
    .map(m => "sha256-" + createHash("sha256").update(m[1]!.replace(/\r\n?/g, "\n")).digest("base64"));
  return { sha256: digest(bytes), durationMs: Math.round(seconds * 1000), scriptHashes };
}

export function describeCandidate(bytes: Buffer, version: number, channel: z.infer<typeof mode>) {
  return candidate.parse({
    ...inspectHtml(bytes), version, courseId: "fraction-bottles", courseVersion: 1,
    stepId: "fraction-bottles:transfer", trigger: "value_incorrect",
    planSha256: pins.planSha256, compilerCommit: pins.compilerCommit, playerSha256: pins.playerSha256,
    variationFingerprints: pins.variationFingerprints, audio: audioRecord(channel),
  });
}

type Update = { action: "approve"; candidate: z.infer<typeof candidate>; reviewer: string }
  | { action: "activate" | "revoke"; sha256: string } | { action: "disable" };
export function transition(raw: Registry, change: Update): Registry {
  const next = registry.parse(raw);
  if (change.action === "disable") next.current = null;
  else if (change.action === "approve") {
    // Approval never switches traffic. A revoked digest cannot be re-enrolled.
    next.releases.push({ ...candidate.parse(change.candidate), status: "approved",
      review: { reviewer: reviewer.parse(change.reviewer), approvedAt: new Date().toISOString() } });
  } else {
    const target = next.releases.find(r => r.sha256 === change.sha256 && r.status === "approved");
    if (!target) throw Error("not_approved");
    if (change.action === "activate") next.current = target.sha256;
    else {
      target.status = "revoked";
      if (next.current === target.sha256) next.current = null;
    }
  }
  return registry.parse(next);
}
