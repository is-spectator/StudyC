# StudyC native OpenMAIC runtime

This integration uses the full upstream `ClassroomSurface → Stage → PlaybackChromeRoot` application. It is not the standalone HTML export player and is not a React recreation of its appearance. The upstream source is pinned in `upstream.json`; the MIT notice is retained in `LICENSE.txt` and in the generated source tree. Repository promotional media (`assets/`) and the stock welcome guide's prerecorded audio are excluded; classroom runtime source and course playback are retained.

Our fork consists of the reviewable `patches/` and `overlay/` files in this directory. `scripts/setup-openmaic-native.mjs` materializes the exact upstream commit and applies these changes into `.local/openmaic-native`. That generated directory is ignored by Git. Edit the overlay or patch, then run setup again; do not edit the generated runtime directly. Setup does not reset the author’s original OpenMAIC checkout.

## Prepare source and dependencies

With Node ≥22.19 and Corepack installed:

```sh
node scripts/setup-openmaic-native.mjs
```

This fetches the pinned source and runs its pinned `pnpm@10.28.0 install --frozen-lockfile`, including the upstream workspace build. To reuse a local Git checkout as the source, add `--source /absolute/OpenMAIC`.

For a fast local trial with an already installed checkout at the same upstream commit:

```sh
node scripts/setup-openmaic-native.mjs \
  --source /absolute/OpenMAIC \
  --reuse-dependencies /absolute/OpenMAIC
```

This development-only option links installed external dependencies and copies built workspace artifacts and generated static assets. Workspace package links point into the new runtime, so builds cannot modify the author checkout. It is a cache convenience, not the production build procedure; use a fresh runtime and the normal install for an independent reproducible build. `--source-only` refreshes source/overlays without installing dependencies.

## Run locally

Run StudyC’s local API and frontend first, then:

```sh
STUDYC_API_ORIGIN=http://127.0.0.1:18803 \
STUDYC_WEB_ORIGIN=http://127.0.0.1:5203 \
node scripts/openmaic-native.mjs \
  --env-file /absolute/private/.env.local \
  --config /absolute/private/openmaic.yml \
  --bailian-secrets /absolute/private/bailian.json
```

The environment file supplies an existing loopback PostgreSQL connection. The launcher creates the separate `studyc_openmaic_native` database on that server, without changing the author database, and creates a separate instance encryption secret in `.local/openmaic-native-private` with mode 0600. The optional Bailian JSON must also have mode 0600 and provide `DASHSCOPE_API_KEY`; values are passed to Next through its environment, never printed or saved in tracked files. `--port` and `--database-name` may override the separate runtime port and database name. The author trial port 3310 is intentionally refused.

The native server listens only on `127.0.0.1:3312`. Its owner adapter verifies the current StudyC session, with anonymous and shared-owner modes disabled. The launcher refuses to start without that adapter and its instrumentation registration. Classroom playback, chat and whiteboard use the native runtime; authoring workbench, editor and durable authoring-agent flags are disabled for this consumer runtime. Upstream maintenance and generation timers operate only on the separate native database; the consumer route allowlist does not expose generation submission. This launcher is for local validation. A production deployment must supply the same authenticated origin/gateway arrangement and its own runtime configuration.

Check `/api/health` for startup and use a logged-in StudyC classroom entry to verify ownership, import and playback. An unauthenticated protected native route must reject access. The source revision and credential-free local runtime metadata are available in `.local/openmaic-native/.studyc-source.json` and `.local/openmaic-native-private/runtime.json`.

Stop the native service before refreshing its generated source with `--source-only`, then restart it after setup completes. Source refresh restores upstream files before applying patches, so a running Next watcher could otherwise load an intermediate config. Source-only refreshes preserve and validate the existing development dependency cache marker and source receipt; the launcher uses that cache origin to retain Turbopack's common source root.

## Channel identity and validation scope

The bridge field named `nonce` is a deterministic SHA-256 channel identifier derived from the StudyC session ID. It is not random, secret, or an authentication token. Incoming messages must match the live source window, allowed origin and session channel; every data request still uses the current StudyC account and owner checks.

Refreshing an approved scene preserves native runtime records and whiteboard fields that already exist in storage. This does not establish that newly drawn whiteboard content survives a refresh; that behavior is not claimed as validated. The integration retains the upstream default Pi child mode and does not opt into experimental native-child flags.

Browser checks have covered actual native classroom mounting, opening, an incorrect diagnosis followed by supplemental teaching and an incorrect practice figure, issued-help refresh with one acknowledgement, immediate draft refresh, and pause/resume. Real native AI dialogue passed, with its question/answer and E-level acknowledgement retained after reload. Transfer, report, finish, refresh and leaving the completed classroom also passed. A 390×844 viewport mounts with visible navigation and no horizontal overflow or browser errors; switching to chat, opening the input and opening the blank native whiteboard passed. The landscape lesson becomes small, so desktop remains recommended. Complete mobile answering, mobile model send/receive, audio playback and AI whiteboard drawing remain untested. See the [MKT-003 implementation and validation record](../../docs/courses/mkt-003-reviewed-classroom-ui.md).

## StudyC player branding

The consumer runtime uses the StudyC brand configuration, local wordmark and favicon in the overlay. The page-rail brand button returns through the existing StudyC save/leave bridge rather than navigating to the upstream home page. Next development indicators are disabled in this runtime. Upstream MIT attribution remains in `LICENSE.txt` and the generated source license. Run source setup after editing these files; branding is reproducible, not a CSS mask over the original logo.
