# HyperStudio 使用与部署指南

[做一个四秒片头](#做一个四秒片头) · [参考片剪辑](#第一次试片) · [自动出片](#关掉网页后自动制作) · [首次部署](#部署-hyperstudio) · [已有连镜实例](#已有连镜实例) · [返回首页](../README.md)

从首页侧栏打开 **AI 剪辑工作室**，地址为 `/studio`。同一份工程可以混用实拍、图片、代码动效和站内视频模型生成的镜头。右上角保存个人草稿。每次生成多轨画布都创建独立版本，继续修改画布不会改写原工作室草稿。

## 做一个四秒片头

[下载《光影实验室》静音样片](assets/studio/light-study.mp4) 或 [查看动图](assets/studio/light-study.gif)。下面按手动方式制作同款片头，只需管理员开放 HyperFrames。若想先试基础导出，按[两张图片试剪](../README.md#三步开始)操作，无需配置模型。

1. 新建项目，选「主题文案」，将输出画幅设为 9:16，目标秒数设为 4。在「镜头编排」点「添加镜头」，选中「动效」。
2. 按下表填写第一镜，点「渲染动效」。等画面出现后再添加第二镜，填写第二行并渲染。可把强调色设置为青绿色。
3. 检查「镜头编排」显示两镜、四秒、待补为零。保持配音和背景音乐为空，勾选「静音原片」，点「保存画布并导出 MP4」。
4. 如果下一期要沿用版式，点「存为模板」。打开模板另存副本，填写新标题和字幕，分别渲染两镜。

| 入点 → 出点 | 版式 | 标题 | 字幕 |
| --- | --- | --- | --- |
| 0 → 2 秒 | 片头标题 | 光影实验室 | 观察光线中的变化 |
| 0 → 2 秒 | 数据强调 | 24 帧 | 每秒二十四帧 |

每个镜头的入点、出点相对各自的素材。两段都从 0 秒开始，在成片里依次占据第 0–2 秒、第 2–4 秒。「24 帧」是画面文案，样片实际导出帧率为 30 fps。

[![两镜动效工程，展示镜头编排、动效参数和导出入口](assets/screenshots/studio-overview.png)](assets/screenshots/studio-overview.png)

## 第一次试片

1. 打开「参考片」，上传有权使用的 MP4，或在资产库中选择已有 MP4。用「FireRed 拆镜」检测切点，或用「Popost 提取模板」读取镜头结构。参考片不会自动成为成片素材。
2. 在素材池添加自己的视频、图片和声音。点击「按参考节奏排片」即可离线粗剪。它循环使用素材，按镜头时长裁切，遇到素材过短会缩短对应镜头。未拆解时按素材顺序排列。无需模型费用。
3. 希望模型选片时填写主题、目标秒数和画幅。点击「Astra 生成脚本与分镜」可先审稿，点开「拆解、脚本与发布正文」修改。确认哪些素材会传给模型后再提交。选择「小说剧本」可以把设定或正文改写成分镜，长篇分集、角色档案沿用现有短剧工作室。
4. 在「镜头编排」中选择一镜，修改素材、入点、出点、字幕和旁白。动效可设标题、数据或引语版式、强调色和时长，渲染后绑定到当前镜头。工程 ZIP 可以导入兼容的 OpenMotion。需要写实新画面时选择「补镜」，确认站内模型报价再提交，从生成历史选用结果。
5. 选择配音、背景音乐，检查原片是否需要静音。「AI 合成配音」会按镜头顺序拼接旁白，全部为空时读取脚本，语音由 AI 合成。单次最多 2,000 字。旧素材如果缺失时长，可先下载、通过服务端代理上传后使用。部分浏览器直传的 MP3、WAV 可能没有时长。
6. 点击「保存画布并导出 MP4」，等待页面显示后台运行中再关闭页面。重新进入工作室后选择个人草稿，在「工程与成片」查看结果，点击画布中的「进入剪辑台」精修五条轨道。工作室保留最近 30 份导出入口，更早的画布仍在画布列表中。

[![参考片拆解与脚本示例](assets/screenshots/studio-reference.png)](assets/screenshots/studio-reference.png)

「存为模板」保留各段时长、类型、画幅和动效样式，清除文案、文件和历史。打开模板后可先另存副本，再换题材与素材。

## 关掉网页后自动制作

启用 Astra 和 HyperFrames 后，可以直接点击「自动出片」。建议先试 15 至 30 秒。后台在同一个 River 任务中执行以下步骤。

1. 查询本人选中的资产，图片取缩略图，每段视频最多取 4 个带时间码的画面。参考模式优先上传原片，核验 `video_read` 的结果，并尝试清除上游文件。若网关的 `POST /files` 返回 404、405 或 501，且本地成功抽帧，改用最多 6 张带时间码的参考画面和可用切点。此时无法分析声音。当前服务进程会记住该网关缺少上传能力，重启后重新探测。鉴权失败、限流和服务器异常不会触发降级。
2. 模型输出剧本、发布正文和逐镜计划。服务端校验素材编号、画面来源、时间码与目标总长。自动模式只允许已授权素材和本地动效，不会自动向视频模型购买写实镜头。
3. 按需渲染 HyperFrames，勾选配音时调用语音服务并静音原片。如果语音超时长或后续制作失败，保留已完成的模型规划与素材供继续编辑。
4. 创建多轨画布，以 FFmpeg 合成 H.264/AAC MP4，使用 ffprobe 检查时长、画幅和音轨，再将成片与任务的关系写入 PostgreSQL。技术检查无法判断素材是否贴合脚本、发音是否准确或授权是否齐全。
5. 页面恢复后读取任务结果并写入草稿。若队列记录已清理，可通过草稿中的任务号找回已登记的自动成片与画布，尚未写入草稿的脚本等中间结果可能无法恢复。提交前或任务编号尚未保存时关闭页面，可能无法自动找回该次操作。

自动出片为 1 至 180 秒。单步计划最长 30 分钟、最多 80 镜、每镜至少 0.5 秒。单段动效最长 60 秒。模型每次可看最多 24 份画面素材，每个送分析的文件不超过 100 MiB。参考模式支持 MP4 文件。链接采集、图库搜索、复刻、飞书回写和批量排期见[独立工作室指南](workshops.md)。

## 部署 HyperStudio

> **4 GB 内存主机建议先用轻量版。** 在源码构建前将 `.env` 中的 `STUDIO_ENGINE_TARGET` 改为 `lite`，设置 `STUDIO_ENGINE_MEMORY=1536m` 和 `STUDIO_ENGINE_CONCURRENCY=1`。这会省去 FireRed 和 PyTorch，保留 Popost 与 HyperFrames。内存限制是上限，长视频仍可能耗尽内存。预构建的完整镜像不会因设置构建目标而变成轻量版。

### 新装一套独立服务

以下命令在装有 Git、OpenSSL 和 [Docker Compose v2 或更高版本](https://docs.docker.com/compose/install/) 的 Linux 主机上运行。首次构建需能访问镜像仓库和[引擎依赖源](../studio-engine/README.md)。同机有连镜时先确认新项目名和端口未占用。迁移请直接看[已有连镜实例](#已有连镜实例)。

```bash
git clone --branch main https://github.com/Angel-Gril/HyperStudio.git
cd HyperStudio
```

在新克隆的仓库根目录生成本机专用的 `.env`。下面的命令遇到已有文件会停止，五个密钥分别生成。请妥善备份这个文件，不要提交到 Git。

```bash
(
  set -eu
  set -C
  umask 077
  {
    echo 'COMPOSE_PROJECT_NAME=hyperstudio'
    echo 'WEB_PORT=38080'
    echo 'APP_SERVER_ALLOWED_ORIGINS=http://localhost:38080'
    for key in POSTGRES_PASSWORD APP_JWT_SECRET APP_AI_SECRET_KEY AGENT_SERVICE_TOKEN STUDIO_ENGINE_TOKEN
    do
      value=$(openssl rand -hex 32)
      printf '%s=%s\n' "$key" "$value"
    done
    echo 'STUDIO_USER_IDS='
    echo 'STUDIO_ENGINE_TARGET=firered'
  } > .env
)
```

启动前编辑 `.env`。将 `APP_SERVER_ALLOWED_ORIGINS` 改成浏览器实际访问的来源，包含协议、主机及非默认端口，例如 `https://studio.example.com`。同机另开服务时同步调整 `WEB_PORT` 和访问地址。默认端口会发布到宿主机，首个注册用户成为超级管理员，请先限制外部访问。

### 构建并启动

网络受限时，源码构建可在 `.env` 选填以下参数。留空使用默认源，避免在构建参数里写入令牌或密码。

| 参数 | 用途 |
| --- | --- |
| `GOPROXY` | 后端 Go 模块代理，默认 `https://proxy.golang.org,direct` |
| `NPM_REGISTRY` | 前端 Bun 和剪辑引擎 npm 的包仓库地址 |
| `APT_MIRROR` | 剪辑引擎的 Debian 镜像根地址，例如 `https://mirrors.example.org`，需同时提供 `/debian` 与 `/debian-security` |

在仓库根目录执行。基础 Compose 文件使用连镜发布镜像，必须同时指定 [studio 覆盖文件](../docker-compose.studio.yml)。插件服务复用本地构建的后端镜像。

```bash
docker compose -f docker-compose.yml -f docker-compose.studio.yml config --quiet
docker compose -f docker-compose.yml -f docker-compose.studio.yml build backend web agent studio-engine
docker compose -f docker-compose.yml -f docker-compose.studio.yml up -d --no-build
docker compose -f docker-compose.yml -f docker-compose.studio.yml ps
```

在配置的地址访问站点（本机默认 `http://localhost:38080`），注册并登录。打开 `/studio`，先用两张图片试剪，确认能生成画布和 MP4。

### 开放剪辑引擎与模型

在服务器查询已注册账号的数字 ID。

```bash
docker compose -f docker-compose.yml -f docker-compose.studio.yml exec postgres sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "SELECT id, username, role FROM users WHERE deleted_at IS NULL ORDER BY id;"'
```

修改 `.env` 中已有的 `STUDIO_USER_IDS`，例如授权账号 2 和 7 时填 `STUDIO_USER_IDS=2,7`。如需模型服务或导入 OpenMotion，按需添加下列选项。模型名为仓库默认配置，请按供应商实际开放的能力填写。

```dotenv
STUDIO_ENGINE_CONCURRENCY=2
STUDIO_ENGINE_MEMORY=6g
STUDIO_OPENAI_API_KEY=
STUDIO_OPENAI_BASE_URL=https://api.openai.com/v1
STUDIO_OPENAI_MODEL=gpt-6.3-astra
STUDIO_VOICE_MODEL=gpt-4o-mini-tts
# 可选：为长素材镜头打标、参考片语音转写（ASR）和逐镜配音（TTS）分别接入独立 OpenAI 兼容网关（如千问）
STUDIO_VISION_API_KEY=
STUDIO_VISION_BASE_URL=
STUDIO_VISION_MODEL=
STUDIO_VISION_API=
STUDIO_ASR_API_KEY=
STUDIO_ASR_BASE_URL=
STUDIO_ASR_MODEL=
STUDIO_TTS_API_KEY=
STUDIO_TTS_BASE_URL=
STUDIO_TTS_MODEL=
STUDIO_TTS_VOICE=
OPENMOTION_URL=
OPENMOTION_TOKEN=
```

只改授权或接口时，执行以下命令让新配置生效，再刷新工作室。切换 `STUDIO_ENGINE_TARGET` 后需重新[构建并启动](#构建并启动)。

```bash
docker compose -f docker-compose.yml -f docker-compose.studio.yml up -d --no-build backend studio-engine
```

- `STUDIO_ENGINE_TOKEN` 在后端和内部服务共用。使用 `openssl rand -hex 32` 生成随机值。引擎端口仅在 Compose 网络内使用。
- `STUDIO_USER_IDS` 是用户数字 ID 的逗号分隔列表。留空关闭外部引擎和模型，`*` 向所有已登录用户开放。草稿与基础 FFmpeg 剪辑继续使用站内登录权限。Astra 和 AI 配音直接消耗部署者的上游额度，未接入连镜积分扣费，建议仅开放给内部账号并在上游设置限额。
- 规划服务需支持 Responses 结构化输出。发送流式请求，可读取 SSE 的 `response.completed` 或完整 JSON 回复。原片分析需要文件上传、删除和 `video_read`，采样帧模式需要图像输入。长视频素材在素材池点击「拆镜打标」后会通过 FireRed（或 FFmpeg）切分镜头并用视觉模型生成语义目录（数据库迁移 `0100_studio_asset_shots.sql`），Astra 规划时自动挂载该目录按真实切点选片；「多片归纳共通点」可同时分析 2–5 条参考片的节奏、音频停顿、可选 ASR 逐字稿与关键帧，生成可复用方法论。配音支持独立 `STUDIO_TTS_*` 端点，自动出片包含逐镜旁白时会按镜合成并微调镜头时长对齐。模型配置与普通画布渠道独立。未配置模型时仍可按素材顺序粗剪。提取参考节奏需要已授权的本地引擎。外部模型会收到所选素材预览、文字和参考片，按素材授权与隐私要求使用。
- `OPENMOTION_URL` 使用现有服务根地址，`OPENMOTION_TOKEN` 需要目标工作区的项目写入权限。只有点击「导入 OpenMotion」才会上传动效工程。所有授权用户共用此工作区。无配置时可以下载单镜工程 ZIP。该功能不包含 OpenMotion 服务器本身，也不提供双向时间线同步。
- 默认 `firered` 镜像内置 CPU 版 PyTorch 和 TransNetV2。切换为 `lite` 可省去这些依赖。镜像依赖、平台及协议见[引擎说明](../studio-engine/README.md)。Popost 在本地执行拆片、模板填充、复刻渲染和对比。对外提供服务前请先确认 [Popost 的附加许可](https://github.com/PopostAI/popost/blob/main/LICENSE)。

### 已有连镜实例

- **同机试用**时按[独立安装](#新装一套独立服务)操作，使用不同的项目名、端口和独立存储。原始 Compose 文件的默认项目名为 `video-canvas`，请避免两套实例共用同一数据库或素材卷。
- **迁移原站**时先备份 PostgreSQL、Agent SQLite、素材、对象存储配置和 `.env`，在数据副本验证迁移。核对已有数据库的迁移记录，工作室引入了 `0097`、`0098` 和 `0099`。存在同号不同内容或未知迁移时先解决版本冲突。旧版程序可能拒绝连接迁移后的数据库，回退时应一并恢复匹配的备份。
- 确认迁移后，在维护窗口沿用原站的 Compose 项目名、数据卷和原密钥。将原配置用于 HyperStudio 源码目录，补齐缺少的 `AGENT_SERVICE_TOKEN` 和 `STUDIO_ENGINE_TOKEN`，每项分别用 `openssl rand -hex 32` 生成。按需添加 `STUDIO_USER_IDS` 和模型配置。停用原版 updater 服务和对应的 Compose profile，移除运行配置中的 `UPDATER_TOKEN`，再按[构建并启动](#构建并启动)执行。
- **更新 HyperStudio** 时先备份，确认 `origin` 指向本仓库，在干净的 `main` 分支执行 `git pull --ff-only origin main`，再用两份 Compose 文件重新构建并启动。连镜原版一键升级会切回原版镜像。

API 和独立 worker 需使用相同的模型配置并至少有一个启用的 worker。前端「已配置」表示管理员授权与依赖状态，不能保证第三方额度和接口可用。

## 诊断

- 引擎按钮不可用时检查账号 ID、容器健康状态、内部令牌及 `GET /api/v1/studio/capabilities`。只在 API 与 worker 配置上游凭据，勿放入浏览器环境变量。
- 提交相同用户、相同参数的进行中任务会复用队列记录。完成后再次提交会产生新任务，可能再次计费。先查询已有任务结果，避免重复生成。
- 碰到草稿版本冲突时保留当前页面，先另存副本再对比。成片与素材都使用原有本地或对象存储。备份时同时保留 PostgreSQL、存储卷、加密密钥。
- [Infinite Canvas](https://github.com/basketikun/infinite-canvas) 的插件市场和面板扩展适合后续参考。其纯 Web 版以浏览器存储为主。[影策](https://github.com/ddcat-ai/open-ai-canvas) 的时间线、分集管理、字幕转写和任务恢复也有参考价值。HyperStudio 复用连镜现有权限、资产和多轨编辑器，没有引入第二套画布运行时。
