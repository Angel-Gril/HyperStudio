#!/usr/bin/env bash
# Run in the new deployment directory. Never rotate an existing installation's secrets.
set -euo pipefail
umask 077
command -v openssl >/dev/null
if [[ -e .env || -L .env ]]; then
  echo '保留已有 .env，未修改任何配置。' >&2
  exit 1
fi
tmp=$(mktemp ./.hyperstudio.XXXXXXXX)
trap 'rm -f -- "$tmp"' EXIT
{
  echo 'COMPOSE_PROJECT_NAME=hyperstudio'
  echo 'WEB_BIND=127.0.0.1'
  echo 'WEB_PORT=38080'
  echo 'APP_SERVER_ALLOWED_ORIGINS=http://localhost:38080'
  for key in POSTGRES_PASSWORD APP_JWT_SECRET APP_AI_SECRET_KEY AGENT_SERVICE_TOKEN STUDIO_ENGINE_TOKEN; do
    value=$(openssl rand -hex 32)
    printf '%s=%s\n' "$key" "$value"
  done
  echo 'STUDIO_USER_IDS='
} > "$tmp"
ln "$tmp" .env
echo '已生成 .env。请备份并根据实际访问地址修改 APP_SERVER_ALLOWED_ORIGINS。'
