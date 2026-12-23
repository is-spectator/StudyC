import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { GenerationError } from "../generation/types.js";
import { resolveReviewedMarketSource } from "../market-courses/catalogue.js";
import { bytesSha256 } from "../market-courses/packages.js";
import type { ReviewedMarketClassroomService } from "./reviewed-market-classrooms.js";
import { buildStudyCLessonHtml } from "../../../integrations/openmaic/lesson-bridge/bridge.mjs";

// Code-owned routes only; arbitrary course IDs never become filesystem paths.
const nativeAssets = {
  "fraction-garden": { metadata: new URL("../../../integrations/openmaic/courses/fraction-garden.stage.json", import.meta.url), html: new URL("../../course-packages/fraction-garden/1/reviewed-reference.html", import.meta.url) },
  "fraction-bottles": { metadata: new URL("../../../integrations/openmaic/courses/fraction-bottles.stage.json", import.meta.url), html: new URL("../../course-packages/fraction-bottles/1/reviewed-reference.html", import.meta.url) },
} as const;
// This channel identifier prevents accidental cross-session forwarding. It is not authentication.
export const nativeChannelNonce = (sessionId: string) => createHash("sha256").update(`studyc-native-v1:${sessionId}`).digest("hex");
export function nativeOrigin() {
  const raw = process.env.STUDYC_NATIVE_ORIGIN;
  if (!raw || !URL.canParse(raw)) throw new GenerationError("service_unavailable", "原生课堂服务尚未启动。");
  const url = new URL(raw);
  if (url.username || url.password || url.pathname !== "/" || url.search || url.hash
    || !(url.protocol === "https:" || url.protocol === "http:" && ["127.0.0.1", "localhost"].includes(url.hostname)))
    throw new GenerationError("service_unavailable", "原生课堂服务地址需要配置。");
  return url.origin;
}

/** Probe the private Next listener without user headers or cookies. A static
 * gateway fallback or a redirect must never be mistaken for a heartbeat. */
export async function nativeAvailable(transport: typeof fetch = fetch): Promise<boolean> {
  try {
    const origin = new URL(nativeOrigin());
    const port = process.env.STUDYC_NATIVE_HEALTH_PORT
      ?? (origin.protocol === "http:" ? origin.port : "3312");
    if (!/^[1-9]\d{3,4}$/.test(port) || Number(port) < 1024 || Number(port) > 65535 || port === "3310") return false;
    const response = await transport(`http://127.0.0.1:${port}/api/health`, {
      redirect: "error", signal: AbortSignal.timeout(2000), credentials: "omit",
    });
    if (response.status !== 200 || !/^application\/json(?:;|$)/i.test(response.headers.get("content-type") ?? "")) {
      await response.body?.cancel();
      return false;
    }
    const body = await response.json() as { success?: unknown; status?: unknown };
    return body?.success === true && body.status === "ok";
  } catch {
    return false;
  }
}

/** Native playback owns its visuals; the existing StudyC session owns evidence and grading. */
export class NativeOpenMaicClassrooms {
  constructor(private readonly classrooms: ReviewedMarketClassroomService) {}
  async launch(user: string, id: string) {
    const session = await this.classrooms.get(user, id);
    if (!Object.hasOwn(nativeAssets, session.source.courseId) || session.source.version !== 1)
      throw new GenerationError("invalid_input", "这节课程尚未接入原生课堂。");
    const origin = nativeOrigin();
    return { runtime: "openmaic-native.v1", sessionId: session.id, nonce: nativeChannelNonce(session.id),
      url: `${origin}/studyc/classroom/${session.id}` };
  }
  async player(user: string, id: string) {
    const launch = await this.launch(user, id), session = await this.classrooms.get(user, id);
    // Verify the exact reviewed artifact before giving executable HTML to the native sandbox.
    const release = await resolveReviewedMarketSource(session.source);
    const files = nativeAssets[session.source.courseId as keyof typeof nativeAssets];
    const asset = release.manifest.assets.find(a => a.path === "reviewed-reference.html");
    const html = await readFile(files.html);
    if (!asset || asset.bytes !== html.length || asset.sha256 !== bytesSha256(html))
      throw new GenerationError("service_unavailable", "审核课程文件核验失败。");
    const original = JSON.parse(await readFile(files.metadata, "utf8"));
    const stage = { ...original.stage, id: `studyc-${session.id}`, name: session.title };
    const scenes = original.scenes.map((scene: Record<string, any>, index: number) => ({ ...scene, id: `${stage.id}-scene-${index}`,
      stageId: stage.id, content: { ...scene.content, html: buildStudyCLessonHtml(html.toString("utf8"), { sessionId: session.id, nonce: launch.nonce, reviewedSha256: asset.sha256 }) } }));
    return { ...launch, stage, scenes, dslVersion: original.dslVersion, session };
  }
  async context(user: string, id: string) {
    const aiContext = await this.classrooms.getAiContext(user, id);
    const session = await this.classrooms.get(user, id);
    if (session.version !== aiContext.sessionVersion)
      throw new GenerationError("version_conflict", "课堂已经变化，请重新提问。");
    return { session, aiContext };
  }
}
