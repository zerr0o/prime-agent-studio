# Prime Agent Studio on a server: docs/en/docker.md
ARG NODE=24.21.0-trixie-slim

FROM node:${NODE} AS parts
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund
COPY scripts/prepare-engine.mjs scripts/
RUN node -e "import('./scripts/prepare-engine.mjs').then(({ prepareEngine }) => prepareEngine('/app/engine'))"

FROM node:${NODE}
# The tools of the agents. They cannot install any themselves: PACKAGES adds some.
ARG PACKAGES=
RUN apt-get update \
  && apt-get install -y --no-install-recommends \
    build-essential ca-certificates curl file git jq less openssh-client patch procps \
    python3 python3-venv ripgrep rsync tini unzip xz-utils zip $PACKAGES \
  && rm -rf /var/lib/apt/lists/*
COPY --from=parts /app /app
COPY . /app
RUN install -d -o node -g node /projects
ENV LANG=C.UTF-8 \
  PRIME_STUDIO_LISTEN=0.0.0.0 \
  PRIME_STUDIO_TAILSCALE=/run/tailscale \
  PRIME_AGENT_GUI_DATA_DIR=/home/node/.studio/data \
  PRIME_AGENT_GUI_KERNEL_ROOT=/home/node/.studio \
  PRIME_AGENT_GUI_INITIAL_CWD=/projects
# The agents run as this user: they cannot change Studio itself.
USER node
WORKDIR /projects
EXPOSE 3088
HEALTHCHECK --start-period=30s CMD curl -fsS http://127.0.0.1:3088/api/health || exit 1
ENTRYPOINT ["tini", "--", "node", "/app/server.mjs"]
