<p align="center">
  <img src="https://raw.githubusercontent.com/zenstory-ai/zenstory/main/apps/web/public/brand/zenstory-ai-mark.svg" alt="ZenStory AI" width="76" height="76">
</p>

# dsh-miaowu

<p align="center">
  <b>为 DeepSeek Harness 打造的小说、短剧、互动游戏与视频解说创作工作台</b>
</p>

<p align="center">
  <a href="https://zenstory.ai/zh/dsh"><b>上游主页</b></a>
  &nbsp;·&nbsp;
  <a href="#安装"><b>快速安装</b></a>
  &nbsp;·&nbsp;
  <a href="#四个工作台"><b>四个工作台</b></a>
  &nbsp;·&nbsp;
  <a href="#看看它的输出"><b>看看它的输出</b></a>
  &nbsp;·&nbsp;
  <a href="README_EN.md"><b>English</b></a>
</p>

<p align="center">
  <a href="https://github.com/zuiyi233/dsh-miaowu/stargazers"><img alt="Stars" src="https://img.shields.io/github/stars/zuiyi233/dsh-miaowu?style=flat-square&color=22D3EE&logo=github&logoColor=white&label=Stars"></a>
  <a href="https://github.com/zuiyi233/dsh-miaowu/releases/latest"><img alt="Release" src="https://img.shields.io/github/v/release/zuiyi233/dsh-miaowu?style=flat-square&color=081431&label=Release"></a>
  <img alt="Workbenches 4" src="https://img.shields.io/badge/Workbenches-4-081431?style=flat-square">
  <a href="./LICENSE"><img alt="License MIT" src="https://img.shields.io/badge/License-MIT-1F6FEB?style=flat-square"></a>
</p>

## 这是什么

`dsh-miaowu` 是 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（DSH）的开源社区插件，为 DSH Web 加上**小说、短剧、互动游戏、视频解说**四个创作工作台。Agent、会话、模型配置与权限审批继续走原生 DSH，作品直接以普通文件保存在本地工作区里。

