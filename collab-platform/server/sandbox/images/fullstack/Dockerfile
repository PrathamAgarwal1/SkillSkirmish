# SkillSkirmish sandbox: Python 3.12 + Node.js 22, for projects with a Python API and a JavaScript front end
FROM python:3.12-slim-bookworm

RUN apt-get update \
 && apt-get install -y --no-install-recommends git ca-certificates build-essential procps curl unzip \
 && rm -rf /var/lib/apt/lists/*

# Node.js from its official image, which uses the same Debian release
COPY --from=node:22-bookworm-slim /usr/local/bin/node /usr/local/bin/node
COPY --from=node:22-bookworm-slim /usr/local/lib/node_modules /usr/local/lib/node_modules
RUN ln -s ../lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm \
 && ln -s ../lib/node_modules/npm/bin/npx-cli.js /usr/local/bin/npx

RUN pip install --no-cache-dir "fastapi>=0.110" "uvicorn[standard]>=0.29" "flask>=3.0" requests python-dotenv pytest

ENV PYTHONUNBUFFERED=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1 \
    PYTHONUSERBASE=/workspace/.pydeps \
    PATH=/workspace/.pydeps/bin:$PATH \
    NPM_CONFIG_UPDATE_NOTIFIER=false \
    NPM_CONFIG_FUND=false \
    NPM_CONFIG_AUDIT=false \
    CHOKIDAR_USEPOLLING=true \
    WATCHPACK_POLLING=true \
    NEXT_TELEMETRY_DISABLED=1 \
    HOME=/tmp/home

RUN mkdir -p /tmp/home && chmod 1777 /tmp/home
WORKDIR /workspace
CMD ["sleep", "infinity"]
