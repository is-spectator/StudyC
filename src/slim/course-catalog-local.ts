import { appStorage } from "../lib/account-storage.ts";
import { isMarketCourseId } from "./course-market-api.ts";
import { clearMarketStart, readMarketStart, saveMarketStart } from "./course-market-local.ts";
import { catalogStartCourseId, validCatalogStart, type CatalogStart } from "./course-catalog-api.ts";
const key = (courseId: string) => `sf-k12:course-catalog:v1:start:${courseId}`;
export function readCatalogStart(courseId: string): CatalogStart | null {
  if (isMarketCourseId(courseId)) { const input = readMarketStart(courseId); return input ? { runtime: "legacy", input } : null; }
  try { const value: unknown = JSON.parse(appStorage.getItem(key(courseId)) ?? "null"); return validCatalogStart(value) && value.runtime === "reviewed_market" && catalogStartCourseId(value) === courseId ? value : null; } catch { return null; }
}
/** Keep the complete source and request ID until the server confirms its receipt. */
export function saveCatalogStart(value: CatalogStart): boolean {
  if (!validCatalogStart(value)) return false;
  if (value.runtime === "legacy") return saveMarketStart(value.input);
  const courseId = catalogStartCourseId(value), old = readCatalogStart(courseId);
  if (old && JSON.stringify(old) !== JSON.stringify(value)) return false;
  try { const raw = JSON.stringify(value); appStorage.setItem(key(courseId), raw); return appStorage.getItem(key(courseId)) === raw; } catch { return false; }
}
export function clearCatalogStart(value: CatalogStart) {
  if (value.runtime === "legacy") { clearMarketStart(value.input); return; }
  const courseId = catalogStartCourseId(value);
  if (readCatalogStart(courseId)?.input.clientRequestId === value.input.clientRequestId) appStorage.removeItem(key(courseId));
}
