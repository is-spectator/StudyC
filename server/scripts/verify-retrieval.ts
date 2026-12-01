import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { openDb } from "../src/db/db.js";
import { migrate } from "../src/db/migrations.js";
import { sharedIdentity } from "../test/database.js";
import {
  retrievalBodies,
  retrievalCases,
} from "../test/fixtures/retrieval-cases.js";
import {
  createStudySet,
  createTextMaterial,
} from "../src/services/study-data.js";
import { MaterialRetrievalService } from "../src/services/material-retrieval.js";
import { validateRetrievalAuthority } from "../src/generation/retrieval-snapshot.js";
const db = await openDb("pglite://memory", { migrations: "none" });
try {
  await sharedIdentity(db);
  await migrate(db);
  const user = (
      await db.query<{ id: string }>(
        "INSERT INTO users(id) VALUES(DEFAULT) RETURNING id",
      )
    )[0]!.id,
    set = (
      await createStudySet(db, user, {
        clientRequestId: randomUUID(),
        title: "固定召回验收",
      })
    ).studySet.id,
    ids: string[] = [];
  for (const [i, body] of retrievalBodies.entries())
    ids.push(
      (
        await createTextMaterial(db, user, set, {
          clientRequestId: randomUUID(),
          title: "长资料 " + i,
          body,
        })
      ).material.id,
    );
  const service = new MaterialRetrievalService(db),
    cases = [];
  let positives = 0,
    hits = 0,
    negatives = 0,
    negativePass = 0,
    tail = 0,
    tailHits = 0,
    maxBytes = 0;
  for (const c of retrievalCases) {
    const selected = await db.tx((q) =>
        service.snapshot(
          q,
          user,
          set,
          [{ materialId: ids[c.source]!, version: 1 }],
          c.question,
        ),
      ),
      source = selected.sources[0]!;
    validateRetrievalAuthority(source, retrievalBodies[c.source]!);
    const bytes = Buffer.byteLength(source.body);
    maxBytes = Math.max(maxBytes, bytes);
    assert(bytes <= 32768);
    let passed: boolean;
    if (c.answer) {
      positives++;
      passed =
        source.body.includes(c.answer) &&
        source.retrieval!.selectionReason === "matched";
      if (passed) hits++;
      if (c.tail) {
        tail++;
        if (passed) tailHits++;
        assert(
          Buffer.byteLength(
            retrievalBodies[c.source]!.slice(
              0,
              retrievalBodies[c.source]!.indexOf(c.answer),
            ),
          ) > 32768,
        );
      }
    } else {
      negatives++;
      passed = source.retrieval!.selectionReason === "fallback";
      if (c.id === "missing-unselected")
        passed &&= !source.body.includes("白桦-291");
      if (passed) negativePass++;
    }
    cases.push({
      id: c.id,
      tail: c.tail === true,
      answerable: c.answer !== null,
      passed,
      contextBytes: bytes,
      segments: source.retrieval!.segments.length,
    });
  }
  assert(hits / positives >= 0.9);
  assert.equal(negativePass, negatives);
  assert.equal(tailHits, tail);
  assert.equal(cases.length, 20);
  const report = {
    passed: true,
    mode: "deterministic_retrieval_not_20_model_generated_answers",
    strategy: "lexical-cjk-v1",
    questions: cases.length,
    answerable: positives,
    recalled: hits,
    recall: hits / positives,
    insufficient: negatives,
    insufficientPass: negativePass,
    tailFacts: tail,
    tailPass: tailHits,
    maxContextBytes: maxBytes,
    modelCalls: 0,
    cases,
  };
  await writeFile(
    "docs/slim/evidence/sl-013-recall.json",
    JSON.stringify(report, null, 2) + "\n",
  );
  console.log(
    JSON.stringify({
      passed: true,
      questions: cases.length,
      recall: hits / positives,
      tail: tailHits,
      negativePass,
      maxContextBytes: maxBytes,
      modelCalls: 0,
    }),
  );
} finally {
  await db.close();
}
