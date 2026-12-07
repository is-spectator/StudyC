import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { GenerationError } from "../generation/types.js";
import { resolveReviewedMarketSource } from "../market-courses/catalogue.js";
import { bytesSha256 } from "../market-courses/packages.js";
import type { ReviewedMarketClassroomService } from "./reviewed-market-classrooms.js";
import { buildStudyCLessonHtml } from "../../../integrations/openmaic/lesson-bridge/bridge.mjs";

const metadataUrl = new URL("../../../integrations/openmaic/courses/fraction-garden.stage.json", import.meta.url);
const htmlUrl = new URL("../../course-packages/fraction-garden/1/reviewed-reference.html", import.meta.url);
// This channel identifier prevents accidental cross-session forwarding. It is not authentication.
export const nativeChannelNonce = (sessionId: string) => createHash("sha256").update(`studyc-native-v1:${sessionId}`).digest("hex");
export function nativeOrigin() {
  const raw = process.env.STUDYC_NATIVE_ORIGIN;
  if (!raw) throw new GenerationError("service_unavailable", "原生课堂服务尚未启动。");
  const url = new URL(raw);
  if (url.username || url.password || url.pathname !== "/" || url.search || url.hash
    || !(url.protocol === "https:" || url.protocol === "http:" && ["127.0.0.1", "localhost"].includes(url.hostname)))
    throw new GenerationError("service_unavailable", "原生课堂服务地址需要配置。");
  return url.origin;
}

/** Native playback owns its visuals; the existing StudyC session owns evidence and grading. */
export class NativeOpenMaicClassrooms {
  constructor(private readonly classrooms: ReviewedMarketClassroomService) {}
  async launch(user: string, id: string) {
    const session = await this.classrooms.get(user, id);
    if (session.source.courseId !== "fraction-garden" || session.source.version !== 1)
      throw new GenerationError("invalid_input", "这节课程尚未接入原生课堂。");
    const origin = nativeOrigin();
    return { runtime: "openmaic-native.v1", sessionId: session.id, nonce: nativeChannelNonce(session.id),
      url: `${origin}/studyc/classroom/${session.id}` };
  }
  async player(user: string, id: string) {
    const launch = await this.launch(user, id), session = await this.classrooms.get(user, id);
    // Verify the exact reviewed artifact before giving executable HTML to the native sandbox.
    const release = await resolveReviewedMarketSource(session.source);
    const asset = release.manifest.assets.find(a => a.path === "reviewed-reference.html");
    const html = await readFile(htmlUrl);
    if (!asset || asset.bytes !== html.length || asset.sha256 !== bytesSha256(html))
      throw new GenerationError("service_unavailable", "审核课程文件核验失败。");
    const original = JSON.parse(await readFile(metadataUrl, "utf8"));
    const stage = { ...original.stage, id: `studyc-${session.id}`, name: session.title };
    const scenes = original.scenes.map((scene: Record<string, any>, index: number) => ({ ...scene, id: `${stage.id}-scene-${index}`,
      stageId: stage.id, content: { ...scene.content, html: buildStudyCLessonHtml(html.toString("utf8"), { sessionId: session.id, nonce: launch.nonce }) } }));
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
