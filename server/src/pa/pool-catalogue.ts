import { readFile } from "node:fs/promises";
import { z } from "zod";
import { resolveReviewedMarketSource } from "../market-courses/catalogue.js";
import { sha256Schema } from "../market-courses/contracts.js";
import { bytesSha256 } from "../market-courses/packages.js";

// Editorial approval is a separate code-reviewed pin, never part of candidate JSON.
// Preserve the pin with status "retired" on withdrawal. Only a new release can replace it.
export const poolReviewSchema = z.strictObject({
  version: z.literal(1), reviewId: z.string().trim().min(1).max(120),
  status: z.enum(["approved", "retired"]), contentSha256: sha256Schema,
});
const review: z.infer<typeof poolReviewSchema> | null = null;

async function readContent(path: string, digest?: string): Promise<unknown> {
  const bytes = await readFile(new URL(path, import.meta.url));
  if (digest && bytesSha256(bytes) !== digest) throw Error("pa_pool_source_changed");
  return JSON.parse(bytes.toString("utf8"));
}

/** Fixed, server-only inputs. Works from src/pa and dist/pa. No user data or remote fetch. */
export async function readPaPoolSources() {
  const release = await resolveReviewedMarketSource({
    kind: "reviewed_market_course", courseId: "fraction-bottles", releaseId: "fraction-bottles-v1",
    version: 1, contentSha256: "13c367f9f45566e81bebe8ac831392da1bea635440ed126c654b3e36fb590487",
  });
  const candidate = await readContent("../../pa-content/measurement-v1.json");
  // PA-03 preflight covers the entire sequence, even when PA-08 playback is disabled.
  const lesson = await readContent("../../supplements/fraction-division/v1/preflight.json",
    "9e7e965c0bb966b15a1cf82894987019cc3115826ecd37b20e0a75efa102cf12");
  return { candidate, review, classroom: release.manifest, lesson };
}
