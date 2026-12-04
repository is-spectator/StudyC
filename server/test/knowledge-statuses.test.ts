import { readFile } from "node:fs/promises";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/api/app.js";
import type { Db } from "../src/db/db.js";
import { checkMigrations, migrate } from "../src/db/migrations.js";
import { KnowledgeStatusesService } from "../src/services/knowledge-statuses.js";
import { LearnerService } from "../src/services/learner.js";
import { knowledgeLeafIds } from "../src/teaching/knowledge-catalogue.js";
import { aggregateKnowledgeEvidence, evaluateKnowledgeHistory, KNOWLEDGE_STATE_POLICY_VERSION } from "../src/teaching/knowledge-state.js";
import { SEGMENT_KNOWLEDGE_OBJECTIVES } from "../src/teaching/knowledge-objectives.js";
import { CURRICULUM_KNOWLEDGE_OBJECTIVES } from "../src/teaching/curriculum-knowledge.js";
import { dropAdditionsAfter, openTestDb } from "./database.js";

const path = "/v1/study/knowledge-statuses", csrf = "k".repeat(43), origin = "https://study.clyna.ai";
const knowledgeId = "math-2a-u01-04", otherKnowledgeId = "studyc-geometry-line";

it("the server accepts exactly the 434 shared catalogue leaves, never branches", async () => {
  type Node = { id: string; children?: Node[] };
  const data = JSON.parse(await readFile(new URL("../../src/slim/knowledge/primary-math.json", import.meta.url), "utf8")) as {topics: Node[]};
  const ids: string[] = [];
  const walk = (node: Node) => { if (node.children) node.children.forEach(walk); else ids.push(node.id); };
  data.topics.forEach(walk);
  expect(knowledgeLeafIds).toHaveLength(434);
  expect([...knowledgeLeafIds].sort()).toEqual(ids.sort());
  expect(new Set(knowledgeLeafIds).size).toBe(434);
});

it("the strict browser standards match the registered server goals and coverage gaps", async () => {
  const registered = JSON.parse(await readFile(new URL("../../src/slim/knowledge-status-registry.json", import.meta.url), "utf8"));
  const objectives = [...SEGMENT_KNOWLEDGE_OBJECTIVES, ...CURRICULUM_KNOWLEDGE_OBJECTIVES];
  expect(registered).toEqual(Object.fromEntries(objectives.map(objective => [objective.knowledgeId, {
    standardVersion: objective.standardVersion,
    criteria: objective.criteria.map(({id,required,assessmentCoverage}) => ({id,required,assessmentCoverage})),
  }])));
  expect(objectives.every(objective => knowledgeLeafIds.includes(objective.knowledgeId))).toBe(true);
});

