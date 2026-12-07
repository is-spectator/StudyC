import test from "node:test";
import assert from "node:assert/strict";
import { setStorageAccount } from "../lib/account-storage.ts";
import { readCatalogStart, saveCatalogStart, clearCatalogStart } from "./course-catalog-local.ts";
import { createCourseCatalogApi } from "./course-catalog-api.ts";
import { readMarketStart } from "./course-market-local.ts";
import { cmCourse, cmIds } from "./course-market-fixtures.mjs";
import { catalogReviewedCourse } from "./course-catalog-fixtures.mjs";
const data = new Map();
Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem: k => data.get(k) ?? null, setItem: (k, v) => data.set(k, v), removeItem: k => data.delete(k), key: i => [...data.keys()][i] ?? null, get length() { return data.size; } } });
const start = { runtime: "reviewed_market", input: { clientRequestId: cmIds.request, source: catalogReviewedCourse().source } };
test("lost-response retries preserve the source and request ID, and cannot be overwritten by another click", async () => {
  setStorageAccount(cmIds.user); data.clear(); assert.equal(saveCatalogStart(start), true);
  await assert.rejects(createCourseCatalogApi(async () => { throw Error("network interrupted"); }).start(start));
  const pending = readCatalogStart("fraction-garden"); assert.deepEqual(pending, start);
  assert.equal(saveCatalogStart({ ...start, input: { ...start.input, clientRequestId: cmIds.other } }), false);
  assert.equal(saveCatalogStart({ ...start, input: { ...start.input, source: { ...start.input.source, version: 2 } } }), false);
  clearCatalogStart({ ...start, input: { ...start.input, clientRequestId: cmIds.other } }); assert.deepEqual(readCatalogStart("fraction-garden"), start);
  clearCatalogStart(pending); assert.equal(readCatalogStart("fraction-garden"), null);
});
test("native pending operations remain account-scoped and legacy pending storage is reused", () => {
  setStorageAccount(cmIds.user); data.clear(); saveCatalogStart(start);
  const legacy = { runtime: "legacy", input: { clientRequestId: cmIds.other, courseId: cmCourse().id } };
  assert.equal(saveCatalogStart(legacy), true); assert.deepEqual(readMarketStart(cmCourse().id), legacy.input);
  setStorageAccount(cmIds.other); assert.equal(readCatalogStart("fraction-garden"), null); assert.equal(readCatalogStart(cmCourse().id), null);
  setStorageAccount(cmIds.user); assert.deepEqual(readCatalogStart("fraction-garden"), start); assert.deepEqual(readCatalogStart(cmCourse().id), legacy);
  clearCatalogStart(legacy); assert.equal(readMarketStart(cmCourse().id), null);
});
