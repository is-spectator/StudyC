import { randomBytes, randomUUID } from "node:crypto";
import { openTestDb } from "./database.js";
import { GenerationStore } from "../src/generation/store.js";
import { DEFAULT_GENERATION_POLICY } from "../src/generation/types.js";
import { LettaMappings } from "../src/letta/mappings.js";
import { LettaExecutionStore } from "../src/letta/execution-store.js";
import { LettaToolGateway } from "../src/letta/tools.js";
import { lettaProviderConfig } from "../src/letta/config.js";
import { ChatService } from "../src/services/chat.js";
import {
  createStudySet,
  createTextMaterial,
} from "../src/services/study-data.js";
import { GenerationCallLedger } from "../src/generation/call-ledger.js";
export async function lettaFixture(
  options: { send?: boolean; now?: () => Date;question?:string } = {},
) {
  const db = await openTestDb(),
    now = options.now ?? (() => new Date());
  const user = (
    await db.query<{ id: string }>(
      "INSERT INTO users(id) VALUES(DEFAULT) RETURNING id",
    )
  )[0]!.id;
  const set = (
    await createStudySet(db, user, {
      clientRequestId: randomUUID(),
      title: "Letta integration",
    })
  ).studySet.id;
  const body = "城市中的不透水路面会减少雨水下渗，并使暴雨期间的地表径流增加。";
  const source = (
    await createTextMaterial(db, user, set, {
      clientRequestId: randomUUID(),
      title: "原文",
      body,
    })
  ).material.id;
  const config = lettaProviderConfig(),
    store = new GenerationStore(db, DEFAULT_GENERATION_POLICY, config, { now });
  const chat = new ChatService(db, store),
    thread = (await chat.create(user, set, { clientRequestId: randomUUID() }))
      .thread.id;
  await chat.send(user, set, thread, {
    clientRequestId: randomUUID(),
    question: options.question??"城市路面对径流的影响？",
    language: "zh-CN",
    sources: [{ materialId: source, version: 1 }],
  });
  const claim = (await store.claim())!,
    mapping = new LettaMappings(db, now),
    runtime = await mapping.ensureRuntime(user);
  await mapping.bindAgent(user, runtime.id, "agent-fixture");
  const readyRuntime = await mapping.runtime(user, runtime.id);
  const context = await mapping.ensureConversation(
    user,
    set,
    thread,
    claim.snapshot.sources,
  );
  await mapping.bindConversation(user, context.id, "local-conv-2");
  await mapping.freezeJob(user, set, claim.jobId, thread);
  const submission = (await mapping.intent(claim, context.id)).submission,
    execution = new LettaExecutionStore(db, now),
    token = randomBytes(32).toString("base64url");
  await execution.catalog(readyRuntime, token);
  await execution.activate(claim, submission);
  if (options.send !== false) await execution.beforeSend(claim, submission.id);
  return {
    db,
    user,
    set,
    body,
    source,
    thread,
    config,
    store,
    claim,
    mapping,
    runtime: readyRuntime,
    context,
    submission,
    execution,
    token,
    ledger: new GenerationCallLedger(db),
    tools: new LettaToolGateway(db, claim, submission.id, now, true),
  };
}