`dsh-miaowu` 是 [`oh-story-dsh`](https://github.com/zenstory-ai/oh-story-dsh) 的授权 fork，不是上游项目本身。上游由 [ZenStory AI](https://zenstory.ai/zh) 维护；本仓库保留上游的 Skills、Roles 与四个创作工作台，并在此基础上增加 fork 专有能力（见下文「Fork 专有能力」）。包名、仓库地址与发布资产都属于 fork：`@dsh-miaowu/dsh`、`zuiyi233/dsh-miaowu`。

| 工作台 | 内置技能包（随插件固定版本打包） | 常用入口 |
| --- | --- | --- |
| **小说** | [Oh Story 0.13.1](https://github.com/zenstory-ai/oh-story-claudecode/releases/tag/v0.13.1) · 14 Skills · 7 Roles | `/story`、`/story-long-write`、`/story-review`、`/story-publish` |
| **短剧** | [Drama Skills 0.14.0](https://github.com/zenstory-ai/drama-skills/releases/tag/v0.14.0) · 12 Skills | `/short-drama`、`/short-drama-write`、`/short-drama-storyboard`、`/short-drama-edit` |
| **互动游戏** | [NovelToGame 0.9.0](https://github.com/zenstory-ai/novel-to-game/releases/tag/v0.9.0) · 5 Skills | `/novel-to-game quick`、`/game-build`、`/game-qa` |
| **视频解说** | [video-recap-skills 0.9.0](https://github.com/zenstory-ai/video-recap-skills/releases/tag/v0.9.0) · 2 Skills | `/video-recap`、`/video-reference` |

> 当前源码版本 **0.1.25**，内置 Oh Story 0.13.1、Drama Skills 0.14.0、NovelToGame 0.9.0 与 video-recap-skills 0.9.0；默认配套 DeepSeek Harness `0.2.2-rc.5`（需 Node.js 24.9+），并已适配 `0.2.3-alpha.3`。fork 的预构建包与 npm 包尚未发布：本仓库 GitHub Release 目前只有 `v0.1.16`，`@dsh-miaowu/dsh` 在 npm registry 返回 404（2026-12-04 核对）。版本记录与迁移说明见 [CHANGELOG.md](CHANGELOG.md)、[Releases](https://github.com/zuiyi233/dsh-miaowu/releases) 与[升级问答](#升级到新版本后要做什么)；两条可用安装路径见[安装](#安装)。

## 安装

需要 Node.js 24.9+（DSH `0.2.2-rc.5` 的要求）。**源码版本是 0.1.25，但 0.1.25 的预构建包与 npm 包都还没发布**：本仓库 GitHub Release 目前只有 `v0.1.16`，npm registry 上 `@dsh-miaowu/dsh` 返回 404（2026-12-04 核对）。现在有两条可用路径。

**推荐：从源码构建当前 0.1.25**（需要本机 pnpm，没有就先 `npm i -g pnpm`）

```bash
git clone https://github.com/zuiyi233/dsh-miaowu.git
cd dsh-miaowu
pnpm install --frozen-lockfile
pnpm --filter @dsh-miaowu/dsh build
pnpm --filter @dsh-miaowu/dsh pack --pack-destination release
npx -y --package @deepseek-ai/dsh@0.2.2-rc.5 dsh plugin --profile web add ./release/dsh-miaowu-dsh-0.1.25.tgz
npx -y @deepseek-ai/dsh@0.2.2-rc.5 web
```

`pack` 在 `release/` 下产出 `dsh-miaowu-dsh-0.1.25.tgz`（`prepack` 会自动再构建一次）。已经在源码 checkout 里时跳过前两行；`dsh plugin add` 若不接受相对路径，换成该文件的绝对路径。

**快速试用：最近发布的预构建包 v0.1.16**（较旧，不含 0.1.17–0.1.25 的更新；它的宿主范围是 `>=0.2.1-alpha.1 <0.2.2-0`，所以下面固定用 `0.2.1-rc.5`，不要和 0.2.2 线混用。这条命令会临时提供 pnpm，只装了 Node.js 的机器也能执行）

```bash
npx -y --package pnpm@11.7.0 --package @deepseek-ai/dsh@0.2.1-rc.5 dsh plugin --profile web add https://github.com/zuiyi233/dsh-miaowu/releases/download/v0.1.16/dsh-miaowu-dsh-0.1.16.tgz &&
npx -y @deepseek-ai/dsh@0.2.1-rc.5 web
```

预构建包与校验和以 [Releases](https://github.com/zuiyi233/dsh-miaowu/releases) 页为准，该页当前的资产就是 v0.1.16。

保持终端运行；浏览器若未自动弹出，复制终端打印的完整 `http://127.0.0.1:3080/?token=...` 链接打开（首次登录靠链接里的 `token` 认证）。进入后在「设置 → 模型」填入 Provider 与 API Key，或在启动前设置环境变量 `DEEPSEEK_API_KEY`；只看本地已有工程可在首次引导点「稍后配置 / Configure later」。

安装和启动请保持同一个 DSH 版本（支持 `>=0.2.2-rc.5 <0.2.3-0` 与 `>=0.2.3-alpha.3 <0.2.4-0`；试用 `0.2.3-alpha.3` 时把两条命令里的版本号一起替换）。版本不匹配时 DSH 会在安装与加载时给出明确提示，`dsh plugin allow-version` 可自担风险放行；仍在用更早的 DSH 时需改用与该宿主线匹配的旧插件版本。

<details>
<summary>发布后可用：GitHub Release 预构建包与 npm 安装</summary>

**现在没有 0.1.25 的预构建包，也没有 npm 包**（2026-12-04 检查：Release 资产 404，registry 404），不要把版本号套进旧链接，不存在的资产会 404。发布后到 [Releases](https://github.com/zuiyi233/dsh-miaowu/releases) 页复制 tarball 的完整下载地址；下一次发布的标签以 `miaowu-v` 开头，资产路径形如 `.../download/miaowu-v<version>/<asset>.tgz`，`<version>` 与 `<asset>` 都以页面显示为准。安装时把上面源码构建命令里的 `./release/dsh-miaowu-dsh-0.1.25.tgz` 换成该地址即可；npm 同理，确认 `@dsh-miaowu/dsh@<version>` 已发布后再替换包名。发布前请使用源码构建路径或 v0.1.16 预构建包。

</details>

<details>
<summary>配置短剧媒体生成 API（生图 / 生视频 / 配音 / 配乐）</summary>

DeepSeek 负责写剧本、分镜和提示词；生成图片、视频、配音与配乐时，`short-drama-produce` 调用对应供应商接口（本机需安装 Python 3.9+，合成成片另需 `ffmpeg`/`ffprobe`）。启动 DSH 前按需导出用到的环境变量即可，不配视频 Key 也能写完五份文档并出关键帧图片：

| 能力 | 供应商 | 必需环境变量 | 可选配置 |
| --- | --- | --- | --- |
| 图片 | OpenAI Image（`openai-image`） | `OPENAI_API_KEY` | `OPENAI_IMAGE_MODEL`（或任务 `parameters.model`）、`OPENAI_BASE_URL` |
| 视频 | Seedance（火山方舟） | `ARK_API_KEY`、`SEEDANCE_MODEL` | `SEEDANCE_BASE_URL`、`SEEDANCE_POLL_INTERVAL`、`SEEDANCE_TIMEOUT_SECONDS`、`SEEDANCE_ALLOWED_RATIOS`、`SEEDANCE_MIN_DURATION` / `SEEDANCE_MAX_DURATION` |
| 视频 | MiniMax H3 | `MINIMAX_API_KEY`、`MINIMAX_VIDEO_MODEL` | `MINIMAX_VIDEO_BASE_URL`、`MINIMAX_VIDEO_POLL_INTERVAL`、`MINIMAX_VIDEO_TIMEOUT_SECONDS`、`MINIMAX_VIDEO_ALLOWED_RESOLUTIONS`、`MINIMAX_VIDEO_ALLOWED_RATIOS`、`MINIMAX_VIDEO_MIN_DURATION` / `MINIMAX_VIDEO_MAX_DURATION` |
| 语音 | MiniMax Speech | `MINIMAX_API_KEY` | `MINIMAX_BASE_URL` |
| 音乐 | MiniMax Music | `MINIMAX_API_KEY` | `MINIMAX_MUSIC_MODEL`（或任务 `parameters.model`）、`MINIMAX_BASE_URL` |

```bash
export OPENAI_API_KEY=...
export ARK_API_KEY=... SEEDANCE_MODEL=...
npx -y @deepseek-ai/dsh@0.2.2-rc.5 web
```

短剧「制作详情」会列出各供应商是否就绪、缺哪个环境变量（只检查变量是否存在，不读取或回传密钥值）。内置 `seedance` 与 `minimax-h3` 默认支持角色参考音频 `reference_audio`（仍请确认所选模型本身支持音频输入）；要自定义适配器、超时或外部 `reference_roles`，把 `OH_STORY_DRAMA_ADAPTER_CONFIG` 指向自定义配置文件即可。参数范围见内置的 `short-drama-produce/references/builtin-providers.md`。

</details>

<details>
<summary>配置视频解说本地依赖（Python / ffmpeg）</summary>

视频解说 0.9.0 默认本地优先运行，只需本机安装 **Python 3.10+** 与可在 `PATH` 中调用的 **ffmpeg / ffprobe**（Ubuntu 可执行 `sudo apt install ffmpeg`）。如需云端转写或配音，再按需设置 `ASR_API_URL` / `ASR_API_KEY`、`FISH_API_KEY`（或 `FISH_AUDIO_API_KEY`）、`OPENAI_API_KEY` 或自托管 `INDEX_TTS_ENDPOINT`。`ffmpeg` 带 `libass` 滤镜时默认烧录硬字幕。

</details>

<details>
<summary>有声剧导出的宿主机依赖</summary>

有声剧的导出链路——章节 MP3、两遍 loudnorm 混音母带（−16 LUFS）、SRT/LRC 字幕、M4B 章节与封面、发布包——需要本机安装 `ffmpeg` 与 `ffprobe`（Debian/Ubuntu `sudo apt install ffmpeg`）；缺失时预检列出未就绪项，导出返回 503 且不写半成品。TTS 的端点与模型在创建项目时填写，密钥只从启动 DSH 的终端环境读取（必需 `OH_STORY_TTS_API_KEY`，可选缺省 `OH_STORY_TTS_BASE_URL` / `OH_STORY_TTS_MODEL`）。外部 BGM/音效生成复用短剧侧的本机或局域网 ComfyUI 配置，未配置工作流时返回 503；自备的素材文件放进 `素材/音乐` 或 `素材/音效` 并在面板登记 `素材/授权.json` 即可参与混音。

</details>

<details>
<summary>装进独立 profile，与日常编程环境分开</summary>

在装有本插件的 profile 下，只要会话模式启用了技能工具（如 `Standard`、`PTC`；`Minimal` 不加载技能），就能调用内置创作技能。想让默认 `web` 环境保持原样，可装进独立的 `story` profile：

```bash
# 在源码根目录，用上一节构建出的 0.1.25 tarball
npx -y --package pnpm@11.7.0 --package @deepseek-ai/dsh@0.2.2-rc.5 dsh plugin --profile story add ./release/dsh-miaowu-dsh-0.1.25.tgz
```

再编辑 `~/.dsh/profiles/story/package.json`，把 Web 界面包排在插件前面：

```json
"bundles": [
  "@deepseek-ai/dsh-base",
  "@deepseek-ai/dsh-web-app",
  "@dsh-miaowu/dsh"
]
```

之后两个环境可用不同端口同时运行，模型配置、工作区与会话记录由 DSH 共享：

```bash
npx -y @deepseek-ai/dsh@0.2.2-rc.5 web                          # 原版 DSH
npx -y @deepseek-ai/dsh@0.2.2-rc.5 --profile story --port 3081  # 创作工作台
```

</details>

## 四个工作台

四个工作台都跑在官方 DSH Web 会话里，右侧对话、模型切换、Token 统计与权限审批均为原生 DSH 界面。只用其中一部分时，可在页卡旁的「工作台设置」隐藏其余页卡，随时点「显示全部」恢复；设置按当前工作区保存，隐藏页卡不会删文件或停用技能。

### 小说工作台

![小说工作台](docs/images/story-workbench-demo.gif)

文件树、Markdown 编辑器与右侧对话同屏联动：Agent 写设定、大纲或正文时编辑器实时跟进，点对话里的文件路径就能打开对应文稿，你正在手动改写的未保存草稿也不会被 Agent 覆盖。覆盖选题、扫榜、拆文、长短篇连载、审稿、去 AI 味、番茄建书资料与封面提示词。

### 短剧工作台

![短剧无限画布工作台](docs/images/drama-canvas-workbench.png)

每集按需维护最多五份文档：`剧本.md`、`视觉设定.md`、`分镜.md`、`图片提示词.md`、`视频提示词.md`。无限画布把剧本场次、角色与场景参考板、分镜关键帧和视频片段串在同一视图里，可自由缩放、切换采用版本，或点选镜头送进右侧对话接着改。「制作详情」会标出重复 ID 与跨文件断链的具体行号；生图、生视频、配音与配乐一律先在对话里预览参数并经你确认才调付费接口，成片由 `/short-drama-edit` 按 `剪辑单.md` 渲染到 `剧集/<EP>/制作成果/成片/`。

### 互动游戏工作台

![游戏创作工作台](docs/images/game-creative-workbench.png)

![游戏创作画布](docs/images/game-creative-canvas.png)

围绕 `game-adaptations/<project>/` 提供「试玩 / 创作画布 / 文稿」三种视图。左侧独立沙箱直接运行 `build/app/index.html` 可玩版本，画布对照展示原著依据、核心玩法、人物世界与当前构建；切视图或收起对话不会打断试玩进度，新构建生成后也由你决定何时载入。

### 视频解说工作台

![视频工作台](docs/images/video-narrative-workbench.png)

![视频创作画布](docs/images/video-narrative-canvas.png)

围绕 `video-recaps/<project>/` 提供「预览 / 创作画布 / 文稿」三种视图。边看成片边核对分段旁白与原声留白，有剪辑映射时可一键跳回原片对应区间；解说词可逐段改写保存，保留原有时间轴且不会擅自重做已有配音。原片放在 `sources/`，中间文件在 `work/`，成片输出到 `outputs/`。

### 共同原则

- **作品全在本地文件里**：界面内容直接读取工作区里的 Markdown、JSON 与媒体文件，不另建封闭数据库，改文件就是改作品。
- **付费生成先确认**：短剧媒体任务先在对话里列出预检结果与参数，你点确认后才调用外部付费接口。
- **代码仓库零打扰**：只有目录里存在创作文件时才展开工作台，随时可一键收起回原版 DSH；职责边界见 [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md)。

## Fork 专有能力

以下能力由本仓库（`dsh-miaowu`）在保留上游四个工作台的基础上提供，上游 `oh-story-dsh` 没有。检索、历史、任务、备份、伏笔、书架与保险库的状态默认落在工作区 `.oh-story/` 下的 JSON/JSONL 文件，不引入第二套数据库、Agent 运行时或会话存储；DSH 仍然拥有会话、模型、Provider、权限与运行记录。

- **全文检索**：中文正文与拼音双通道，行级结果带文件、行号与偏移；索引落 `.oh-story/index/`，查询时按文件版本懒刷新，也可全量重建。
- **自诊断**：小说 / 短剧工作台的「自诊断」面板按宿主、运行时、工作区、数据、凭据、集成六组给出 P0/P1/P2；报告只读，支持包需显式确认且默认脱敏；可显式重建索引、重跑备份、检查过期锁，状态格式迁移先备份、可回滚。
- **连续性驾驶舱**：小说 / 短剧工作台把书架、伏笔、run / 候选、审计保存、备份、历史、状态异常与章节追踪聚合成「今天」视图和确定性 P0/P1/P2 风险；只读、不调模型，快照必须显式确认且只写 `.oh-story/backup/`，可复制带 SHA-256 校验和的项目交接清单。
- **书库总览**：小说 / 短剧工作台的「书库总览」面板跨 DSH 工作区汇总书架、章节、备份新鲜度、run、候选、检索索引与追踪状态，并给出 P1/P2 风险；只读、不落盘，最多 100 个工作区，单工作区 2 秒 / 总计 20 秒超时，进程内缓存 10 分钟、刷新最多每 30 秒一次。章节统计覆盖 `正文/<书名>/` 与 `<书名>/正文/`，空目录不算书；追踪只在排序前 20 本书内探测，未探测会明确标记而不是报“缺失”。工作区来自宿主 `workspaceRegistry`（经 `Context.get` 读取）；宿主不提供时可用 `OH_STORY_FLEET_ROOTS`。响应只含标题或 basename，不含绝对路径。
- **章节一致性检查**：小说工作台「一致性」面板按当前书自己的 `设定/` 与 `追踪/_tracking-state.json` 检查别名歧义、角色位置冲突与回看旧章节时的提前揭示（P1），证据带相对路径和行号、可跳转原文；提前揭示要求事实片段覆盖足够比例，避免共享场景前缀误报；`书名/正文/` 布局不会误读工作区根另一本书的追踪。关系冲突因反向关系判定不可靠而有意不做。`GET` 零写入，忽略项需显式确认、用版本 CAS 只写 `.oh-story/consistency-snooze.json`；拆书 sidecar 不会被误当作当前书世界观。
- **有声剧（N4-D，整书批量与运维）**：小说工作台「有声剧」面板把章节确定性切成旁白/对白，支持旁白 + 多个角色、逐段指派说话人与音色映射保存/恢复；生成按每段角色音色走内容寻址缓存，改一段指派或改单个角色音色只重生成受影响段；未指派（或角色已删除）的对白会显示并阻止整章生成/导出。启动或恢复任务可能调用 TTS 产生费用（命中内容寻址缓存的重放不发请求），启动、恢复、批量创建、素材生成与导出都必须先确认；密钥只从宿主环境读取（生成音频必需 `OH_STORY_TTS_API_KEY`），端点与模型在创建项目时写入，可用可选的 `OH_STORY_TTS_BASE_URL`、`OH_STORY_TTS_MODEL` 作为缺省值，密钥不写入项目、缓存或响应。N4-C 交付完整成品：`素材/音乐`、`素材/音效` 与 `素材/授权.json` 的素材授权（未授权素材不能挂 cue，导出前再校验一次）、段间固定 120 ms 静音的可编辑 cue 时间轴、两遍 loudnorm 归一到 −16 LUFS 的混音母带、SRT/LRC 字幕、带章节表与 `attached_pic` 封面的 M4B，以及发布包——`有声剧/<书>/发布/` 目录加 `发布/发布清单.json`（逐文件路径、字节数、sha256 与实测时长，末尾校验和可由 `path` + `sha256` 复算）。真导出前先跑零写入预检；完整导出与波形预览需要本机 `ffmpeg`/`ffprobe`。N4-D 补上整书批量（`chapters` / `all`，单次上限 200 章，`dryRun` 逐章预估与稳定原因跳过，含 `script-invalid`）、重启后续跑（`/recover` 把残留且超过 30 秒宽限的 `running` 改判 `paused`，只对创建时勾选 `autoResume` 的暂停任务自动续跑，作用域限当前项目；排队/暂停/失败任务都可手动恢复，续跑前重查正文新鲜度、指派与单章上限）、请求审计（`.oh-story/audiobook/audit.jsonl` 只记计数/模型/音色/预估成本，真实 HTTP 尝试数与按任务去重的汇总；不记正文与密钥）、孤儿文件治理（默认预览，确认时必须回传预览时的 `paths`，只删已展示且条件未变的候选；缺 meta 的缓存需超过 10 分钟，拒绝符号链接，不碰用户音频与授权文档）、TTS 时长 0.5–1.8 质检告警（章节摘要可见），以及按缓存键复用的片段波形预览（生成走 POST，GET 只读缓存）。数据只写 `有声剧/<书>/` 与 `.oh-story/audiobook/`，不碰 DSH 会话与宿主状态。
- **质量与性能骨架**：`pnpm eval:quality` 用固定语料与确定性 rubric 对比两版结构产物（不调用模型、不是质量结论）；可选 `pnpm eval:model` 用真实 provider 做结构约束评测，默认 dry-run，必须显式确认才联网付费，带请求/Token/费用预算（每个响应后立即检查）、实际 usage、拒绝跟随重定向、密钥脱敏与独立报告（默认原子写 `.tmp/model-report.json`），不是发布门禁；`pnpm perf:scale` 合成 1M 字 / 10k 文件工作区测量原始文件与 JSON 原语（不是插件级 UI SLO）。详见 [EVALUATION.md](docs/EVALUATION.md) 与 [PERFORMANCE.md](docs/PERFORMANCE.md)。
- **版本历史 / 回滚 / 审计 / 行级批注**：每个文件保留最近 50 个快照，回滚用版本校验拒绝覆盖并发修改；`audit.jsonl` 留痕，批注按原文引用重锚，行号移动记 `moved`、找不到记 `stale` 而不丢批注。
- **候选暂存**：Agent 用 `oh_story_task stage_candidate` 登记建议但不写文件，由你在「任务与候选」面板确认、修订或应用。
- **run / checkpoint / resume**：长任务按 step 记录进度与检查点，中断后从最近暂停或失败的 run 恢复（内置 novel-chapter、drama-batch、game-content 三个 recipe）。
- **备份三件套**：作品包、快照、整体备份；恢复一律写入新目录、不覆盖原项目，离线 JSON 导入走同一套校验。媒体文件只跳过字节，整体备份不含 DSH 会话与 Provider 凭据；启用保险库时 full 备份只收 `vault/secrets.json` 这类文本/JSON 条目，**不含 `vault/master.key`**，没有单独备份的密钥就无法解密，请把主密钥按敏感文件另行保管。
- **伏笔闭环**：埋设、按章提醒、回收状态机与 snooze；可从拆书 sidecar 只读导入。
- **书架**：发现并管理多作品；归档只隐藏记录，30 天回收站与永久移除都不删除工作区文件。
- **可选凭据保险库**：AES-256-GCM，默认关闭；只有设置 `DSH_MIAOWU_VAULT_ENABLED=1` 才启用，不接管 DSH 环境凭据。小说/短剧工作台提供「保险库」面板：默认只列名称，明文仅在显式读取后显示。
- **三个自有 Skills**：`worldbuilding`（先建世界观）、`publishing`（投稿包与发行跟踪）、`finalize`（完结结算与伏笔回收门禁）。
- **ComfyUI 本地接入**：短剧生产适配器与 `oh_story_comfyui` 工具，按 API-format 工作流的占位符调用本机 ComfyUI；未配置工作流时显式报错，不静默切换生图通道。
- **喵呜小说工坊预设**：标准模式全能力加中文小说创作 persona，从源码 checkout 安装到 DSH 的 Agent 预设目录。
- **文件树运行中自动刷新**：角色子代理、后台任务与脚本写入的新文件，在会话运行期间约每 4 秒安静重列；页面隐藏或请求进行中不刷新。
- **按会话 / 工作区布局持久化**：三栏与浮动布局按会话保存，工作台开合按工作区记住；重置布局在布局设置里。
- **上游同步骨架**：`pnpm sync:upstream` 默认 dry-run，对比四套知识资产的 pin 与 DSH 声明范围；`--apply` 要求干净工作树并调用既有资产脚本，不提交、不推送、不打 tag，报告带回滚命令。

各能力的启用方式、可选状态与 UI/工具边界见 [docs/FORK-FEATURES.md](docs/FORK-FEATURES.md)。

## 开始创作

点击左侧 **Workspaces** 旁的 **添加工作区 / Add workspace**，选定作品目录并新建会话：

- **已有工程目录**：自动识别并展示「小说 / 短剧 / 游戏 / 视频」页卡，不挑会话模式。
- **全新空目录**：选用支持技能的会话模式（默认的 `Standard` 或 `PTC`），在对话里发 `/story`、`/short-drama`、`/novel-to-game quick` 或 `/video-recap`，写出第一份项目文件后工作台自动展开。空白会话的入门引导可当场关闭，也可在「插件 → `@dsh-miaowu/dsh`」随时开关（或通过 `cordis.patch.yml` 的 `welcomeGuide: false` 控制）。

可直接复制下面的开局提示词（替换方括号内容）：

**开一本新书**

> 我想写一部 [都市脑洞 / 历史古代] 长篇，主角开局处境是 [一句话核心设定]。先帮我梳理核心冲突、叙事视角限制和前三章的局面变化，列出还需要我拍板的问题；这一轮先定方向，暂不写正文。

**已有稿件讨论续写**

> 先读《追踪/上下文.md》、[正文/第020章.md] 和相关角色设定，帮我规划下一章的剧情推进。给两个不同的冲突切入方案，分别说明人物动机、阻力以及这场戏打完后的局面变化；先在对话里敲定细纲方向，暂不改文件。

**短剧、游戏改编与视频解说**

```text
用 /short-drama 初始化一部复仇打脸题材短剧，竖屏 9:16，先写第 1 集剧本和视觉设定，暂不生成媒体。
用 /novel-to-game quick 把当前工作区的小说改编成可玩的互动试玩版，首个版本控制在 15 分钟流程内。
用 /video-recap 给 /path/to/video.mp4 制作一条 3 分钟中文解说成片，关键台词保留原声，烧录硬字幕。
```

## 看看它的输出

以下片段节选自仓库内置的演示工程（同步自 [oh-story-claudecode 示例](https://github.com/zenstory-ai/oh-story-claudecode/tree/abe96630d115afbd528f2329e2d8d604d5d5673c/demo/%E9%95%BF%E7%AF%87) 与 [drama-skills 样例](https://github.com/zenstory-ai/drama-skills/tree/028d8698c5ce18d66dba4d6e975fa82fb294869e/examples/creator-first/EP001)）。

### 1. 小说：剧情追踪与细纲拦截

动笔写第 21 章前，[`追踪/上下文.md`](scripts/demo-fixtures/story/让你管账号，你高燃混剪炸全网/追踪/上下文.md) 记录了当前剧情位置、未回收伏笔与连贯性风险：

```markdown
## 当前位置
- 当前章：第20章
- 场景：火箭军文工团，钟嘉嘉送来老兵书法礼后
……
## 活跃伏笔
- F016｜钟嘉嘉并非普通军报实习生，她的军方家庭背景仍未完全公开｜埋第7章｜回收章未定｜高
……
## 连贯性风险
- 第21章尚无细纲，不能直接写正文。
```

若 Agent 跳过细纲直接写正文，插件会在写入前当场拦截：

```text
Oh Story 阻止写入第 21 章：未找到对应的 大纲/细纲_第021章*.md。先按 story-long-write 单章流程补建细纲再写正文。
```

### 2. 短剧：五份文档锁定同一镜头

`视觉设定.md` 用连戏锁固定跨镜服装细节，`分镜.md` 规定画面起止与调度，`视频提示词.md` 把动作转写成视频模型可执行的英文提示词：

```markdown
- 连戏锁：LOCK-JIANGCHEN-DRESS《江晨松枝绿常服》（镜头：SHOT-EP001-002、SHOT-EP001-003、SHOT-EP001-007……；图片提示词项：IMG-JIANGCHEN-SHEET）· 锁定词：pine-green lapel service jacket
```

```markdown
## SHOT-EP001-002 · 四个号，四个粉
- 来源：EP001-SC001
- 时长：4s
- 起点：周薄森面对笔记本坐得笔直，右手搭在茶杯旁；江晨双手掌心朝下撑在玻璃桌沿，眼神涣散。
- 动作：哄笑声滚过来，周薄森下颌收紧、腰背又挺直一分；江晨眨了一下眼，眼神猛地聚拢。
- 终点：画面停在周薄森绷紧的脸与屏幕冷光；江晨仍撑着桌沿，留在画右边缘。
```

```markdown
## MOTION-EP001-002 · 四个号，四个粉
> …… The seated officer's jaw tightens and his back straightens a little more.
> The young man blinks once and his eyes snap into focus. ……
```

完整样例：[`剧本.md`](scripts/demo-fixtures/drama/让你管账号/剧集/EP001/剧本.md) · [`视觉设定.md`](scripts/demo-fixtures/drama/让你管账号/剧集/EP001/视觉设定.md) · [`分镜.md`](scripts/demo-fixtures/drama/让你管账号/剧集/EP001/分镜.md) · [`图片提示词.md`](scripts/demo-fixtures/drama/让你管账号/剧集/EP001/图片提示词.md) · [`视频提示词.md`](scripts/demo-fixtures/drama/让你管账号/剧集/EP001/视频提示词.md)。

### 3. 跨文件断链定位到行号

分镜引用了不存在的剧本场次、视频提示词绑错镜头号或图片 ID 重复时，短剧「制作详情」会直接报出文件名与行号：

```text
SHOT-EP001-002 的来源 EP001-SC009 在剧本中不存在。            分镜.md:36
MOTION-EP001-003 指向不存在的 SHOT-EP001-030。                 视频提示词.md:31
IMG-JIANGCHEN-SHEET 在当前集内重复，后出现的条目会遮蔽前一条。   图片提示词.md:3
```

### 4. 游戏：自动化验收记录

上游示例《金瓶梅 · 风月总账》的完整结果见 [`qa/verification.json`](https://github.com/zenstory-ai/novel-to-game/blob/v0.9.0/examples/jin-ping-mei/qa/verification.json)（示例不随插件分发）。下面保留六项状态与体验限制的简化示意，限制文字并非当前记录的逐字引用：

```json
"checks": { "launch": "PASS", "render": "PASS", "input": "PASS", "coreLoop": "PASS", "outcome": "PASS", "restart": "PASS" },
"limitations": [ ……
  { "scope": "体验判断", "reason": "自动化只证明当前候选可启动、渲染、输入、走到结果并重开，不判断主观吸引力、长期平衡或其他浏览器。" }
]
```

## 常见问题

### 我已经在用 Claude Code 或 Codex，还需要装这个插件吗？

不需要，四套技能本身都是独立的开源仓库（[oh-story-claudecode](https://github.com/zenstory-ai/oh-story-claudecode)、[drama-skills](https://github.com/zenstory-ai/drama-skills)、[novel-to-game](https://github.com/zenstory-ai/novel-to-game)、[video-recap-skills](https://github.com/zenstory-ai/video-recap-skills)），可直接装进常用编程 Agent；偏好免配置的在线小说与短剧工作台也可用 [ZenStory](https://app.zenstory.ai)。本插件把这四套技能打包进 DeepSeek Harness，并加上 DSH Web 的四个图形工作台。若本机 `~/.agents/skills` 装过同名 Skill，启动前设 `DSH_AGENTS_HOME=~/.dsh-agents` 即可强制使用插件内置版本。

### 装上插件后，平时用 DSH 写代码会被影响吗？

不会，工作台只在包含创作文件的目录里出现，普通代码仓库保持原版界面。你也可以随时在顶栏收起工作台，或按[安装](#安装)中的折叠说明装进独立的 `story` profile。

### DeepSeek 会直接生成图片和视频吗？Token 怎么计费？

插件自身不发起隐藏的模型请求，对话与子角色（Role）消耗的 Token 全部由 DSH 原生统计并显示在每条回复下方。DeepSeek 只负责写文稿和提示词，图片、视频、配音与配乐由 `short-drama-produce` 调用你配置的第三方媒体 API。不配视频 Key 也能写完五份短剧文档并出关键帧图片。

### 安装报错、要求认证，或进入后看不到四个工作台标签？

报 `pnpm not found on PATH` 时，使用[安装](#安装)中带 `--package pnpm@11.7.0` 的完整命令即可。提示需要认证或 `3080` 端口被占用时，打开终端打印的完整 `?token=...` 链接，或改用 `web --port 3081` 重新启动。看不到工作台标签时，确认 `plugin add` 与 `web` 用了同一 DSH 版本和同一 profile（自定义 profile 的 `bundles` 需含 `@deepseek-ai/dsh-web-app`），空目录先在对话里运行 `/story` 等命令写出首个文件后工作台就会展开。

### 支持 Windows、macOS 和 Linux 吗？

支持，每次提交都会在 macOS、Windows 与 Linux CI 上跑完类型、内置技能校验、单测与构建检查。本地脚本按不同工作流依赖对应的本地工具：小说拆文与追踪需 Python 3 和 Node.js 18+，短剧生产与成片合成需 Python 3.9+ 和 `ffmpeg`/`ffprobe`（渲染画面文字另需 Node.js），视频解说需 Python 3.10+ 和 `ffmpeg`/`ffprobe`。

### 升级到新版本后要做什么？

把[安装](#安装)命令里 `@dsh-miaowu/dsh@` 后的版本号改成最新版，重新运行 `plugin add` 并重启 DSH 即可，内置 Skills 与 Roles 会随插件自动更新。旧版工程的字段与参数迁移说明见 [CHANGELOG.md](CHANGELOG.md)。

### 用 DeepSeek 写小说，一定要装插件吗？

只讨论一个梗概或修改一段自带文本，用普通模型聊天就够，自己把结果放回稿件即可；要围绕本地作品目录持续创作、在工作台里看文件，再装 DSH 加本插件。想用账户化的网页项目，可选 [ZenStory 托管工作台](https://app.zenstory.ai)，具体区别见[写作环境对比](https://zenstory.ai/zh/compare/writing-workflows)。

### 查看已有作品需要 API Key 吗？

不需要。首次引导选择「稍后配置」，打开作品目录就能浏览文件；开始 AI 创作时再配置模型。

### 分镜或游戏设计写好了，成片和可玩构建从哪来？

短剧成片由 `/short-drama-edit` 按《剪辑单.md》渲染，需要先配置媒体生成 API 并生产出逐镜素材；游戏构建由 `/game-build` 生成，`build/app/index.html` 就绪后自动进入游戏工作台的项目列表。

### 升级到新版本后要做什么？

按[安装](#安装)一节执行目标版本的命令：源码路径是 `git pull` 后重新 `build` + `pack`，再对新的 tarball 执行 `dsh plugin add`；发布后的版本用 Releases 页上的 `miaowu-v*` 资产并复制页面给出的完整地址，不要手写版本号；npm 发布后才能直接安装 `@dsh-miaowu/dsh@<版本>`。装好后重启 DSH，Skills 与 Roles 随插件更新，无需在项目里重新部署。安装与启动使用同一宿主版本，当前支持范围见[安装](#安装)。

0.1.25 合并上游 v0.1.25–v0.1.30（Oh Story 0.13.1、Drama Skills 0.14.0、NovelToGame 0.9.0、video-recap-skills 0.9.0），并跟随上游把 DSH 宿主线换成 `0.2.2-rc.5` / `0.2.3-alpha.3`；不涉及工作区数据迁移，重装后重启即可。逐版变化与既有验证证据见 [CHANGELOG.md](CHANGELOG.md) 和[验证说明](docs/VALIDATION.md)。

按项目类型检查仍需处理的内容：

- **小说作者记忆**：Oh Story 0.8.0 之前留在工作区的「本书：」条目，需要逐书执行 `author_memory_commit.py migrate --workspace {工作区} --book-root {书目录}`；单书布局的两个参数均为工作区本身，也可让 Agent「整理作者记忆」。已经迁移的记忆无需重复操作。写手容纳不下的习惯会在汇报里点名，可再整理合并相近条目。
- **小说细纲**：开始正文前补全本章细纲；只有标题、不计 `#` 与空白不足 30 字的细纲会被拦下。
- **短剧项目**：v0.5 结构化项目不能原地迁为 creator-first 项目。新建项目根，只保留当前需要的创作文档。每镜保留真实场景来源和视觉依据，`REF-*` 声明用途；`剪辑单.md` 在第一个 `## CUT-` 之前列明未采用的 `MOTION-*`。画面文字需要 Remotion；从 Drama Skills 0.8 之前升级时，在 `~/.cache/short-drama-edit/remotion` 重新 `npm install`。想关闭默认同场景接镜匹配，在交付规格写 `- 接镜匹配：无`。
- **角色参考音频**：绑定具体角色，并声明和校验 `reference_roles`、人物身份与禁控条件；音频不进入图片选择器。
- **视频项目**：旧版中途工作目录可能需要从首阶段重建，不能把旧 PASS 当成新结果。dub 会复刻原说话人的声音，必须先确认音频使用权与说话人授权，再加 `--confirm-voice-rights`，旧续跑命令也遵守同一要求。缺少 libass 时交付外部 SRT。

## 延伸阅读

- [DeepSeek 写小说指南](https://zenstory.ai/zh/dsh/deepseek-novel-writing)：选择作品目录、配置宿主模型，再给出题材、视角与本轮停靠点。
- [导入与续写](https://zenstory.ai/zh/oh-story/import-and-continue)：分清已完成章节、未完成片段、必须保留的设定和下一段范围。
- [短剧角色一致性](https://zenstory.ai/zh/drama-skills/character-consistency)：分清身份、造型与逐镜状态。
- [有后果的游戏选择](https://zenstory.ai/zh/novel-to-game/meaningful-choices)：明确行动代价、看得见的局面变化和后续承接。
- [原声与旁白分工](https://zenstory.ai/zh/video-recap/original-audio-and-narration)：先列出关键台词、画面依据和需要解说的空隙。
- [写作环境对比](https://zenstory.ai/zh/compare/writing-workflows)：普通聊天、DSH 插件与托管工作台各适合什么。
- [架构说明](docs/ARCHITECTURE.md)：DSH 与插件各自拥有什么，四个工作台的协议边界。
- [Fork 专有能力](docs/FORK-FEATURES.md)：全文检索、版本历史、任务、备份、伏笔、书架、保险库、ComfyUI 与预设的边界。
- [验证说明](docs/VALIDATION.md)：每一层测试覆盖什么，哪些证据不进 Pull Request CI。

## 贡献与交流

- **GitHub Issues**：[Bug、输出质量 Case、功能请求](https://github.com/zuiyi233/dsh-miaowu/issues/new/choose)，请带上插件版本、DSH 版本和复现步骤。
- 改代码前先读 [CONTRIBUTING.md](CONTRIBUTING.md)：`pnpm verify` 是每个 Pull Request 的质量门，`pnpm test:dsh` 会打包并装进隔离的官方 DSH Web 跑一遍。

## 致谢

- [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)：提供原生插件运行时、Agent、会话、权限审批与 Web 工作台基础。
- [LINUX DO](https://linux.do/)：感谢社区的交流、反馈与开源支持。

[更新日志](CHANGELOG.md) · [贡献指南](CONTRIBUTING.md) · [架构说明](docs/ARCHITECTURE.md) · [安全策略](SECURITY.md)

## ZenStory AI 项目

上游 Oh Story DSH 是 [ZenStory AI](https://zenstory.ai/zh) 的一部分——一组开源、面向 agent 的故事创作、改编与生产工具（GitHub 组织：[zenstory-ai](https://github.com/zenstory-ai)）。本仓库 `dsh-miaowu` 是它的授权 fork，由 fork 维护者独立发布。同组织项目与 fork 对照：

| 项目 | 用途 |
| --- | --- |
| [oh-story-claudecode](https://github.com/zenstory-ai/oh-story-claudecode) | 网文写作 skill 包：扫榜、拆文、写作、去AI味、封面图 |
| [drama-skills](https://github.com/zenstory-ai/drama-skills) | AI 短剧 / 漫剧创作 skill 合集：剧本、资产、分镜、图片/视频提示词、独立审查 |
| [novel-to-game](https://github.com/zenstory-ai/novel-to-game) | 小说改编游戏 skill 合集：原著拆解、目标运行环境构建与实机运行验收 |
| [video-recap-skills](https://github.com/zenstory-ai/video-recap-skills) | 将支持的视频文件制作成中文解说，可选导出可编辑的剪映/CapCut 草稿 |
| [oh-story-dsh](https://github.com/zenstory-ai/oh-story-dsh) | 上游项目：DeepSeek Harness 社区插件，提供小说、短剧、游戏和视频解说工作台 |
| [dsh-miaowu](https://github.com/zuiyi233/dsh-miaowu) | 本仓库：`oh-story-dsh` 的授权 fork，保留四个工作台并增加 Fork 专有能力 |
| [zenstory](https://github.com/zenstory-ai/zenstory) | 对话即创作的 AI 小说写作工作台（[app.zenstory.ai](https://app.zenstory.ai)） |

<sub>本项目为独立开源社区插件，与 DeepSeek 官方无隶属、合作或背书关系；DeepSeek Harness 名称与相关品牌标识归其权利人所有。</sub>
