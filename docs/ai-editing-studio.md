# AI 剪辑工作室

从首页侧栏打开 **AI 剪辑工作室**，地址为 `/studio`。同一份工程可以混用实拍、图片、代码动效和站内视频模型生成的镜头。右上角保存个人草稿。每次生成多轨画布都创建独立版本，继续修改画布不会改写原工作室草稿。

## 第一次试片

1. 打开「参考片」，上传有权使用的 MP4，或在资产库中选择已有 MP4。用「FireRed 拆镜」检测切点，或用「Popost 提取模板」读取镜头结构。参考片不会自动成为成片素材。
2. 在素材池添加自己的视频、图片和声音。点击「按参考节奏排片」即可离线粗剪。它循环使用素材，按镜头时长裁切，遇到素材过短会缩短对应镜头。未拆解时按素材顺序排列。无需模型费用。
3. 希望模型选片时填写主题、目标秒数和画幅。点击「Astra 生成脚本与分镜」可先审稿，点开「拆解、脚本与发布正文」修改。确认哪些素材会传给模型后再提交。选择「小说剧本」可以把设定或正文改写成分镜，长篇分集、角色档案沿用现有短剧工作室。
4. 在「镜头编排」中选择一镜，修改素材、入点、出点、字幕和旁白。动效可设标题、数据或引语版式、强调色和时长，渲染后绑定到当前镜头。工程 ZIP 可以导入兼容的 OpenMotion。需要写实新画面时选择「补镜」，确认站内模型报价再提交，从生成历史选用结果。
5. 选择配音、背景音乐，检查原片是否需要静音。「AI 合成配音」会按镜头顺序拼接旁白，全部为空时读取脚本，语音由 AI 合成。单次最多 2,000 字。旧素材如果缺失时长，可先下载、通过服务端代理上传后使用。部分浏览器直传的 MP3、WAV 可能没有时长。
6. 点击「保存画布并导出 MP4」，等待页面显示后台运行中再关闭页面。重新进入工作室后选择个人草稿，在「工程与成片」查看结果，点击画布中的「进入剪辑台」精修五条轨道。工作室保留最近 30 份导出入口，更早的画布仍在画布列表中。

「存为模板」保留各段时长、类型、画幅和动效样式，清除文案、文件和历史。打开模板后可先另存副本，再换题材与素材。

## 关掉网页后自动制作

启用 Astra 和 HyperFrames 后，可以直接点击「自动出片」。建议先试 15 至 30 秒。后台在同一个 River 任务中执行以下步骤。

1. 查询本人选中的资产，图片取缩略图，每段视频最多取 4 个带时间码的画面。参考模式会另行上传参考原片，调用 `video_read`，并尝试清除上游文件。
2. 模型输出剧本、发布正文和逐镜计划。服务端校验素材编号、画面来源、时间码与目标总长。自动模式只允许已授权素材和本地动效，不会自动向视频模型购买写实镜头。
3. 按需渲染 HyperFrames，勾选配音时调用语音服务并静音原片。如果语音超时长或后续制作失败，保留已完成的模型规划与素材供继续编辑。
4. 创建多轨画布，以 FFmpeg 合成 H.264/AAC MP4，使用 ffprobe 检查时长、画幅和音轨，再将成片与任务的关系写入 PostgreSQL。技术检查无法判断素材是否贴合脚本、发音是否准确或授权是否齐全。
5. 页面恢复后读取任务结果并写入草稿。若队列记录已清理，可通过草稿中的任务号找回已登记的自动成片与画布，尚未写入草稿的脚本等中间结果可能无法恢复。提交前或任务编号尚未保存时关闭页面，可能无法自动找回该次操作。

自动出片为 1 至 180 秒。单步计划最长 30 分钟、最多 80 镜、每镜至少 0.5 秒。单段动效最长 60 秒。模型每次可看最多 24 份画面素材，每个送分析的文件不超过 100 MiB。参考模式支持 MP4 文件，当前未提供短视频平台链接下载、外部图库自动采集、飞书回写或定时批量投产。

## 从本分支部署

沿用[连镜原部署说明](docker-production.md)准备 Docker Compose v2、数据库、密钥和存储。部署前备份现有数据库和素材卷。保留原来的 Compose 项目名和所有原密钥。建议先用隔离的数据库试运行。服务启动会执行新增迁移 `0097` 与 `0098`。旧版启动前要核对其迁移版本检查和备份恢复流程。