describe("read-only evidence-owned knowledge status boundary", () => {
  let db: Db, user: string, other: string, service: KnowledgeStatusesService;
  let app: ReturnType<typeof createApp>;
  const pending = {authority:"learning_evidence",evaluation:"computed",policyVersion:KNOWLEDGE_STATE_POLICY_VERSION,entries:[...aggregateKnowledgeEvidence([]),...CURRICULUM_KNOWLEDGE_OBJECTIVES.map(objective=>evaluateKnowledgeHistory(objective,[]))]};
  beforeEach(async () => {
    db = await openTestDb();
    const users = await db.query<{id:string}>("INSERT INTO users(id) VALUES(DEFAULT),(DEFAULT) RETURNING id");
    user = users[0]!.id; other = users[1]!.id;
    service = new KnowledgeStatusesService(db);
    app = createApp(db, {releaseId: "knowledge-status-test", rateLimitSecret: new TextEncoder().encode("knowledge-status-synthetic-test-000000000"),
      sessionFetch: async (_url, init) => Response.json({ userId: new Headers(init?.headers).get("cookie")?.split("=")[1], csrfToken: csrf }),
    });
  }, 30000);
  afterEach(async () => db.close());
  const req = (method = "GET", body?: unknown, who = user, url = path, extra: Record<string,string> = {}) => app.request(url, {
    method, headers: {cookie:"__Host-planplan-session="+who,origin,"X-PlanPlan-Expected-User":who,"X-CSRF-Token":csrf,"content-type":"application/json",...extra},
    ...(body === undefined ? {} : {body:JSON.stringify(body)}),
  });
  const seedLegacyMark = (who = user, status = "mastered", id = knowledgeId) => db.query(
    "INSERT INTO study_knowledge_statuses(user_id,knowledge_id,status,version,source) VALUES($1,$2,$3,1,'parent')", [who,id,status],
  );

  it("reports unknown evidence explicitly without creating a learner or fabricated assessment", async () => {
    const response = await req();
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(await response.json()).toEqual(pending);
    expect(await db.query("SELECT * FROM study_knowledge_statuses")).toHaveLength(0);
    expect(await db.query("SELECT * FROM study_learners")).toHaveLength(0);
    expect("edit" in service).toBe(false);
  });

  it("preserves all legacy parent markings while excluding them from evidence-based reads", async () => {
    await seedLegacyMark(user,"mastered");
    await seedLegacyMark(user,"needs_practice",otherKnowledgeId);
    await seedLegacyMark(other,"unknown");
    const saved = await db.query("SELECT * FROM study_knowledge_statuses ORDER BY user_id,knowledge_id");
    expect(await service.list(user)).toEqual(pending);
    expect(await service.list(other)).toEqual(pending);
    expect(await (await req()).json()).toEqual(pending);
    expect(await (await req("GET",undefined,other)).json()).toEqual(pending);
    expect(await db.query("SELECT * FROM study_knowledge_statuses ORDER BY user_id,knowledge_id")).toEqual(saved);
  });

  it("rejects every direct mutation with Allow GET and leaves legacy values unchanged", async () => {
    await seedLegacyMark();
    const saved = await db.query("SELECT * FROM study_knowledge_statuses");
    for (const method of ["PATCH","POST","PUT","DELETE","HEAD"]) {
      const response = await req(method,method === "HEAD" ? undefined : {knowledgeId,status:"unknown",expectedVersion:1});
      expect(response.status).toBe(405);
      expect(response.headers.get("allow")).toBe("GET");
    }
    expect(await db.query("SELECT * FROM study_knowledge_statuses")).toEqual(saved);
  });

  it("does not accept alternate ownership, filtering, or query-driven status writes", async () => {
    for (const url of [path+"?userId="+other,path+"?learnerId="+other,path+"?status=mastered",path+"?anything="]) {
      expect((await req("GET",undefined,user,url)).status).toBe(400);
    }
    expect((await req("PATCH",{knowledgeId,status:"mastered",expectedVersion:0,userId:other,source:"learning_evidence"})).status).toBe(405);
    expect(await db.query("SELECT * FROM study_knowledge_statuses")).toHaveLength(0);
  });

  it("retains session, CSRF, origin, and account checks ahead of the read-only boundary", async () => {
    expect((await app.request(path)).status).toBe(401);
    expect((await app.request(path,{method:"PATCH"})).status).toBe(401);
    expect((await req("PATCH",{},user,path,{"X-CSRF-Token":"bad"})).status).toBe(403);
    expect((await req("PATCH",{},user,path,{origin:"https://elsewhere.test"})).status).toBe(403);
    expect((await req("GET",undefined,user,path,{"X-PlanPlan-Expected-User":other})).status).toBe(409);
    await db.query("UPDATE users SET deleted_at=now() WHERE id=$1",[user]);
    await expect(service.list(user)).rejects.toMatchObject({code:"unauthorized"});
    expect((await req()).status).toBe(401);
  });

  it("keeps reads and rejected marks separate from profile fields, skills, and model memories", async () => {
    const learners = new LearnerService(db), before = await learners.get(user);
    await service.list(user);
    await req("PATCH",{knowledgeId,status:"mastered",expectedVersion:0});
    expect(await learners.get(user)).toEqual(before);
    expect(before.skills.every(skill => skill.status === "unobserved" && skill.evidenceCount === 0)).toBe(true);
    expect(await db.query("SELECT * FROM study_memory_candidates WHERE user_id=$1",[user])).toHaveLength(0);
    expect(await db.query("SELECT * FROM study_memory_outbox WHERE user_id=$1",[user])).toHaveLength(0);
  });

  it("retains legacy identity and version guards without repurposing the old table", async () => {
    await seedLegacyMark();
    await expect(db.query("UPDATE study_knowledge_statuses SET status='unknown' WHERE user_id=$1",[user])).rejects.toThrow();
    await expect(db.query("UPDATE study_knowledge_statuses SET user_id=$2,version=version+1 WHERE user_id=$1",[user,other])).rejects.toThrow();
    await expect(db.query("UPDATE study_knowledge_statuses SET status='invented',version=version+1 WHERE user_id=$1",[user])).rejects.toThrow();
    expect(await service.list(user)).toEqual(pending);
  });

  it("upgrades genuine v38 databases additively and preserves old profiles and history", async () => {
    const before = await new LearnerService(db).get(user);
    await dropAdditionsAfter(db,38);
    const history = await db.query("SELECT * FROM studyc_schema_migrations ORDER BY version");
    expect(history).toHaveLength(38);
    await migrate(db); await migrate(db); await checkMigrations(db);
    expect(await db.query("SELECT * FROM studyc_schema_migrations WHERE version<=38 ORDER BY version")).toEqual(history);
    expect(await service.list(user)).toEqual(pending);
    expect(await new LearnerService(db).get(user)).toEqual(before);
  });

  it.each([
    "DROP TRIGGER knowledge_status_identity ON study_knowledge_statuses",
    "ALTER FUNCTION studyc_knowledge_status_guard() SECURITY DEFINER",
    "CREATE OR REPLACE FUNCTION studyc_knowledge_status_guard() RETURNS trigger AS $$ BEGIN RETURN NEW; END; $$ LANGUAGE plpgsql",
  ])("detects legacy schema drift without repairing it: %s", async sql => {
    await db.exec(sql);
    await expect(checkMigrations(db)).rejects.toThrow("drift");
    await expect(migrate(db)).rejects.toThrow("drift");
  });
});
