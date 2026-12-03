# StudyC internal runtime manager

Node 24.22.1 is required. This process alone needs Docker access; the StudyC API,
worker and model containers must not join the Docker group or mount its socket.
No production install is performed by these files. Product Letta execution stays
disabled until SL-008/009 is integrated.

## Build and start

From the repository root, build the lockfile-pinned SDK image, then the runtime.
Choose an existing numeric non-root UID/GID in the image; local verification used
501:20. Linux installations can use the image's default 1000:1000.

```sh
docker build -t studyc-letta-spike:0.34.77-node24.22.1 tools/letta-spike
docker build --build-arg STUDYC_RUNTIME_UID=501 --build-arg STUDYC_RUNTIME_GID=20 -t studyc-letta-runtime:0.34.77-node24.22.1 services/letta-runtime
docker image inspect --format '{{.Id}}' studyc-letta-runtime:0.34.77-node24.22.1
```

The private manager config (0600, absolute path) contains:

```json
{
  "stateRoot": "/var/lib/studyc-letta",
  "image": "sha256:REPLACE_WITH_BUILT_IMAGE_ID",
  "uid": 501,
  "gid": 20,
  "inferencePort": 18981,
  "port": 18982,
  "managerKeyFile": "/etc/studyc-letta/manager-key.json",
  "maxRunning": 2
}
```

Create `manager-key.json` privately with exactly one field `MANAGER_AUTH_KEY`, a
cryptographically random 32-byte base64url value (43 characters), mode 0600.
It is separate from the supplier credential. The API reads that same HMAC secret
value from its own service-owned 0600 copy (do not widen the manager file mode)
through `STUDYC_LETTA_MANAGER_SECRETS_FILE` only when
`STUDYC_LETTA_ENABLED=true`; its manager URL defaults to
`http://127.0.0.1:18982`. No browser route exposes the manager or capability tokens.

```sh
node services/letta-runtime-manager/main.mjs --config /etc/studyc-letta/manager.json
```

The inference gateway must run at the configured port and require each runtime's
opaque inference token. SL-006 acceptance starts a bounded synthetic gateway;
SL-008 supplies the production queue/ledger gateway. Do not expose a supplier key
or an unrestricted forwarding proxy to model containers.

## Acceptance

Install the pinned spike dependencies with `pnpm --dir tools/letta-spike install
--frozen-lockfile --ignore-scripts`, build the backend, then run:

```sh
pnpm --dir server build
node --test services/letta-runtime-manager/auth.test.mjs
node services/letta-runtime-manager/acceptance.mjs sha256:BUILT_IMAGE_ID
```

Append `--bailian-secrets /absolute/private/bailian.json` to include real bounded
model/strict-schema/original-citation tests. It reads a 0600 JSON containing only
`DASHSCOPE_API_KEY`; the key stays in the host gateway. Without that flag no model
request is sent and the report does not claim model acceptance. Tests use fresh
synthetic UUIDs, own containers/networks and native volumes; their report is kept
in each private `.local/letta-runtime-qa-UUID/report.json`. Never prune unrelated
Docker resources. Retained stopped QA volumes contain synthetic state and can be
removed individually after evidence has been retained.

## State, stop and recovery

SL-008 adds the signed `POST /internal/runtimes/prepare` operation so the trusted
controller can register the inference-token hash in StudyC before container
bootstrap. Its response contains only a private internal inference capability,
never a supplier key. Model POSTs additionally require an active, lease-bound
submission grant. A recovery catalog grant permits bootstrap/metadata only.
Real executor, explicit cancellation and five SIGKILL scenario commands are
documented in `docs/slim/sl-008-executor.md`; application activation follows in
SL-009.

Host `stateRoot` contains the singleton lock, layout marker and each server UUID's
descriptor/capability files. Complete App Server state is held in its one private
native Docker local volume `studyc-letta-state-<runtime_key>` at `/state`. It
includes backend agents/conversations/MemFS+git, config/auth, transcripts, state,
workspace and cache. Neither stop nor idle collection removes this volume.
Back up both the host descriptors and complete stopped volumes; never only copy
human.md. SL-015 owns automated backup/reset-journal recovery acceptance.

SIGTERM stops and confirms all owned containers, then releases the lock. An
unconfirmed shutdown exits nonzero. Restart checks exact owner, epoch, immutable
image ID, SDK/App/Node labels, authenticated live protocol/readiness and volume
marker. A nonempty old bind-layout root is rejected; it requires an explicit
offline migration. CPU, memory, PID, FD and tmpfs bounds are kernel enforced.
The 64 MiB state limit is a monitored **soft** bound, checked on start and every
second; over-limit runtimes are stopped and restart is refused. It is not a hard
filesystem quota. Keep filesystem capacity alerts outside this service.
