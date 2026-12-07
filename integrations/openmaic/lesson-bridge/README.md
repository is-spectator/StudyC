# Native lesson bridge

`buildStudyCLessonHtml(reviewedHtml, { sessionId, nonce })` adapts the exact SHA-256 pinned fraction-garden document. The immutable reviewed source and its provenance remain in the course package. The adapter retains that document's native layouts, SVG diagrams, inputs and teaching sequence; it removes the local grader, local mutation handlers, hidden hint bank and unsupported local learning report.

This is the **course-document adapter**, not a substitute for the OpenMAIC player. The document is loaded by the actual native player's interactive iframe renderer.

## Protocol

Every message includes `protocol: "studyc.openmaic.lesson.v1"`, `sessionId` and a per-frame random `nonce`. The sandboxed document accepts state only from `window.parent`, for that identity. The native host must likewise verify `event.source` is its live interactive iframe; its StudyC parent must verify its live native-player iframe. No auth token, learner card or cookie enters the lesson document.

Document → native host:

- `studyc:lesson:ready`
- `studyc:lesson:draft` on **every edit**, before the 700ms save debounce: `expectedVersion`, `stepId`, `draftRevision`, normalized `answer`, `edited: true`. The native host forwards this immediately; the StudyC host saves it in account-isolated local storage without treating it as submitted evidence.
- `studyc:lesson:action` with `requestId`, `action`, `expectedVersion`, `stepId`, `draftRevision`, normalized `answer`, `edited`, and optional `deliveryId`.
- Actions: `save_draft`, `submit`, `request_help`, `ack_help`, `next`, `pause`, `resume`, `finish`, `leave`.
- Only `submit` can carry `adultHelp: "unknown" | "none" | "access_only" | "math_hint" | "answer"`. The learner explicitly selects it in the task page's collapsed help detail; it defaults to `unknown` and resets on a new step. It is never inferred from the absence of built-in hints and does not overwrite prior evidence.

Host → document:

- `studyc:lesson:state` with authenticated `session` (existing ReviewedSession), optional matching `requestId`, optional human-readable `error`, and optional `localDraft: {stepId, version, revision, answer, edited: true}` for an account-scoped unsaved input. The lesson restores this overlay without rewriting `session.draft` or inventing an attempt. It also survives pause/resume.
- Each pending action is settled only by its matching `requestId`. A plain state update cannot overwrite a pending edit. State versions cannot go backwards.
- `blocked: true` disables lesson interactions while the host is reconciling an existing command journal (including after a full reload). Only a subsequent trusted state clears that lock.
- `submit`, `request_help`, `next`, `pause`, `finish` may carry an edited draft. The host must save it first with the existing durable action controller, then act on the returned version. Never accept client-provided grades or progress. `leave` is navigation only.
- The host owns retry and its durable request journal. If a request is unresolved, leave it pending and recover the original command. Do not invent success or return an error that implies a committed action was rolled back.

The lesson only advances cross-step state and displays a grade after a trusted server session arrives. Teaching subpage browsing is presentation state, not learning evidence. Help text comes from issued server deliveries; returning or requesting the next hint ACKs the actual delivery. Pause prevents edits. The report uses real total attempts/help counts, without reconstructing unavailable cross-step learning judgments.

The native AI must use current-step observation and the StudyC service's frozen context. Although the local grader and hidden hint bank are removed, the HTML still contains presentation functions for future pages; sending the full document source to an AI would reveal them. The native chat integration must enforce this boundary independently.

Check: `node --test integrations/openmaic/lesson-bridge/bridge.test.mjs`.
