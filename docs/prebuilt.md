# HyperStudio 预构建镜像

使用 Linux 主机、Docker Compose v2.23.1 或更新版本、Bash、curl 和 OpenSSL。以下步骤适用于新站。已有数据请先阅读下方升级说明。

## 新站安装

```bash
set -e
mkdir hyperstudio
cd hyperstudio
base=https://github.com/Angel-Gril/HyperStudio/releases/download/v0.12.0
for f in docker-compose.release.yml init-env.sh SHA256SUMS; do
  curl -fL --retry 3 "$base/$f" -o "$f" || exit 1
done
grep -E "  (init-env.sh|docker-compose.release.yml)$" SHA256SUMS > install.sha256
test "$(wc -l < install.sha256)" -eq 2
sha256sum --check install.sha256
bash init-env.sh
docker compose -f docker-compose.release.yml pull
docker compose -f docker-compose.release.yml up -d --no-build --wait
```

核对两个文件的校验结果均为 OK 再运行初始化。脚本只生成本地 `.env`，遇到同名文件会退出。默认仅本机可访问 `http://localhost:38080`。远程可先通过 SSH 转发该端口完成首个管理员注册，再配置 HTTPS 反向代理。修改 `.env` 中的 `APP_SERVER_ALLOWED_ORIGINS` 为实际访问来源。只在明确需要对外监听时修改 `WEB_BIND`，例如服务器的内网地址。

管理员在 `.env` 的 `STUDIO_USER_IDS` 填入授权账号的数字 ID，逗号分隔。留空时只开放基础剪辑。查询 ID 和配置模型见[剪辑指南](ai-editing-studio.md#开放剪辑引擎与模型)，采集和飞书见[工作室指南](workshops.md)。本安装方式所有 Compose 命令都只使用 `-f docker-compose.release.yml`。配置更新后重新执行上面的 up 命令。

## 镜像和权限

同一版本的 `ghcr.io/angel-gril/hyperstudio-backend`、`hyperstudio-web`、`hyperstudio-agent` 和 `hyperstudio-engine` 分别提供 Go 服务、网页、画布 Agent 和含 FireRed 的剪辑引擎。插件服务共用后端镜像，PostgreSQL 和 Redis 使用官方镜像。若 GHCR 要求登录，请使用有包读取权限的账号运行 `docker login ghcr.io`。不要把令牌写入 Compose 文件。

## 升级或迁移

备份 PostgreSQL、Agent SQLite、素材卷、对象存储配置和原始密钥。记录旧 Compose 项目名和卷名，在数据副本上验证迁移 0097–0099。保留原来的项目名和环境文件，缺少的服务令牌分别用 `openssl rand -hex 32` 补齐。确认监听地址、端口和反向代理，在维护窗口停用旧版 updater。下载并校验目标版本的 Compose 文件后，用原项目名重新 pull 和 up。切勿删除数据卷。回滚时一并恢复与旧版本匹配的备份。
