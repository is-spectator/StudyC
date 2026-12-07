import { afterEach, describe, expect, it } from "vitest";
import { cp, mkdtemp, readFile, rm, symlink, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { courseInputSourceSchema, courseContextRequestSchema } from "../src/openmaic/context-contracts.js";
import { reviewedCoursePackageSchema } from "../src/market-courses/contracts.js";
import { gradeReviewedMarketTask, listReviewedMarketCourses, resolveReviewedMarketSource } from "../src/market-courses/catalogue.js";
import { inspectCoursePackage, loadPinnedCoursePackage, packageContentHash, projectReviewedMarketCourse } from "../src/market-courses/packages.js";

const directory = fileURLToPath(new URL("../course-packages/fraction-garden/1", import.meta.url));
const fixturePath = new URL("../../src/slim/fixtures/reviewed-fraction-market.json", import.meta.url);
const source = { kind: "reviewed_market_course", courseId: "fraction-garden", releaseId: "fraction-garden-v1", version: 1,
  contentSha256: "d36ec6351a9f75c50dc0252a3c698a481e18245f28dccaf5af9dc132d345e488" } as const;
const folders: string[] = [];
async function candidate() {
  const folder = await mkdtemp(join(tmpdir(), "studyc-market-package-"));
  folders.push(folder); await cp(directory, folder, { recursive: true }); return folder;
}
afterEach(async () => { await Promise.all(folders.splice(0).map(p => rm(p, { recursive: true, force: true }))); });

describe("MKT-001 reviewed release boundary", () => {
  it("loads the actual OpenMAIC generation and reviewed classroom by their original byte hashes", async () => {
    const release = await resolveReviewedMarketSource(source);
    expect(release.manifest.provenance).toMatchObject({ engine: "OpenMAIC", editedAfterGeneration: true, generationRunId: "run-AmjTV5_J0LDAO0LT" });
    expect(release.manifest.assets.find(a => a.role === "reviewed_reference")?.sha256).toBe("d83c3c5dfd6cc50e4164fecb6b2c983ecf615e1e32de3dc115aaecc7eb666953");
    expect(release.manifest.assets.find(a => a.role === "generated_reference")?.sha256).toBe("b26e796aee72f9813cc2e23de626c776a66b0748008cb653de60dc389b63ed0e");
    expect(packageContentHash(release.manifest)).toBe(source.contentSha256);
  });

  it("projects only market metadata, compatible with the browser fixture, without a pretend apply capability", async () => {
    const courses = await listReviewedMarketCourses();
    const fixture = JSON.parse(await readFile(fixturePath, "utf8"));
    expect(courses.find(c => c.id === "fraction-garden")).toEqual(fixture);
    expect(courses.find(c => c.id === "fraction-garden")).toMatchObject({ level: "六年级上册", coverKind: "fraction_area", availability: "integration_pending" });
    expect(courses.find(c => c.id === "fraction-bottles")).toMatchObject({ level: "六年级上册", coverKind: "fraction_bottles", availability: "integration_pending" });
    const summary = JSON.stringify(courses);
    for (const privateKey of ["tasks", "hints", "assets", "packageDirectory", "selectedCells", "generationRunId", "learnerId", "materialId"])
      expect(summary).not.toContain(`"${privateKey}"`);
    expect(summary).not.toContain("localhost");
  });

  it("rejects altered content even when the package declares itself reviewed and recomputes its own hash", async () => {
    const folder = await candidate(), data = JSON.parse(await readFile(join(folder, "manifest.json"), "utf8"));
    data.tasks[1].partPortion.numerator = 2; data.tasks[1].partPortion.denominator = 3;
    // Semantic validation also rejects a task whose diagrams no longer match its operands.
    await writeFile(join(folder, "manifest.json"), JSON.stringify(data));
    await expect(inspectCoursePackage(folder)).rejects.toThrow();
    data.tasks[1].partPortion = { numerator: 1, denominator: 2 };
    data.tasks[1].hints[0].text = "换了一条未经审核的提示";
    await writeFile(join(folder, "manifest.json"), JSON.stringify(data));
    const inspected = await inspectCoursePackage(folder);
    expect(inspected.contentSha256).not.toBe(source.contentSha256);
    await expect(loadPinnedCoursePackage(folder, { ...source, packageDirectory: "." })).rejects.toThrow("course_release_not_approved");
    await expect(resolveReviewedMarketSource({ ...source, contentSha256: inspected.contentSha256 })).rejects.toThrow("course_release_not_approved");
  });

  it("rejects a draft even with a matching internally supplied hash", async () => {
    const folder = await candidate(), data = JSON.parse(await readFile(join(folder, "manifest.json"), "utf8"));
    data.contentStatus = "draft";
    await writeFile(join(folder, "manifest.json"), JSON.stringify(data));
    const inspected = await inspectCoursePackage(folder);
    await expect(loadPinnedCoursePackage(folder, { ...source, contentSha256: inspected.contentSha256, packageDirectory: "." })).rejects.toThrow("course_release_not_approved");
  });

  it.each(["version", "releaseId", "contentSha256"])("rejects an unapproved %s", async key => {
    await expect(resolveReviewedMarketSource({ ...source, [key]: key === "version" ? 2 : key === "releaseId" ? "fraction-garden-v2" : "f".repeat(64) }))
      .rejects.toThrow("course_release_not_approved");
  });

  it.each(["missing", "corrupt", "symlink"])("rejects %s archived assets", async mode => {
    const folder = await candidate(), path = join(folder, "reviewed-reference.html");
    if (mode === "corrupt") await writeFile(path, "altered");
    else { await unlink(path); if (mode === "symlink") await symlink(join(directory, "reviewed-reference.html"), path); }
    await expect(inspectCoursePackage(folder)).rejects.toThrow();
  });

  it("rejects path traversal, duplicate roles and personal-data fields at import", async () => {
    const { manifest } = await inspectCoursePackage(directory);
    for (const path of ["../private.json", "/tmp/private.json", "https://example.com/a", "x/../y", "..env"]) {
      const bad = structuredClone(manifest); bad.assets[0]!.path = path;
      expect(reviewedCoursePackageSchema.safeParse(bad).success).toBe(false);
    }
    const duplicate = structuredClone(manifest); duplicate.assets[0]!.role = duplicate.assets[1]!.role;
    expect(reviewedCoursePackageSchema.safeParse(duplicate).success).toBe(false);
    expect(reviewedCoursePackageSchema.safeParse({ ...manifest, learnerCard: { name: "private" } }).success).toBe(false);
    expect(reviewedCoursePackageSchema.safeParse({ ...manifest, provenance: { ...manifest.provenance, userId: "private" } }).success).toBe(false);
  });

  it("cannot turn a mutated approved object into newly approved content by changing its hash", async () => {
    const release = await resolveReviewedMarketSource(source);
    release.manifest.tasks[0].hints[0]!.text = "未审核的改变";
    release.source.contentSha256 = packageContentHash(release.manifest);
    expect(() => projectReviewedMarketCourse(release)).toThrow("course_release_not_approved");
  });

  it("keeps public releases separate from private uploaded material sources and rejects injected identities", () => {
    expect(courseInputSourceSchema.parse(source)).toEqual(source);
    expect(courseContextRequestSchema.safeParse(source).success).toBe(false);
    expect(courseInputSourceSchema.safeParse({ ...source, learnerId: "child" }).success).toBe(false);
    expect(courseInputSourceSchema.safeParse({ ...source, materialId: "private" }).success).toBe(false);
    const material = { studySetId: "12345678-1234-4123-8123-123456789abc", materialId: "12345678-1234-4123-8123-123456789abd", materialVersion: 1, sourceSha256: "b".repeat(64) };
    expect(courseContextRequestSchema.parse(material)).toEqual(material);
    expect(courseInputSourceSchema.parse({ ...material, kind: "uploaded_material" }).kind).toBe("uploaded_material");
  });

  it("binds grading to the pinned server task, never a request's correct flag or answer rule", async () => {
    const answer = { kind: "area_fraction", figureId: "B", numerator: "2", denominator: "6" };
    expect(await gradeReviewedMarketTask(source, "practice", answer)).toMatchObject({ status: "incorrect" });
    expect(await gradeReviewedMarketTask(source, "practice", { ...answer, correct: true })).toMatchObject({ status: "invalid", recordAttempt: false });
    await expect(gradeReviewedMarketTask(source, "invented", answer)).rejects.toThrow("course_task_not_found");
    await expect(gradeReviewedMarketTask({ ...source, contentSha256: "a".repeat(64) }, "practice", answer)).rejects.toThrow("course_release_not_approved");
  });
});
