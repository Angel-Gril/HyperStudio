<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/brand/logo-dark.svg" />
    <img src="docs/assets/brand/logo-light.svg" alt="连镜 Logo" width="64" />
  </picture>
</p>

<div align="center">

# HyperStudio

**从选题、参考片或小说开始，导出视频，保留可编辑的时间线。**

[AI 剪辑工作室](#ai-剪辑工作室) · [试剪](#三步开始) · [部署](#自己部署) · [English](README.en.md)

</div>

HyperStudio 是基于 [连镜](https://github.com/zaylora/video-canvas) 二次开发的完整视频创作平台。它保留了连镜的无限画布、短剧工作室、营销工作室和资产库，新增 **AI 剪辑工作室**。你可以把实拍素材、代码动效和 AI 生成的镜头剪到同一条时间线上。

## 你能做什么

### AI 剪辑工作室

从首页侧栏打开 **AI 剪辑工作室**（`/studio`）。左边放文案和素材，中间预览、排列镜头，右边改单个镜头的画面、字幕和旁白。可以让服务器直接出片，也可以先审脚本，再逐镜调整。

<table>
  <tr><th width="66%">工作室 · 编排两个镜头</th><th width="34%">导出预览</th></tr>
  <tr>
    <td><a href="docs/assets/screenshots/studio-overview.png"><img src="docs/assets/screenshots/studio-overview.png" alt="光影实验室草稿，左侧为竖屏文案，中间为两个两秒镜头，右侧为片头标题和配音设置" /></a></td>
    <td><a href="docs/assets/studio/light-study.mp4"><img src="docs/assets/studio/light-study.gif" alt="四秒竖屏动效，光影实验室标题切换为数字 24 帧" /></a></td>
  </tr>
</table>

**《光影实验室》** 用两秒片头引出主题，再用两秒突出「24 帧」。下一期介绍慢动作时，把第二镜改成「120 帧」，换一句字幕，重新渲染这一镜就能导出新版。截图使用演示数据，右侧动图来自实际渲染的样片。

[查看原尺寸界面](docs/assets/screenshots/studio-overview.png) · [获取静音 MP4 样片](docs/assets/studio/light-study.mp4)（4 秒，1080 × 1920，30 fps）· [照着做一遍](docs/ai-editing-studio.md#做一个四秒片头)

#### 从哪里开始

| 你手头有 | 选择入口 | 可以做什么 |
| --- | --- | --- |
| 一句选题、口播稿或产品介绍 | 主题文案 | 指定时长和画幅，让 Astra 写脚本、发布正文，给每个镜头选画面、写字幕和旁白。 |
| 一条有权使用的 MP4 | 参考片 | 找出换镜点，套用镜头时长，用自己的素材剪一条新片。也可以让模型分析参考片，再为新主题规划分镜。 |
| 小说片段、设定或剧本 | 小说剧本 | 把文字改成一组镜头，逐镜选素材或补画面。制作连续剧时，可先在短剧工作室整理分集、角色和场景。 |

#### 用自己的素材剪出参考片的节奏

假如你喜欢一条咖啡短片从全景切到细节的节奏，想用手头的茶园、茶叶和冲泡特写剪一条新片，可以这样做。

1. **找切点。** 选「参考片」，上传授权 MP4。用「FireRed 拆镜」定位切点，或用「Popost 提取模板」提取镜头结构。参考片不会自动混入新片。
2. **换画面。** 把自己的视频和图片加入素材池。点「按参考节奏排片」，先看每个镜头停留多久。素材不够时会循环使用，片段太短时会按可用长度截取。
3. **让 AI 重新选片。** 如果希望 AI 按内容选镜，写明新主题，选择「Astra 生成脚本与分镜」。展开「拆解、脚本与发布正文」审稿。重新规划会替换当前分镜，想保留粗剪就先「另存副本」。
4. **精修并复用。** 调整入点和出点、改字幕、选配音和背景音乐。点「存为模板」保留画幅、镜头类型、时长和动效样式。下次打开模板另存副本，就能换一批素材和文案。

<details>
<summary>展开查看参考片、拆镜结果和可编辑脚本</summary>

[![参考片模式，左侧已识别两镜，中间展开参考拆解、脚本和发布正文](docs/assets/screenshots/studio-reference.png)](docs/assets/screenshots/studio-reference.png)

图中把《光影实验室》作为参考片，展示识别出两镜后如何查看脚本。

</details>

#### 一条片里可以混用三种镜头

| 镜头 | 以一条 60 秒的科技资讯为例 | 在工作室里怎么做 |
| --- | --- | --- |
| 动效 | 0–5 秒开场，20–35 秒展示参数，50–60 秒收尾 | 选「片头标题」「数据强调」或「引语」，调颜色和时长，点「渲染动效」。HyperFrames 生成独立片段，也能下载单镜工程 ZIP 或导入已配置的 OpenMotion。 |
| 素材 | 5–20 秒展示产品实拍 | 选素材池里的视频或图片，裁出需要的片段。换掉其中一镜不会重做其他镜头。 |
| 补镜 | 35–50 秒展示缺少的使用场景 | 写提示词，选站内视频模型，确认费用后提交。生成后选用合适的结果，必要时分成多个镜头。 |

#### 直接出片，或者继续剪

- **先看成片**。配置 Astra 和 HyperFrames 后点「自动出片」，服务器会用素材池和代码动效制作最长 180 秒的视频，可选 AI 配音。自动流程不会购买补镜。等任务编号保存后可以关页，稍后打开草稿，在「工程与成片」取回 MP4 和画布。
- **逐轨精修**。点「创建多轨画布」，或「保存画布并导出 MP4」，再从画布进入剪辑台。每次创建的画布独立保存，调整时间线不会改写工作室草稿。

[![山间的一天多轨剪辑台，五幅山景在主轨依次排列，另有叠加、字幕、配音和背景音乐](docs/assets/screenshots/studio-timeline.png)](docs/assets/screenshots/studio-timeline.png)

**《山间的一天》** 是另一个 15 秒示例。五张插图从黎明排到星夜，每张停留三秒。想让日出多停留一秒，可以拉长主轨片段，再对齐字幕和旁白，单独调低背景音乐。

> 参考片支持上传或从资产库选择 MP4，单个文件上限 100 MiB。采集、复刻与排期可从下方三个独立入口开始。使用模型前请确认素材授权和费用。[查看模型、数据传输与限制](docs/ai-editing-studio.md#关掉网页后自动制作)

### 从灵感到批量生产

三个工作室共享个人素材库。可以先收藏一篇公开帖子，选两张自己的图片，做成可复用的图文模板，再安排明晚导出。

| 首页侧栏 | 可以做什么 | 交付内容 |
| --- | --- | --- |
| 灵感工作室 `/inspirations` | 解析公开链接，收藏正文和附件，按标签搜索，选配 Pexels 素材或 Astra 拆解 | 个人收藏、分析和分镜，可转入剪辑或复刻 |
| 爆款复刻工作室 `/remix` | 用 Popost 按参考片节奏填入替换素材，或逐页编辑图文、调整配色和画幅 | 静音 MP4 或逐页 PNG、质检报告和可编辑 ZIP |
| 自动化生产中心 `/production` | 把视频、图文、AI 拆解和自动出片加入同一批，立即、定时或每日执行 | 服务器任务记录、结果下载、可选飞书多维表格回写 |

[![灵感收藏与图文复刻，使用本地演示数据](docs/assets/screenshots/workshops.png)](docs/assets/screenshots/workshops.png)

链接能否取得正文和原片取决于公开页面及解析器。图文采用内置版式，逐帧比较用于检查差异。详见[三模块使用指南与配置](docs/workshops.md)。

### 短剧工作室：把小说做成分集短剧

- 导入长剧本或小说，AI 研读后产出故事大纲和分集剧本。
- 自动拆出角色、场景、道具，统一管理成资产。
- 按分镜生成视频；角色的主图和音色会自动带到用到他的镜头里。

<table>
  <tr>
    <th width="50%">全流程总览</th>
    <th width="50%">剧本与大纲研读</th>
  </tr>
  <tr>
    <td><a href="docs/assets/screenshots/短剧工作室-总览.png"><img src="docs/assets/screenshots/短剧工作室-总览.png" alt="短剧工作室-全流程总览" /></a></td>
    <td><a href="docs/assets/screenshots/短剧工作室-剧本.png"><img src="docs/assets/screenshots/短剧工作室-剧本.png" alt="短剧工作室-剧本与大纲研读" /></a></td>
  </tr>
  <tr>
    <th>角色与场景资产管理</th>
    <th>故事板与提示词转写</th>
  </tr>
  <tr>
    <td><a href="docs/assets/screenshots/短剧工作室资产管理.png"><img src="docs/assets/screenshots/短剧工作室资产管理.png" alt="短剧工作室-资产管理" /></a></td>
    <td><a href="docs/assets/screenshots/短剧工作室-故事板.png"><img src="docs/assets/screenshots/短剧工作室-故事板.png" alt="短剧工作室-故事板与提示词转写" /></a></td>
  </tr>
  <tr>
    <th>分镜片场与视频生成</th>
    <th>音色库</th>
  </tr>
  <tr>
    <td><a href="docs/assets/screenshots/短剧工作室分镜.png"><img src="docs/assets/screenshots/短剧工作室分镜.png" alt="短剧工作室-分镜片场" /></a></td>
    <td><a href="docs/assets/screenshots/音色库.png"><img src="docs/assets/screenshots/音色库.png" alt="资产-音色库" /></a></td>
  </tr>
  <tr>
    <th colspan="2">剪辑工作台</th>
  </tr>
  <tr>
    <td colspan="2"><a href="docs/assets/screenshots/%E5%89%AA%E8%BE%91%E5%B7%A5%E4%BD%9C%E5%8F%B0.png"><img src="docs/assets/screenshots/%E5%89%AA%E8%BE%91%E5%B7%A5%E4%BD%9C%E5%8F%B0.png" alt="剪辑工作台" /></a></td>
  </tr>
</table>

### 营销工作室：把商品图做成带货短视频

- 上传商品图、模特图和参考视频，选好投放平台、出片模型和画幅时长。
- AI 先整理商品卖点，拆解参考视频的镜头，再写出跟拍脚本和创意脚本。
- 出片提示词可以手改；一键全部出片，也可以单条重出。

<table>
  <tr>
    <th width="50%">营销工作室首页</th>
    <th width="50%">脚本与成片创作台</th>
  </tr>
  <tr>
    <td><a href="docs/assets/screenshots/营销工作室首页.png"><img src="docs/assets/screenshots/营销工作室首页.png" alt="营销工作室-首页" /></a></td>
    <td><a href="docs/assets/screenshots/营销工作室.png"><img src="docs/assets/screenshots/营销工作室.png" alt="营销工作室-脚本与成片创作台" /></a></td>
  </tr>
</table>

### 无限画布：想怎么连，就怎么连

- 文本、图片、视频、音频节点互相连线，上游的结果直接作为下游生成的参考。
- 在画布里和 Agent 对话，它能帮你创建、编辑和排列节点，联网搜索资料，改动可以撤销。
- 图片扩图和编辑、视频修剪和截取帧；每次生成都保留历史版本，随时切换。

<a href="docs/assets/screenshots/%E7%94%BB%E5%B8%83.png"><img src="docs/assets/screenshots/%E7%94%BB%E5%B8%83.png" alt="无限画布" /></a>

### 还有这些

- **3D 导演台**：用人台、道具和多机位摆出构图，把机位画面导出为视频和首帧图片，再放回画布。
- **首页对话**：选好模型和参数直接生成，结果按对话保存，可以重试、再编辑，或作为下一次生成的参考素材。
- **个人资产库**：上传素材、按文件夹整理；生成结果一键入库，也能从资产库添加到画布。

## 三步开始

已有 HyperStudio 账号时，先用两张图片试剪，全程无需模型密钥。首次安装请看[自己部署](#自己部署)。

1. 从首页进入「AI 剪辑工作室」，新建项目，选择 9:16、16:9 或 1:1。
2. 点「添加素材」，选两张图片，点「按素材顺序粗剪」。每张默认三秒。点第二镜，给它加一句字幕。
3. 点「保存画布并导出 MP4」。在「工程与成片」查看这条六秒短片，打开可编辑画布继续调整。

## 支持的模型

内置 20 多个模型协议插件：

| 类型       | 内置插件                                                                                                                    |
| ---------- | --------------------------------------------------------------------------------------------------------------------------- |
| 文本       | OpenAI、Anthropic                                                                                                           |
| 图片       | OpenAI、OpenAI 兼容（对话生图）、豆包（火山方舟）、阿里云百炼                                                               |
| 视频       | Sora、Google Veo（Gemini API / Vertex AI）、豆包（火山方舟）、即梦、可灵、Vidu、MiniMax 海螺、阿里云百炼、xAI、New API 网关 |
| 音频与音乐 | 豆包（火山语音）、SunoAPI（音乐、歌词）、音潮 Incho                                                                         |

自己部署时，具体能用哪些模型取决于你在后台渠道里配置并启用了什么。没有你要的供应商？按[插件契约](backend/docs/plugin-contract.md)写一个 JS 文件上传即可。

## 自己部署

[下载 HyperStudio Release](https://github.com/Angel-Gril/HyperStudio/releases/latest) · [使用 GHCR 预构建镜像](docs/prebuilt.md) · [发布版 Compose](docker-compose.release.yml)

预构建版只需下载发布附件，无需克隆仓库。以下为源码安装方式。

**[按 HyperStudio 部署指南安装](docs/ai-editing-studio.md#部署-hyperstudio)** · [已有连镜实例](docs/ai-editing-studio.md#已有连镜实例) · [引擎依赖](studio-engine/README.md)

本仓库从 `main` 构建整套应用，配合 [Compose 覆盖文件](docker-compose.studio.yml) 启动剪辑引擎。连镜原版的发布镜像、安装脚本和后台一键升级不包含这里的 AI 剪辑工作室。

- **首次安装**需要 Docker Compose v2、Git 和 OpenSSL。按指南生成独立密钥、设置访问地址并构建镜像。先在受控网络完成注册，首个账号会成为超级管理员。
- **按需开放功能**。普通账号可以保存草稿、粗剪和导出。管理员通过 `STUDIO_USER_IDS` 开放本地拆镜、动效等功能。Astra 和 AI 配音另用服务器配置的模型接口，直接消耗部署者的额度，未接入站内积分。
- **管理模型与素材**。补镜沿用「管理后台 → 渠道」中启用的视频模型。素材默认保存在本地磁盘，也可以配置阿里云 OSS、腾讯云 COS、AWS S3 或 Cloudflare R2。

<a href="docs/assets/screenshots/%E5%90%8E%E5%8F%B0%E7%AE%A1%E7%90%86.png"><img src="docs/assets/screenshots/%E5%90%8E%E5%8F%B0%E7%AE%A1%E7%90%86.png" alt="后台管理" /></a>

<details>
<summary>架构图</summary>

```mermaid
flowchart LR
  Web["Web<br/>React + React Flow"] -->|"HTTP / WebSocket"| API["Backend<br/>Go + Gin"]
  API --> Engine["剪辑引擎<br/>FireRed / Popost / HyperFrames"]
  Engine -.-> Motion["OpenMotion（可选）"]
  API --> Model["分镜与语音接口（可选）"]
  API --> PG[("PostgreSQL")]
  API --> Redis[("Redis")]
  API -->|"校验登录态后反向代理"| Agent["Agent 服务<br/>TypeScript + SQLite"]
  Agent -->|"平台 API：画布 / 模型代理 / 计费"| API
  API --> Runner["plugin-runner<br/>JS 插件沙箱"]
  Runner --> Providers["模型供应商"]
```

</details>

## 文档

| 内容                         | 文档                                                                                                    |
| ---------------------------- | ------------------------------------------------------------------------------------------------------- |
| 开发环境、架构、测试与发布   | [开发指南](docs/development.md) · [贡献指南](CONTRIBUTING.md)                                           |
| AI 剪辑与服务器部署 | [操作与部署指南](docs/ai-editing-studio.md) · [引擎说明](studio-engine/README.md) |
| 后端结构、配置项、完整接口表 | [backend/README.md](backend/README.md)                                                                  |
| AI 管理接口、插件契约        | [admin-ai-api.md](backend/docs/admin-ai-api.md) · [plugin-contract.md](backend/docs/plugin-contract.md) |
| 产品与交互设计               | [docs/design/](docs/design/)                                                                            |
| 版本变更                     | [CHANGELOG.md](CHANGELOG.md)                                                                            |

## 参与贡献

欢迎提交 Issue、功能建议和 Pull Request。如果你正在使用 HyperStudio，也欢迎分享你的作品、工作流和使用体验。

开始贡献前，请先阅读 [贡献指南](CONTRIBUTING.md)（如何提 Issue 和 PR）和 [开发指南](docs/development.md)（环境、规范、提交前检查）。

如果 HyperStudio 对你有帮助，欢迎给项目一个 ⭐ Star，让更多创作者发现它。

感谢每一位参与连镜的贡献者：

<a href="https://github.com/zaylora/video-canvas/graphs/contributors">
  <img src="https://contrib.rocks/image?repo=zaylora/video-canvas" alt="连镜贡献者" />
</a>

## 许可证

[MIT](LICENSE)