在仓库根目录的本地 `.env` 增加以下配置。示例中的空值须由管理员按需要填写，不要提交真实凭据。

```dotenv
STUDIO_USER_IDS=1
STUDIO_ENGINE_TOKEN=
STUDIO_ENGINE_TARGET=firered
STUDIO_ENGINE_CONCURRENCY=2
STUDIO_ENGINE_MEMORY=6g
STUDIO_OPENAI_API_KEY=
STUDIO_OPENAI_BASE_URL=https://api.openai.com/v1
STUDIO_OPENAI_MODEL=gpt-6.3-astra
STUDIO_VOICE_MODEL=gpt-4o-mini-tts
OPENMOTION_URL=
OPENMOTION_TOKEN=
```

- `STUDIO_ENGINE_TOKEN` 在后端和内部服务共用。使用 `openssl rand -hex 32` 生成随机值。引擎端口仅在 Compose 网络内使用。
- `STUDIO_USER_IDS` 是用户数字 ID 的逗号分隔列表。留空关闭外部引擎和模型，`*` 向所有已登录用户开放。示例中的 1 需换成实际授权账号。草稿与基础 FFmpeg 剪辑继续使用站内登录权限。Astra 和 AI 配音直接消耗部署者的上游额度，未接入连镜积分扣费，建议仅开放给内部账号并在上游设置限额。
- 模型服务需支持 [Responses 结构化输出和视频理解](https://developers.openai.com/api/docs/guides/tools-video-understanding)、文件上传与删除。配音需支持 `/audio/speech`。模型配置与普通画布渠道独立。未填写密钥时仍可按素材和参考节奏粗剪。外部模型会收到所选素材预览、文字和参考片，按素材授权与隐私要求使用。
- `OPENMOTION_URL` 使用现有服务根地址，`OPENMOTION_TOKEN` 需要目标工作区的项目写入权限。只有点击「导入 OpenMotion」才会上传动效工程。所有授权用户共用此工作区。无配置时可以下载单镜工程 ZIP。该功能不包含 OpenMotion 服务器本身，也不提供双向时间线同步。
- 默认 `firered` 镜像内置 CPU 版 PyTorch 和 TransNetV2。切换为 `lite` 可省去这些依赖。镜像依赖、平台及协议见[引擎说明](../studio-engine/README.md)。Popost 仅调用本地拆片与模板 CLI。对外提供服务前请先确认 [Popost 的附加许可](https://github.com/PopostAI/popost/blob/main/LICENSE)。

```sh
git switch feature/ai-editing-studio
docker compose -f docker-compose.yml -f docker-compose.studio.yml config --quiet
docker compose -f docker-compose.yml -f docker-compose.studio.yml build backend web agent studio-engine
docker compose -f docker-compose.yml -f docker-compose.studio.yml up -d --no-build
docker compose -f docker-compose.yml -f docker-compose.studio.yml ps
```

原版 `docker-compose.yml` 使用发布镜像。部署本分支时需同时指定覆盖文件，避免下一次启动切回原版。API 和独立 worker 需使用相同的模型配置并至少有一个启用的 worker。前端「已配置」表示管理员授权与依赖状态，不能保证第三方额度和接口可用。

## 诊断

- 引擎按钮不可用时检查账号 ID、容器健康状态、内部令牌及 `GET /api/v1/studio/capabilities`。只在 API 与 worker 配置上游凭据，勿放入浏览器环境变量。
- 提交相同用户、相同参数的进行中任务会复用队列记录。完成后再次提交会产生新任务，可能再次计费。先查询已有任务结果，避免重复生成。
- 碰到草稿版本冲突时保留当前页面，先另存副本再对比。成片与素材都使用原有本地或对象存储。备份时同时保留 PostgreSQL、存储卷、加密密钥。
- [Infinite Canvas](https://github.com/basketikun/infinite-canvas) 的插件市场和面板扩展适合后续参考。其纯 Web 版以浏览器存储为主。[影策](https://github.com/ddcat-ai/open-ai-canvas) 的时间线、分集管理、字幕转写和任务恢复也有参考价值。本分支复用连镜现有权限、资产和多轨编辑器，没有引入第二套画布运行时。
