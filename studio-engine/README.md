# 连镜剪辑引擎

这是给连镜后端使用的内部 HTTP 服务。任务、权限、用户文件和素材入库由连镜管理。服务接收结构化文案、MP4 视频和配图文件，不接收脚本、命令或网络素材地址。建议仅对同一私有网络上的后端开放，设置容器 CPU、内存、临时盘和进程数限额。

## 启动

在 `studio-engine/` 构建，任选一个目标。

```sh
docker build --target firered -t video-canvas-studio .
# 无需镜头检测模型时可选较小的镜像
docker build --target lite -t video-canvas-studio-lite .
```

`firered` 目标包含本地 CPU 切镜模型。首次构建需要访问 npm、Debian、PyPI、PyTorch CPU 源和 GitHub Raw。默认 Dockerfile 目标 `lite` 含 HyperFrames、OpenMotion ZIP 和 Popost。两者都能通过配置接入独立运行的 OpenMotion。后端的 `STUDIO_ENGINE_URL` 应使用容器网络地址，例如 `http://studio-engine:8098`。后端与本服务的 `STUDIO_ENGINE_TOKEN` 需一致，仅由管理员注入。连镜后端还需设置 `STUDIO_USER_IDS` 以开放账号。

| 环境变量 | 作用 |
|---|---|
| `STUDIO_ENGINE_TOKEN` | 必填，随机高强度 Bearer 密钥。禁止放在前端 |
| `HOST`、`PORT` | 本地默认 `127.0.0.1` 和 `8098`，镜像默认监听容器内所有网卡 |
| `STUDIO_ENGINE_CONCURRENCY` | 同时运行的操作数，默认 2，范围 1 到 16。超额返回 429，任务超时为 14 分钟 |
| `OPENMOTION_URL`、`OPENMOTION_TOKEN` | OpenMotion 服务根地址及具备 `projects:write` 和编辑者权限的工作区 PAT。多个连镜用户会写入同一工作区。公网连接请用 HTTPS |
| `PUPPETEER_EXECUTABLE_PATH` | Chromium 或 Chrome 的绝对路径，镜像已配置 |
| `FIRERED_PYTHON`、`FIRERED_WEIGHTS` | 解释器与可信的 TransNetV2 权重的绝对路径，firered 镜像已配置 |

## 能力和限制

