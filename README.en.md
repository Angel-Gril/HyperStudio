<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/brand/logo-dark.svg" />
    <img src="docs/assets/brand/logo-light.svg" alt="连镜 Logo" width="64" />
  </picture>
</p>

<div align="center">

# HyperStudio

**Turn a brief, a reference clip or a story into a video you can keep editing.**

[AI Editing Studio](#ai-editing-studio) · [First cut](#get-started-in-three-steps) · [Setup](#self-hosting) · [简体中文](README.md)

</div>

HyperStudio builds on the full [连镜 application](https://github.com/zaylora/video-canvas). It adds **AI Editing Studio** alongside the infinite canvas, Drama Studio, Marketing Studio and personal asset library. Mix your own footage, motion graphics and generated shots on one timeline using the same account.

## What you can do

### AI Editing Studio

Open **AI 剪辑工作室** in the sidebar or go to `/studio`. Add a brief and media on the left, arrange shots in the center and edit the selected shot on the right. Review the script shot by shot or let the server produce a first cut.

<table>
  <tr><th width="66%">Two shots in the studio</th><th width="34%">Rendered preview</th></tr>
  <tr>
    <td><a href="docs/assets/screenshots/studio-overview.png"><img src="docs/assets/screenshots/studio-overview.png" alt="Light Study project with a vertical brief, two shots and the title controls" /></a></td>
    <td><a href="docs/assets/studio/light-study.mp4"><img src="docs/assets/studio/light-study.gif" alt="A title card cuts to the number 24 in a four-second vertical video" /></a></td>
  </tr>
</table>

**Light Study** pairs a two-second opening title with a two-second statistic. To make the next episode, change the number and caption, render just that shot again and export the edit. Screenshots use demo data. The GIF comes from the rendered MP4.

[Full-size screenshot](docs/assets/screenshots/studio-overview.png) · [Silent MP4](docs/assets/studio/light-study.mp4) (4 s, 1080 × 1920, 30 fps) · [Recreate the example in Chinese](docs/ai-editing-studio.md#做一个四秒片头)

#### Choose a starting point

| Start with | Mode | What you can make |
| --- | --- | --- |
| A topic, voiceover or product brief | 主题文案 | Choose a duration and aspect ratio. Ask Astra for a script, post copy, shot choices, captions and narration. |
| An MP4 you have permission to use | 参考片 | Detect cuts and use the same timing with your footage, or ask the model to plan shots for a new subject. |
| A story, character notes or screenplay | 小说剧本 | Adapt an excerpt into shots. Use Drama Studio for episodes and recurring characters. |

#### Match a reference with your own footage

1. Upload the reference. Use FireRed to detect cuts or Popost to extract a shot structure. The reference stays separate from the media pool.
2. Add your images and clips. Choose **按参考节奏排片** to cut them to the reference timing without a model call. The editor cycles through the media and shortens shots when a clip runs out.
3. For content-based selection, describe your subject and choose **Astra 生成脚本与分镜**. Review the analysis, script and post copy. Save a copy first if you want to keep the previous cut.
4. Adjust trim points, captions, narration and music. Save a template to reuse the aspect ratio, shot types, durations and styles with fresh text and media.

<details>
<summary>View the reference clip, detected shots and editable script</summary>

[![Reference mode showing two shots, analysis, script and post copy](docs/assets/screenshots/studio-reference.png)](docs/assets/screenshots/studio-reference.png)

</details>

#### Mix three kinds of shots

| Shot | Example in a 60-second product video | How it works |
| --- | --- | --- |
| Motion graphics | Opening, specs and closing title | Choose a title, statistic or quote. HyperFrames renders the shot. Download its ZIP or import it into a separately configured OpenMotion workspace. |
| Existing media | Product close-ups | Select an image or trim a clip from the media pool. Replace individual shots as needed. |
| Generated footage | A missing use case | Describe the shot, select a configured video model and confirm the cost. Choose a result to add to the edit. |

#### Export or keep editing

- **Automatic production** uses Astra and HyperFrames to make up to 180 seconds of video from your media and motion graphics, with optional synthetic speech. It never orders paid video shots automatically. Once the task ID is saved, you can close the tab and return to the draft for the MP4 and canvas.
- **Multitrack editing** creates an independent canvas version. Open its editor to adjust the picture, overlays, captions, narration and music without changing the source draft.

[![A Day in the Mountains, with a five-image sequence, captions, overlay, voiceover and music](docs/assets/screenshots/studio-timeline.png)](docs/assets/screenshots/studio-timeline.png)

**A Day in the Mountains** is a separate 15-second demo. Five illustrations cover dawn to night. Extend the sunrise, realign the captions and lower the music under the narration.

> Reference clips must be MP4 files up to 100 MiB. Use the three workspaces below for collection, remakes and scheduled production. [Review data sharing, costs and limits](docs/ai-editing-studio.md#关掉网页后自动制作).

### From inspiration to scheduled production

- **Inspirations** (`/inspirations`) saves public links, text, tags and media. Optional integrations include a share-link resolver, Pexels search and Astra analysis.
- **Remix** (`/remix`) fills reference shots with your media using Popost, or renders editable layouts of up to nine pages. Download a silent MP4 or PNG pages, a comparison report and the project ZIP.
- **Production** (`/production`) queues batches now, once at a future time or daily for a limited number of runs. Set a model-call budget and optionally send summaries to Feishu.

[![Personal library and editable carousel](docs/assets/screenshots/workshops.png)](docs/assets/screenshots/workshops.png)

Public media availability varies by source. [Setup and limits in Chinese](docs/workshops.md).

### Drama Studio: turn a novel into a short drama

- Import a long script or novel, and AI reads it to produce a story outline and episode scripts.
- Characters, scenes and props are broken out and managed as shared assets.
- Shots are turned into video; a character's main image and voice are carried automatically into every shot that uses that character.

<table>
  <tr>
    <th width="50%">Overview</th>
    <th width="50%">Script and outline</th>
  </tr>
  <tr>
    <td><a href="docs/assets/screenshots/短剧工作室-总览.png"><img src="docs/assets/screenshots/短剧工作室-总览.png" alt="Drama Studio - Overview" /></a></td>
    <td><a href="docs/assets/screenshots/短剧工作室-剧本.png"><img src="docs/assets/screenshots/短剧工作室-剧本.png" alt="Drama Studio - Script and outline" /></a></td>
  </tr>
  <tr>
    <th>Characters and scenes</th>
    <th>Storyboard and prompt rewrite</th>
  </tr>
  <tr>
    <td><a href="docs/assets/screenshots/短剧工作室资产管理.png"><img src="docs/assets/screenshots/短剧工作室资产管理.png" alt="Drama Studio - Asset management" /></a></td>
    <td><a href="docs/assets/screenshots/短剧工作室-故事板.png"><img src="docs/assets/screenshots/短剧工作室-故事板.png" alt="Drama Studio - Storyboard and prompt rewrite" /></a></td>
  </tr>
  <tr>
    <th>Storyboard and video</th>
    <th>Voice library</th>
  </tr>
  <tr>
    <td><a href="docs/assets/screenshots/短剧工作室分镜.png"><img src="docs/assets/screenshots/短剧工作室分镜.png" alt="Drama Studio - Storyboard" /></a></td>
    <td><a href="docs/assets/screenshots/音色库.png"><img src="docs/assets/screenshots/音色库.png" alt="Assets - Voice library" /></a></td>
  </tr>
</table>

### Marketing Studio: turn product images into promo videos

- Upload a product image, a model image and a reference video, then pick the platform, video model, aspect ratio and duration.
- AI first sorts out the product's selling points, breaks the reference video into shots, then writes a follow-the-reference script and original creative scripts.
- The generation prompt can be edited by hand. Generate everything at once, or regenerate a single video.

<table>
  <tr>
    <th width="50%">Marketing Studio home</th>
    <th width="50%">Script and video workspace</th>
  </tr>
  <tr>
    <td><a href="docs/assets/screenshots/营销工作室首页.png"><img src="docs/assets/screenshots/营销工作室首页.png" alt="Marketing Studio - Home" /></a></td>
    <td><a href="docs/assets/screenshots/营销工作室.png"><img src="docs/assets/screenshots/营销工作室.png" alt="Marketing Studio - Script and video workspace" /></a></td>
  </tr>
</table>

### Infinite canvas: connect things any way you like

- Connect text, image, video and audio nodes. The output of an upstream node is used directly as a reference for downstream generation.
- Chat with the Agent inside the canvas. It can create, edit and arrange nodes and search the web, and its changes can be undone.
- Outpaint and edit images; trim videos and capture frames. Every generation keeps its version history, and you can switch between versions at any time.

<a href="docs/assets/screenshots/%E7%94%BB%E5%B8%83.png"><img src="docs/assets/screenshots/%E7%94%BB%E5%B8%83.png" alt="Infinite canvas" /></a>

### And more

- **3D director's desk**: Compose shots with mannequins, props and multiple cameras, then export camera views as videos and first-frame images back to the canvas.
- **Home conversations**: Pick a model and parameters on the home page and generate right away. Results are kept as a conversation and can be retried, edited, or used as references for the next generation.
- **Personal asset library**: Upload media and organize it in folders. Generated results can be added in one click and placed back onto any canvas.

## Get started in three steps

On an existing HyperStudio instance, try two images without a model key. For installation, see [Self-hosting](#self-hosting).

1. Open **AI 剪辑工作室** and choose 9:16, 16:9 or 1:1.
2. Add two images and choose **按素材顺序粗剪**. Each image gets three seconds by default. Add a caption to the second shot.
3. Choose **保存画布并导出 MP4**. Under **工程与成片**, review the six-second video and open the editable canvas.

## Supported models

More than 20 built-in model protocol plugins:

| Type | Built-in plugins |
| ---- | ---------------- |
| Text | OpenAI, Anthropic |
| Image | OpenAI, OpenAI-compatible (chat-based image generation), Doubao (Volcengine Ark), Alibaba Bailian |
| Video | Sora, Google Veo (Gemini API / Vertex AI), Doubao (Volcengine Ark), Jimeng, Kling, Vidu, MiniMax Hailuo, Alibaba Bailian, xAI, New API gateway |
| Audio and music | Doubao (Volcengine speech), SunoAPI (music, lyrics), Incho |

When you self-host, which models you can actually use depends on what you configure and enable in the admin console channels. Missing a provider? Write a JS file following the [plugin contract](backend/docs/plugin-contract.md) and upload it.

## Self-hosting

[GitHub Releases](https://github.com/Angel-Gril/HyperStudio/releases/latest) · [Prebuilt GHCR images](docs/prebuilt.md) · [Release Compose](docker-compose.release.yml)

Download the release assets for a prebuilt installation. The instructions below cover source builds.

[Installation instructions in Chinese](docs/ai-editing-studio.md#部署-hyperstudio) · [Existing installations](docs/ai-editing-studio.md#已有连镜实例) · [Engine dependencies](studio-engine/README.md)

Build the full application from `main` using the [Compose override](docker-compose.studio.yml). The upstream release images, installer and admin updater do not include AI Editing Studio.

1. Install Docker with Compose v2 or later, Git and OpenSSL. Clone this repository and follow the [environment setup](docs/ai-editing-studio.md#新装一套独立服务) to generate unique secrets and configure your public origin. Use a separate Compose project name and port when running alongside an existing instance.
2. [Build and start](docs/ai-editing-studio.md#构建并启动) with both Compose files. Restrict access until you register the first account, which becomes the super admin.
3. Set `STUDIO_USER_IDS` to allow selected accounts to use the local engine. Astra and speech use separate server credentials and bill the operator directly, outside the site credit system. Basic editing and export work without a model key.
4. Configure models for generated shots in **Admin → Channels**. Media defaults to local disk, with options for Alibaba Cloud OSS, Tencent Cloud COS, AWS S3 or Cloudflare R2.

<a href="docs/assets/screenshots/%E5%90%8E%E5%8F%B0%E7%AE%A1%E7%90%86.png"><img src="docs/assets/screenshots/%E5%90%8E%E5%8F%B0%E7%AE%A1%E7%90%86.png" alt="Admin console" /></a>

<details>
<summary>Architecture</summary>

```mermaid
flowchart LR
  Web["Web<br/>React + React Flow"] -->|"HTTP / WebSocket"| API["Backend<br/>Go + Gin"]
  API --> Engine["Studio engine<br/>FireRed / Popost / HyperFrames"]
  Engine -.-> Motion["OpenMotion (optional)"]
  API --> Model["Planning and speech APIs (optional)"]
  API --> PG[("PostgreSQL")]
  API --> Redis[("Redis")]
  API -->|"reverse proxy after login check"| Agent["Agent service<br/>TypeScript + SQLite"]
  Agent -->|"Platform API: canvas / model proxy / billing"| API
  API --> Runner["plugin-runner<br/>JS plugin sandbox"]
  Runner --> Providers["Model providers"]
```

</details>

## Documentation

Most documents are currently in Chinese.

| Topic                                     | Document                                                                                                |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| Development setup, architecture, releases | [Development guide](docs/development.en.md) · [Contributing](CONTRIBUTING.en.md)                         |
| AI editing and deployment | [Studio guide](docs/ai-editing-studio.md) · [Engine](studio-engine/README.md) |
| Backend structure, configuration, API     | [backend/README.md](backend/README.md)                                                                  |
| AI admin API, plugin contract             | [admin-ai-api.md](backend/docs/admin-ai-api.md) · [plugin-contract.md](backend/docs/plugin-contract.md) |
| Product and interaction design            | [docs/design/](docs/design/)                                                                            |
| Changelog                                 | [CHANGELOG.md](CHANGELOG.md)                                                                            |

## Contributing

Issues, feature requests and pull requests are welcome. If you use HyperStudio, we would also love to hear about your creations, your workflow and any problems you run into.

Before contributing, read the [contributing guide](CONTRIBUTING.en.md) (how to file issues and open pull requests) and the [development guide](docs/development.en.md) (environment setup, coding standards, pre-submit checks).

If HyperStudio is useful to you, a ⭐ Star helps more creators find it.

Thanks to everyone who has contributed to 连镜:

<a href="https://github.com/zaylora/video-canvas/graphs/contributors">
  <img src="https://contrib.rocks/image?repo=zaylora/video-canvas" alt="连镜 contributors" />
</a>

## License

[MIT](LICENSE)
