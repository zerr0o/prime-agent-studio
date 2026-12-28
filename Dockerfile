# Prime Agent Studio on a server: docs/en/docker.md
ARG NODE=24.21.0-trixie-slim

# Each version changes these files, and rarely what they install. Without that, a server would download it all again.
FROM node:${NODE} AS packages
WORKDIR /app
COPY package.json package-lock.json ./
RUN node -e 'for (const file of ["package.json", "package-lock.json"]) { const { version, scripts, ...data } = require("./" + file); if (data.packages) delete data.packages[""].version; fs.writeFileSync(file, JSON.stringify(data)); }'

FROM node:${NODE} AS parts
WORKDIR /app
COPY --from=packages /app ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund
COPY scripts/prepare-engine.mjs scripts/
RUN node -e "import('./scripts/prepare-engine.mjs').then(({ prepareEngine }) => prepareEngine('/app/engine'))"

FROM node:${NODE}
# A new value brings the security updates of the system: the month, in .github/workflows/docker-image.yml.
ARG SYSTEM=
# The tools of the agents, who cannot install any for the whole system.
RUN apt-get update \
  && apt-get upgrade -y \
  && apt-get install -y --no-install-recommends \
    build-essential ca-certificates curl file git jq less openssh-client patch procps \
    python3 python3-venv ripgrep rsync tini unzip xz-utils zip \
  && rm -rf /var/lib/apt/lists/* \
  && install -d -o node -g node /projects /run/browser/in /run/browser/out \
  && printf '#!/bin/sh\nexec node /app/docker/open.mjs "$@"\n' > /usr/local/bin/xdg-open \
  && chmod +x /usr/local/bin/xdg-open
# The browser of Studio, with the letters of every language.
RUN apt-get update \
  && apt-get install -y --no-install-recommends \
    chromium fonts-droid-fallback fonts-liberation fonts-noto-color-emoji fonts-noto-core \
  && rm -rf /var/lib/apt/lists/*
COPY --link --from=parts /app /app
COPY --link . /app
ENV LANG=C.UTF-8 \
  BROWSER=xdg-open \
  PRIME_STUDIO_LISTEN=0.0.0.0 \
  PRIME_STUDIO_TAILSCALE=/run/tailscale \
  PRIME_STUDIO_UPDATES=/run/updates \
  PRIME_AGENT_GUI_DATA_DIR=/home/node/.studio/data \
  PRIME_AGENT_GUI_KERNEL_ROOT=/home/node/.studio \
  PRIME_AGENT_GUI_INITIAL_CWD=/projects
# The agents run as this user: they cannot change Studio itself.
USER node
WORKDIR /projects
EXPOSE 3088
# -q: the agents can write the settings of curl.
HEALTHCHECK --start-period=60s --start-interval=2s --timeout=10s CMD curl -q -fsS http://127.0.0.1:3088/api/health || exit 1
ENTRYPOINT ["tini", "--", "node", "/app/server.mjs"]
LABEL org.opencontainers.image.source=https://github.com/zerr0o/prime-agent-studio
# Tells two images of the same version apart: lib/server-updates.mjs.
ARG BUILD=
ENV PRIME_STUDIO_BUILD=${BUILD}