- [HyperFrames](https://github.com/heygen-com/hyperframes) 根据标题、数字或引用样式生成独立的 HTML 与本地 GSAP 文件，交给官方 CLI 输出 30 fps 无声 MP4。支持 9:16、16:9、1:1 和 0.5 到 60 秒。配音和背景音乐留给多轨工作台。
- [OpenMotion](https://github.com/nexu-io/openmotion/blob/ca42dc05af6dd9ae2b037ed0d42b9dcc89702ddc/docs/project-archives.md) 支持导入单镜头 HyperFrames 源工程 ZIP。没有配置远程服务时，可下载 ZIP 并在 Studio 的「全部项目 → 导入项目」中打开。远程导入会将本次动效工程上传到配置的工作区并创建独立副本，返回项目编号。只有显式调用导入接口才会上传。调用方可传稳定的 `request_id` 让相同请求在上游去重。
- [Popost](https://github.com/PopostAI/popost) 使用本地 `video describe --no-speech --no-sound-analysis` 与 `video template save`，返回按帧数算出的时间码和模板。复刻接口沿用该模板，继续在本机执行填充、渲染和对比。无语音转写、云端声音分析、OCR 或社交链接抓取。对外提供托管服务前请核对其[附加许可](https://github.com/PopostAI/popost/blob/main/LICENSE)。
- [FireRed-OpenStoryline](https://github.com/FireRedTeam/FireRed-OpenStoryline/blob/c9e945215586f45c12a61c1951ee9a8e9c43a027/src/open_storyline/nodes/core_nodes/split_shots.py) 提供镜头边界检测和短镜头合并。构建时校验固定版本源码的 SHA-256，保留 Apache-2.0 许可并标明去除的 MCP 节点依赖。使用 transnetv2-pytorch 1.0.5 包内的 MIT 授权权重。切点最小间距 500 毫秒，输出镜头清单，选材、文案和编排由连镜负责。

## 接口

`GET /health` 仅报告服务是否存活。其余请求需 `Authorization: Bearer <STUDIO_ENGINE_TOKEN>`。能力接口反映本地依赖和配置是否存在，不探测远端可用性。

| 接口 | 输入 | 输出 |
|---|---|---|
| `GET /v1/capabilities` | 无 | `hyperframes`、`openmotion`、`popost`、`firered`、`zip` 布尔值 |
| `POST /v1/hyperframes/render` | JSON 动效参数 | MP4 |
| `POST /v1/openmotion/archive` | JSON 动效参数 | ZIP 源工程 |
| `POST /v1/openmotion/import` | JSON 动效参数 | `project_id` |
| `POST /v1/popost/analyze` | 原始 `video/mp4` | `shots`、`summary`、`template` |
| `POST /v1/popost/remix` | `multipart/form-data`，见下文 | 成品、可编辑工程和质量报告 |
| `POST /v1/firered/analyze` | 原始 `video/mp4` | `shots`、`summary` |

示例动效参数如下。标题最多 60 字，副标题最多 120 字，样式可选 `title`、`stats` 或 `quote`。JSON 最大 16 KiB，MP4 最大 100 MiB，时长为 0.5 秒至 30 分钟，单帧最多 4096 × 2160 像素。临时工作目录在任务结束后清理。

```json
{"title":"画面如何讲好一个故事","subtitle":"三种剪辑节奏","ratio":"9:16","duration_ms":3000,"style":"title","accent":"#5BE3C3"}
```

### 复刻视频或图文

传入文本字段 `spec`（JSON 字符串）和从 `asset0` 开始连续编号的素材文件。单文件上限 100 MiB，整个请求（含表单字段和分隔符）上限 180 MiB。引擎接受 JPEG、PNG、WebP 图片及 MP4 视频。后端只发送当前用户有权使用的素材字节。返回的 `files` 数组按顺序包含成品和 `project.zip`，各项包含 `name`、`mime` 和 Base64 编码的 `data`，解码后合计不超过 160 MiB。引擎在任务结束时删除临时文件。

**视频**另传 `input` 参考 MP4，时长 0.5 至 300 秒，最多 80 镜和 60 fps。替换素材可以混用 1 至 12 张图片或视频。

```json
{"kind":"video","title":"山间的一天"}
```

按顺序把素材填进参考片的镜头。素材数量不足时轮流使用，每段视频按入点续接，长度不足时循环补齐。多于镜头数量的素材会跳过。Popost 依次执行 `video template fill`、`video render --cloud off` 和 `video compare`。输出静音 `video.mp4`，配音与混音可在剪辑工作室完成。参考片本身不打入工程。

`report.summary` 显示时长、对比帧数和综合相似度。`report.samples` 给出逐镜参考时间 `at_ms` 与 Popost 评分 `similarity`。工程中的 `review.json` 还按参考帧率保存缩小至 160 × 90 后的逐帧 SSIM。相似度反映结构与画面差异，无法衡量文案准确性或成片质量。

**图文**传 1 至 9 页，`asset` 是从 0 开始的配图编号，可省略或跨页复用。每页标题最多 120 字，正文最多 1000 字。画幅支持 3:4、9:16、16:9 和 1:1。

```json
{"kind":"carousel","title":"山间的一天","ratio":"3:4","accent":"#96FACB","pages":[{"title":"日出","body":"第一束光越过山脊","asset":0},{"title":"日落","body":"最后一抹金色藏进山谷"}]}
```

引擎将每页文案和配图排进可编辑的 HTML 图层，检查文字实际边界并缩小溢出文字。仍然放不下的段落请拆页。Popost 本地导出 `page-1.png` 等图片。图文采用工作室内置版式，保留可编辑正文，不自动识别原图中的字形、布局或文字。`report.corrected` 表示本次是否自动循环补齐短视频或缩小文字。

**再次编辑**时在解压目录修改 `project/video.json` 或 `book/pages/*.html`，用 Popost 4.6.29 执行对应命令。

```sh
popost video render project --out again.mp4 --cloud off
popost render --dir book
```

## 开发和验证

本机使用 Node 22.19+、FFmpeg 5.1+、ffprobe 和 Chrome。Windows 若工具安装在项目内，另设 `HYPERFRAMES_FFMPEG_PATH` 与 `HYPERFRAMES_FFPROBE_PATH` 到可执行文件，且两者需在 PATH 中。

```sh
npm ci --ignore-scripts
npm test
STUDIO_MEDIA_TEST=1 npm test
```

最后一项会调用官方 HyperFrames 渲染竖屏 MP4，再用 Popost 从同一段成片提取模板。还会执行混合镜头复刻、短视频补齐、逐帧比较和图文排版校正，解压两个项目并再次渲染。另设 `STUDIO_FIRERED_TEST=1` 可用合成的双色视频测试真实切点。OpenMotion 默认通过本地 HTTP 替身校验请求和响应，避免向真实工作区写入测试项目。

本机要启用 FireRed，可用 Python 3.11+ 在独立虚拟环境安装 `torch==2.11.0` 与 `transnetv2-pytorch==1.0.5`，执行 `python build-firered.py /path/to/detector`，把目标目录加入 `PYTHONPATH`，将 `FIRERED_PYTHON` 设为虚拟环境的解释器，`FIRERED_WEIGHTS` 指向该环境的 `site-packages/transnetv2_pytorch/transnetv2-pytorch-weights.pth`。
