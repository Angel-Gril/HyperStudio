# syntax=docker/dockerfile:1
# 构建上下文为 studio-engine/。lite 只运行 Node 引擎，firered 额外安装 CPU 场景检测。
FROM node:24-bookworm-slim AS deps
WORKDIR /app
COPY package*.json ./
ARG NPM_REGISTRY=
RUN if [ -n "$NPM_REGISTRY" ]; then export npm_config_registry="$NPM_REGISTRY"; fi \
    && npm ci --ignore-scripts --no-fund --no-audit
COPY *.mjs ./
COPY test/ ./test/
RUN npm test

FROM node:24-bookworm-slim AS base
# 仅替换 Debian 镜像主机，保留 debian 和 debian-security 路径及签名校验。
ARG APT_MIRROR=
RUN if [ -n "$APT_MIRROR" ]; then \
      case "$APT_MIRROR" in *[!a-zA-Z0-9.:/_-]*) exit 2 ;; http://*|https://*) ;; *) exit 2 ;; esac; \
      sed -i "s|http://deb.debian.org/|${APT_MIRROR%/}/|g" /etc/apt/sources.list.d/debian.sources; \
    fi \
    && apt-get update && apt-get install -y --no-install-recommends \
    ffmpeg chromium ca-certificates fonts-noto-cjk fonts-liberation tini \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY *.mjs *.py package*.json README.md ./
ENV HOST=0.0.0.0 PORT=8098 NODE_ENV=production CONTAINER=true \
    PUPPETEER_EXECUTABLE_PATH=/usr/bin/chromium \
    HYPERFRAMES_FFMPEG_PATH=/usr/bin/ffmpeg HYPERFRAMES_FFPROBE_PATH=/usr/bin/ffprobe
USER node
EXPOSE 8098
HEALTHCHECK --interval=15s --timeout=4s --retries=4 \
    CMD node -e "fetch('http://127.0.0.1:'+process.env.PORT+'/health').then(r=>process.exit(r.ok?0:1))"
ENTRYPOINT ["/usr/bin/tini", "--", "node", "server.mjs"]

FROM base AS firered
USER root
RUN apt-get update && apt-get install -y --no-install-recommends python3-venv libgomp1 \
    && rm -rf /var/lib/apt/lists/*
ENV FIRERED_PYTHON=/opt/venv/bin/python FIRERED_WEIGHTS=/opt/transnetv2.pth \
    PYTHONPATH=/opt/firered
RUN python3 -m venv /opt/venv \
    && /opt/venv/bin/pip install --no-cache-dir --no-deps --index-url https://download.pytorch.org/whl/cpu torch==2.11.0 \
    && /opt/venv/bin/pip install --no-cache-dir torch==2.11.0 transnetv2-pytorch==1.0.5 \
    && python3 build-firered.py /opt/firered \
    && ln -s /opt/venv/lib/python3.11/site-packages/transnetv2_pytorch/transnetv2-pytorch-weights.pth /opt/transnetv2.pth \
    && echo "a313d0b3bebfa9a71914b375bfdf918a30b5c3b1e6be51972d35dd8078b442de  /opt/transnetv2.pth" | sha256sum -c - \
    && /opt/venv/bin/python -c 'from firered import load_transnetv2_model_cached as load; load("/opt/transnetv2.pth", device="cpu")'
USER node

FROM base AS lite
