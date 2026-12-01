# Digest verified from the official Docker registry on 2026-12-01.
FROM node:24.22.1-bookworm-slim@sha256:be8204d4bd327363357f532187b752ff62759c31bedf98e9e18fc08c9cbd605c
RUN apt-get update && apt-get install -y --no-install-recommends git ca-certificates \
    && rm -rf /var/lib/apt/lists/* \
    && npm install --global pnpm@10.33.2
WORKDIR /opt/studyc-letta-spike
COPY package.json pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile --ignore-scripts
COPY probe.mjs ./
USER node
ENTRYPOINT ["node", "probe.mjs"]
