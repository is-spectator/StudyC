import {
  parseStudyRoute,
  studySetPath,
  type StudyRoute,
} from "../study/routes.ts";

const enabled = new Set([
  "home",
  "sets",
  "set",
  "materials",
  "material",
  "plans",
  "chat",
]);
const uuid =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export type SlimRoute = StudyRoute
  | {kind: 'learner'}
  | {kind: 'market'; courseId?: string}
  | {kind: 'classrooms'}
  | {kind: 'classroom'; sessionId: string};
/** The Slim build exposes the original StudyC pages, including their nested document views. */
export function parseSlimRoute(path: string): SlimRoute {
  if (
    !path.startsWith("/") ||
    path.startsWith("//") ||
    /[\\\u0000-\u001f]/.test(path)
  )
    return { kind: "not-found" };
  const url = new URL(path, "https://study.clyna.ai"),
    space = url.searchParams.get("space");
  const pathname = url.pathname.replace(/\/+$/, '') || '/';
  if (pathname === '/platform/learner') return {kind: 'learner'};
  if (pathname === '/platform/market') return {kind: 'market'};
  if (pathname === '/platform/courses') return {kind: 'classrooms'};
  const market = /^\/platform\/market\/([a-z][a-z0-9-]{0,79})$/.exec(pathname);
  if (market) return {kind: 'market', courseId: market[1]};
  const classroom = /^\/platform\/classroom\/([^/]+)$/.exec(pathname);
  if (classroom && uuid.test(classroom[1])) return {kind: 'classroom', sessionId: classroom[1].toLowerCase()};
  if (
    space &&
    uuid.test(space) &&
    ["/", "/materials", "/plan", "/chat"].includes(url.pathname)
  ) {
    const root = studySetPath(space),
      query = new URLSearchParams();
    if (url.searchParams.get("upload") === "1") query.set("upload", "1");
    const job = url.searchParams.get("plan"),
      thread = url.searchParams.get("thread");
    if (job && uuid.test(job) && url.pathname === "/plan")
      query.set("slimJob", job);
    const course = url.searchParams.getAll("reviewedCourse");
    if (url.pathname === "/plan" && course.length) {
      for (const value of course) query.append("reviewedCourse", value);
    }
    if (url.pathname === "/plan") for (const key of ["lessonSession", "lessonView"]) for (const value of url.searchParams.getAll(key)) query.append(key, value);
    const suffix =
      url.pathname === "/materials"
        ? "/materials"
        : url.pathname === "/plan"
          ? "/study-plan"
          : url.pathname === "/chat"
            ? "/chat/" + (thread && uuid.test(thread) ? thread : "new")
            : "";
    return {
      kind: "redirect",
      path: root + suffix + (query.size ? "?" + query : ""),
    };
  }
  const route = parseStudyRoute(path);
  if (route.kind === "home") return { kind: "sets" };
  if (route.kind === "redirect")
    return enabled.has(parseStudyRoute(route.path).kind)
      ? route
      : { kind: "not-found" };
  return enabled.has(route.kind) ? route : { kind: "not-found" };
}

export function isSlimPage(path: string): boolean {
  const route = parseSlimRoute(path);
  return route.kind !== "not-found";
}
