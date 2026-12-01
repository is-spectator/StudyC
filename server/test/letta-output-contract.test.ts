import { describe, it, expect } from "vitest";
import { createHash, randomUUID } from "node:crypto";
import { lettaOutputContract } from "../src/letta/output-contract.js";
import { lettaProviderConfig } from "../src/letta/config.js";
import {
  sameProviderConfig,
  validateGenerationOutput,
} from "../src/generation/provider.js";
import type { GenerationSnapshot } from "../src/generation/types.js";
const body =
  "植物通过光合作用将光能转化为化学能，并通过叶绿体完成这一学习资料中的过程。";
const snapshot: GenerationSnapshot = {
  schemaVersion: 1,
  promptVersion: "chat-answer-v1",
  config: {
    question: "另一课程的站号是什么？",
    language: "zh-CN",
    history: [],
  },
  sources: [
    {
      sourceId: "s1",
      materialId: randomUUID(),
      version: 1,
      title: "植物",
      body,
      bodySha256: createHash("sha256").update(body).digest("hex"),
      sourceFileId: null,
      pages: [],
      pageProvenance: "plain_text",
    },
  ],
};
describe("versioned Letta insufficient-evidence output contract", () => {
  it("keeps v1 exact while v2 admits an empty insufficient explanation for canonical replacement", () => {
    const v1 = lettaProviderConfig("letta-scoped-passages-v1"),
      v2 = lettaProviderConfig();
    expect(sameProviderConfig(v1, v2)).toBe(false);
    const first = lettaOutputContract({ providerConfig: v1, snapshot }),
      second = lettaOutputContract({ providerConfig: v2, snapshot });
    expect((first.schema as any).properties.answer.minLength).toBe(1);
    expect((second.schema as any).properties.answer.minLength).toBe(0);
    const payload = JSON.stringify({
      answer: "",
      citations: [],
      insufficientEvidence: true,
    });
    expect(() =>
      validateGenerationOutput(first.resolve(payload), snapshot),
    ).toThrow();
    expect(
      validateGenerationOutput(second.resolve(payload), snapshot),
    ).toMatchObject({
      answer:
        "当前资料没有提供足够的信息来回答这个问题。请补充相关资料后再试。",
      citations: [],
      insufficientEvidence: true,
    });
  });
  it("never repairs unsupported citations, empty supported answers, extra fields or non-string answers", () => {
    const contract = lettaOutputContract({
      providerConfig: lettaProviderConfig(),
      snapshot,
    });
    for (const payload of [
      {
        answer: "",
        citations: [{ evidenceId: "s1-p1" }],
        insufficientEvidence: false,
      },
      {
        answer: "",
        citations: [{ evidenceId: "s1-p1" }],
        insufficientEvidence: true,
      },
      {
        answer: "response",
        citations: [{ evidenceId: "foreign" }],
        insufficientEvidence: false,
      },
      {
        answer: "",
        citations: [],
        insufficientEvidence: true,
        extra: "do not repair",
      },
      { answer: null, citations: [], insufficientEvidence: true },
    ])
      expect(() =>
        validateGenerationOutput(
          contract.resolve(JSON.stringify(payload)),
          snapshot,
        ),
      ).toThrow();
  });
  it("preserves the frozen snapshot and original citation mapping for supported answers", () => {
    const before = structuredClone(snapshot),
      contract = lettaOutputContract({
        providerConfig: lettaProviderConfig(),
        snapshot,
      });
    const result = validateGenerationOutput(
      contract.resolve(
        JSON.stringify({
          answer: "植物将光能转化为化学能。",
          citations: [{ evidenceId: "s1-p1" }],
          insufficientEvidence: false,
        }),
      ),
      snapshot,
    );
    expect(result).toMatchObject({
      citations: [
        {
          materialId: snapshot.sources[0]!.materialId,
          version: 1,
          quote: body,
          start: 0,
          end: body.length,
        },
      ],
    });
    expect(snapshot).toEqual(before);
  });
});
