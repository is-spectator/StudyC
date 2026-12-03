# Built from the fixed, lockfile-installed SDK verification image; the manager
# accepts only this final image's immutable sha256 ID, never a caller's image.
FROM studyc-letta-spike:0.34.77-node24.22.1
USER root
ARG STUDYC_RUNTIME_UID=1000
ARG STUDYC_RUNTIME_GID=1000
RUN apt-get update && apt-get install -y --no-install-recommends iptables util-linux \
    && rm -rf /var/lib/apt/lists/* \
    && usermod --uid "$STUDYC_RUNTIME_UID" --gid "$STUDYC_RUNTIME_GID" --home /state node
LABEL ai.clyna.studyc.runtime="1" ai.clyna.studyc.sdk="0.8.90" ai.clyna.studyc.app="0.34.77" ai.clyna.studyc.node="24.22.1"
WORKDIR /
COPY init.mjs bootstrap.mjs /opt/studyc-runtime/
ENTRYPOINT ["node", "/opt/studyc-runtime/init.mjs"]
