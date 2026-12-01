# SL-001 — Versioned execution configuration and grounded output

New jobs can explicitly select the fixed Beijing Bailian model while existing OpenRouter jobs retain their original configuration shape. The provider registry only routes saved jobs through an exactly matching, explicitly loaded adapter. An unavailable historical adapter fails without sending a request; it never falls back to the current model.

The versioned Bailian identity records execution, protocol, region and thinking mode without credentials. Only reviewed Beijing endpoints are accepted. Private secrets remain provider-specific regular files, and serializable configuration never includes a secret or secret filename.

`validateGenerationOutput` is the common final-result boundary for the direct providers and subsequent Agent adapter. The `grounded-passages-v1` wire protocol asks the model for evidence identifiers, then resolves identifiers against contiguous, unique passages of the immutable snapshot and runs the existing quotation/version/offset/page validator. Invented identifiers and model-provided replacement quotations are rejected. This changes the wire protocol, not the public saved answer/citation format or the 32 KiB source limit.

Validation on 2026-12-01:

- Server typecheck passed.
- Five targeted files: 98 tests passed (`generation-registry`, `generation-config`, `bailian-provider`, `passage-grounding`, `generation-worker`).
- Earlier direct-model integration also exercised persisted Slim plans, completion records and chat source citations; the local launcher and repeatable live benchmark are tracked separately in SL-003.
- No schema migration; no historical configuration or result rewriting.

Letta transport, multi-call billing and runtime lifecycle are subsequent PRs. This PR supplies their shared configuration, routing and output-validation boundaries.
