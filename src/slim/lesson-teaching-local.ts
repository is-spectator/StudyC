import { appStorage } from "../lib/account-storage.ts";
import { isCourseId } from "./reviewed-course-api.ts";

/** Only immutable request identity is cached; no model prose, card or answer. */
export type PendingTeachingOperation = { schema: 1; sessionId: string; stepId: string; kind: "create" | "retry" | "apply" | "cancel"; clientRequestId: string; expectedSessionVersion: number; turnId: string | null };
const key = (sessionId: string) => `sf-k12:lesson-teaching-operation:${sessionId}`;
function valid(v: unknown, sessionId: string): v is PendingTeachingOperation {
  if (!v || typeof v !== "object" || Array.isArray(v)) return false;
  const x = v as PendingTeachingOperation;
  return Object.keys(x).length === 7 && x.schema === 1 && isCourseId(sessionId) && x.sessionId === sessionId &&
    typeof x.stepId === "string" && /^(?:D0[1-4]|G0[1-6]|I0[1-4]|R0[12])$/.test(x.stepId) &&
    ["create", "retry", "apply", "cancel"].includes(x.kind) && isCourseId(x.clientRequestId) && Number.isSafeInteger(x.expectedSessionVersion) && x.expectedSessionVersion >= 1 && x.expectedSessionVersion < 2147483647 &&
    (x.kind === "create" ? x.turnId === null : isCourseId(x.turnId));
}
export function readTeachingOperation(sessionId: string): PendingTeachingOperation | null {
  try { const v: unknown = JSON.parse(appStorage.getItem(key(sessionId)) ?? "null"); return valid(v, sessionId) ? v : null; } catch { return null; }
}
export function saveTeachingOperation(value: PendingTeachingOperation): boolean {
  if (!valid(value, value.sessionId)) return false;
  try { const raw = JSON.stringify(value); appStorage.setItem(key(value.sessionId), raw); return appStorage.getItem(key(value.sessionId)) === raw; } catch { return false; }
}
/** Do not remove an operation replaced by a second window while this request waited. */
export function clearTeachingOperation(value: PendingTeachingOperation) {
  try {
    const current = readTeachingOperation(value.sessionId);
    if (current?.clientRequestId === value.clientRequestId && current.kind === value.kind) appStorage.removeItem(key(value.sessionId));
  } catch { /* Keep the original request recoverable if storage cannot remove it. */ }
}
