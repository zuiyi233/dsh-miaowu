<!-- Last synced with README.md: 2026-12-04 -->

<p align="center">
  <img src="https://raw.githubusercontent.com/zenstory-ai/zenstory/main/apps/web/public/brand/zenstory-ai-mark.svg" alt="ZenStory AI" width="76" height="76">
</p>

<h1 align="center">dsh-miaowu</h1>

<p align="center">
  <b>Novel, short-drama, interactive-game, and video-recap creation workbenches for DeepSeek Harness</b>
</p>

<p align="center">
  <a href="https://zenstory.ai/dsh"><b>Upstream project page</b></a>
  &nbsp;·&nbsp;
  <a href="#installation"><b>Install</b></a>
  &nbsp;·&nbsp;
  <a href="#the-four-workbenches"><b>Workbenches</b></a>
  &nbsp;·&nbsp;
  <a href="#see-what-it-produces"><b>See what it produces</b></a>
  &nbsp;·&nbsp;
  <a href="README.md"><b>中文</b></a>
</p>

<p align="center">
  <a href="https://github.com/zuiyi233/dsh-miaowu/stargazers"><img alt="Stars" src="https://img.shields.io/github/stars/zuiyi233/dsh-miaowu?style=flat-square&color=22D3EE&logo=github&logoColor=white&label=Stars"></a>
  <a href="https://github.com/zuiyi233/dsh-miaowu/releases/latest"><img alt="Release" src="https://img.shields.io/github/v/release/zuiyi233/dsh-miaowu?style=flat-square&color=081431&label=Release"></a>
  <img alt="Workbenches 4" src="https://img.shields.io/badge/Workbenches-4-081431?style=flat-square">
  <a href="./LICENSE"><img alt="License MIT" src="https://img.shields.io/badge/License-MIT-1F6FEB?style=flat-square"></a>
</p>

## What it is

`dsh-miaowu` is an open-source community plugin for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (DSH) that adds four creation workbenches to DSH Web: **Novel, Short Drama, Interactive Game, and Video Recap**. Agents, sessions, model settings, and tool approvals remain native to DSH, and every project lives as plain files in your local workspace.

`dsh-miaowu` is the authorized fork of [`oh-story-dsh`](https://github.com/zenstory-ai/oh-story-dsh), not the upstream project itself. The upstream is maintained by [ZenStory AI](https://zenstory.ai); this repository keeps its Skills, Roles and four creation workbenches and adds fork-only capabilities on top (see "Fork-only capabilities" below). The package name, repository and release assets all belong to the fork: `@dsh-miaowu/dsh`, `zuiyi233/dsh-miaowu`.

| Workbench | Bundled skill suite (pinned per release) | Main entry points |
| --- | --- | --- |
| **Novel** | [Oh Story 0.13.2](https://github.com/zenstory-ai/oh-story-claudecode/releases/tag/v0.13.2) · 14 Skills · 7 Roles | `/story`, `/story-long-write`, `/story-review`, `/story-publish` |
| **Short drama** | [Drama Skills 0.14.0](https://github.com/zenstory-ai/drama-skills/releases/tag/v0.14.0) · 12 Skills | `/short-drama`, `/short-drama-write`, `/short-drama-storyboard`, `/short-drama-edit` |
| **Interactive game** | [NovelToGame 0.9.0](https://github.com/zenstory-ai/novel-to-game/releases/tag/v0.9.0) · 5 Skills | `/novel-to-game quick`, `/game-build`, `/game-qa` |
| **Video recap** | [video-recap-skills 0.9.0](https://github.com/zenstory-ai/video-recap-skills/releases/tag/v0.9.0) · 2 Skills | `/video-recap`, `/video-reference` |

> Source version: **0.1.25**, bundling Oh Story 0.13.2, Drama Skills 0.14.0, NovelToGame 0.9.0 and video-recap-skills 0.9.0; paired by default with DeepSeek Harness `0.2.2-rc.5` (Node.js 24.9+) and also compatible with `0.2.3-alpha.4`. The fork has no prebuilt or npm release yet: this repository's GitHub Release only carries `v0.1.16`, and `@dsh-miaowu/dsh` returns 404 in the npm registry (checked 2026-12-04). See [CHANGELOG.md](CHANGELOG.md), [Releases](https://github.com/zuiyi233/dsh-miaowu/releases) and [Upgrading](#what-do-i-do-after-upgrading) for release and migration notes; both working install paths are under [Installation](#installation).

## Installation

Requires Node.js 24.9+ (a DSH `0.2.2-rc.5` requirement). **The source is version 0.1.25, but the 0.1.25 prebuilt package and npm package are not published yet**: this repository's GitHub Release only has `v0.1.16`, and `@dsh-miaowu/dsh` returns 404 in the npm registry (checked 2026-12-04). Two paths work today.

**Recommended: build the current 0.1.25 from source** (needs pnpm on the machine; `npm i -g pnpm` if missing)

```bash
git clone https://github.com/zuiyi233/dsh-miaowu.git
cd dsh-miaowu
pnpm install --frozen-lockfile
pnpm --filter @dsh-miaowu/dsh build
pnpm --filter @dsh-miaowu/dsh pack --pack-destination release
npx -y --package @deepseek-ai/dsh@0.2.2-rc.5 dsh plugin --profile web add ./release/dsh-miaowu-dsh-0.1.25.tgz
npx -y @deepseek-ai/dsh@0.2.2-rc.5 web
```

`pack` writes `release/dsh-miaowu-dsh-0.1.25.tgz` (`prepack` builds once more). Skip the first two lines if you are already in a source checkout; if `dsh plugin add` rejects the relative path, pass the absolute path to that file instead.

**Quick trial: the last published prebuilt package v0.1.16** (older, so it lacks the 0.1.17–0.1.25 updates; it supports DSH `>=0.2.1-alpha.1 <0.2.2-0`, so the commands below pin `0.2.1-rc.5` — do not mix it with the 0.2.2 line. The command provides pnpm temporarily, so a machine with only Node.js can run it)

```bash
npx -y --package pnpm@11.7.0 --package @deepseek-ai/dsh@0.2.1-rc.5 dsh plugin --profile web add https://github.com/zuiyi233/dsh-miaowu/releases/download/v0.1.16/dsh-miaowu-dsh-0.1.16.tgz &&
npx -y @deepseek-ai/dsh@0.2.1-rc.5 web
```

The [Releases](https://github.com/zuiyi233/dsh-miaowu/releases) page is authoritative for assets and checksums; its current asset is v0.1.16.

Keep the terminal open; if the browser does not launch automatically, open the full `http://127.0.0.1:3080/?token=...` URL printed in the terminal (first-time login uses the `token` query parameter). Add a provider and API key under **Settings → Models** or export `DEEPSEEK_API_KEY` before launching; to browse local projects without an API key, click **Configure later** in the first-run guide.

Use the **same DSH version** for both `plugin add` and `web` (`>=0.2.2-rc.5 <0.2.3-0` and `>=0.2.3-alpha.3 <0.2.4-0` are supported; update both commands together if you run `0.2.3-alpha.4`). DSH checks compatibility while adding and loading the plugin and reports mismatches (`dsh plugin allow-version` overrides it at your own risk); on an older DSH host, use the plugin version that matches that host line.

<details>
<summary>Available after publication: GitHub Release prebuilt package and npm install</summary>

**There is no 0.1.25 prebuilt package and no npm package today** (checked 2026-12-04: Release asset 404, registry 404), so do not slot the version number into an old link — a non-existent asset returns 404. After publication, copy the tarball's full download URL from the [Releases](https://github.com/zuiyi233/dsh-miaowu/releases) page; the next release's tag starts with `miaowu-v`, and the asset path looks like `.../download/miaowu-v<version>/<asset>.tgz`, with `<version>` and `<asset>` exactly as shown there. Install by replacing `./release/dsh-miaowu-dsh-0.1.25.tgz` in the source-build command above with that URL; for npm, confirm `@dsh-miaowu/dsh@<version>` is published and substitute the package name. Until then, use the source build or the v0.1.16 prebuilt package.

</details>

<details>
<summary>Configure short-drama media APIs (images / video / speech / music)</summary>

DeepSeek writes the screenplay, storyboard, and prompts; `short-drama-produce` calls external vendor APIs for images, video, speech, and music (requires Python 3.9+ locally, plus `ffmpeg`/`ffprobe` for final-cut assembly). Export only the keys you need before starting DSH; without a video key you can still finish all five documents and generate keyframe images:

| Modality | Vendor | Required variables | Optional variables |
| --- | --- | --- | --- |
| Images | OpenAI Image (`openai-image`) | `OPENAI_API_KEY` | `OPENAI_IMAGE_MODEL` (or job `parameters.model`), `OPENAI_BASE_URL` |
| Video | Seedance (Volcengine Ark) | `ARK_API_KEY`, `SEEDANCE_MODEL` | `SEEDANCE_BASE_URL`, `SEEDANCE_POLL_INTERVAL`, `SEEDANCE_TIMEOUT_SECONDS`, `SEEDANCE_ALLOWED_RATIOS`, `SEEDANCE_MIN_DURATION` / `SEEDANCE_MAX_DURATION` |
| Video | MiniMax H3 | `MINIMAX_API_KEY`, `MINIMAX_VIDEO_MODEL` | `MINIMAX_VIDEO_BASE_URL`, `MINIMAX_VIDEO_POLL_INTERVAL`, `MINIMAX_VIDEO_TIMEOUT_SECONDS`, `MINIMAX_VIDEO_ALLOWED_RESOLUTIONS`, `MINIMAX_VIDEO_ALLOWED_RATIOS`, `MINIMAX_VIDEO_MIN_DURATION` / `MINIMAX_VIDEO_MAX_DURATION` |
| Speech | MiniMax Speech | `MINIMAX_API_KEY` | `MINIMAX_BASE_URL` |
| Music | MiniMax Music | `MINIMAX_API_KEY` | `MINIMAX_MUSIC_MODEL` (or job `parameters.model`), `MINIMAX_BASE_URL` |

```bash
export OPENAI_API_KEY=...
export ARK_API_KEY=... SEEDANCE_MODEL=...
npx -y @deepseek-ai/dsh@0.2.2-rc.5 web
```

**Production details** shows which vendors are ready and which variables are missing (checking presence only, never reading or returning secret values). The built-in `seedance` and `minimax-h3` profiles accept character voice references (`reference_audio`) by default; confirm that your configured model supports audio input. For custom adapters, timeouts, or external `reference_roles`, point `OH_STORY_DRAMA_ADAPTER_CONFIG` at your config file. See the bundled `short-drama-produce/references/builtin-providers.md` for parameter limits.

</details>

<details>
<summary>Local dependencies for the video-recap workbench (Python / ffmpeg)</summary>

Video Recap 0.9.0 is local-first and only requires **Python 3.10+** and **ffmpeg / ffprobe** on `PATH` (for example `sudo apt install ffmpeg` on Debian/Ubuntu). For optional cloud ASR or TTS, export `ASR_API_URL` / `ASR_API_KEY`, `FISH_API_KEY` (or `FISH_AUDIO_API_KEY`), `OPENAI_API_KEY`, or self-hosted `INDEX_TTS_ENDPOINT`. When `ffmpeg` includes `libass`, subtitles are burned into the video.

</details>

<details>
<summary>Host dependencies for the audiobook export</summary>

The audiobook export chain — chapter MP3s, the two-pass loudnorm master (−16 LUFS), SRT/LRC subtitles, the chaptered M4B with cover and the release package — needs `ffmpeg` and `ffprobe` on the host (Debian/Ubuntu `sudo apt install ffmpeg`). When they are missing, the preflight reports the export as not ready and the export itself returns 503 without writing partial files. The TTS endpoint and model are set when the project is created; the key is read only from the environment of the terminal that starts DSH (required: `OH_STORY_TTS_API_KEY`; optional fallbacks: `OH_STORY_TTS_BASE_URL` / `OH_STORY_TTS_MODEL`). External BGM/effect generation reuses the local or LAN ComfyUI configuration already used by short-drama production and returns 503 when no workflow is configured; assets you supply yourself can be dropped into `素材/音乐` or `素材/音效` and registered as authorized in the panel.

</details>

<details>
<summary>Install into a separate profile alongside stock DSH</summary>

Bundled Skills load in any session preset that enables the skill tool (`Standard` or `PTC`; `Minimal` skips skills). To leave your default `web` profile untouched, install into a separate `story` profile:

```bash
# In the source root, using the 0.1.25 tarball built in the previous section
npx -y --package pnpm@11.7.0 --package @deepseek-ai/dsh@0.2.2-rc.5 dsh plugin --profile story add ./release/dsh-miaowu-dsh-0.1.25.tgz
```

Then edit `~/.dsh/profiles/story/package.json` so DSH's Web UI loads before the plugin:

```json
"bundles": [
  "@deepseek-ai/dsh-base",
  "@deepseek-ai/dsh-web-app",
  "@dsh-miaowu/dsh"
]
```

Run both profiles side by side on different ports while sharing models, workspaces, and session history:

```bash
npx -y @deepseek-ai/dsh@0.2.2-rc.5 web                          # stock DSH
npx -y @deepseek-ai/dsh@0.2.2-rc.5 --profile story --port 3081  # creation workbenches
```

</details>

## The four workbenches

All four workbenches run inside official DSH Web, keeping native DSH chat, model switching, token counts, and tool approvals on the right. Use **Workbench settings** beside the tabs to hide unused tabs per workspace and restore them anytime with **Show all**; hiding tabs never deletes files or disables Skills.

### Novel workbench

![Novel workbench](docs/images/story-workbench-demo.gif)

File tree, Markdown editor, and native Chat work side by side: the editor follows live as the agent writes character sheets, outlines, or chapters, clicking any file path in Chat opens it, and unsaved manual edits are protected from concurrent writes. Covers topic planning, chart scanning, book deconstruction, serialized long- and short-form drafting, review, de-AI-flavor polish, platform listing copy, and cover prompts.

### Short-drama workbench

![Short-drama workbench](docs/images/drama-canvas-workbench.png)

Each episode maintains up to five Markdown files as needed: `剧本.md` (screenplay), `视觉设定.md` (visual settings), `分镜.md` (storyboard), `图片提示词.md` (image prompts), and `视频提示词.md` (video prompts). An infinite canvas links scenes, character and location plates, keyframes, and video takes so you can zoom, switch active versions, or send any shot into Chat to iterate. **Production details** flags duplicate IDs and broken cross-file references by line number; paid image, video, speech, and music runs wait for your confirmation in Chat, and `/short-drama-edit` renders the final cut from `剪辑单.md` into `剧集/<EP>/制作成果/成片/`.

### Interactive-game workbench

![Game workbench](docs/images/game-creative-workbench.png)

![Game creative canvas](docs/images/game-creative-canvas.png)

Built around `game-adaptations/<project>/` with **Playtest / Creative canvas / Documents** views. Play `build/app/index.html` inside an isolated iframe sandbox on the left while tracing source material, core gameplay, characters, world rules, and builds on the canvas; switching views or collapsing Chat keeps your playtest state intact, and new builds wait for you to load them.

### Video-recap workbench

![Video workbench](docs/images/video-narrative-workbench.png)

![Video narrative canvas](docs/images/video-narrative-canvas.png)

Built around `video-recaps/<project>/` with **Preview / Creative canvas / Documents** views. Watch the cut alongside segmented narration and preserved original dialogue, jump back to matching source intervals, and edit narration segment by segment without shifting timing or regenerating existing voiceover. Source videos live in `sources/`, working files in `work/`, and finished cuts in `outputs/`.

### Shared principles

- **Plain files first**: every view reads Markdown, JSON, and media files straight from your workspace with no hidden database — editing a file updates the project directly.
- **Confirmation before paid calls**: short-drama media jobs show preflight checks and parameters in Chat and wait for your approval before calling external APIs.
- **Out of the way for coding**: workbenches open only in folders with creative files and collapse to stock DSH in one click; see [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) for boundaries.

## Fork-only capabilities

The capabilities below are provided by this repository (`dsh-miaowu`) on top of the upstream four workbenches; upstream `oh-story-dsh` does not have them. Search, history, tasks, backup, foreshadows, bookshelf and vault state lives by default in JSON/JSONL files under the workspace `.oh-story/` directory, with no second database, agent runtime or session store; DSH still owns sessions, models, providers, permissions and run records.

- **Full-text search**: CJK text and pinyin channels with line-level hits that carry path, line and offset; the index lives in `.oh-story/index/`, refreshes lazily by file version on query and can be rebuilt in full.
- **Self-diagnostics**: the 自诊断 panel in the novel / short-drama workbench reports six groups (host, runtime, workspace, data, credentials, integration) as P0/P1/P2. The report is read-only; support bundles require explicit confirmation and are redacted by default. Confirmed repairs cover index rebuild, backup rerun and expired-lock inspection, while state-format migrations back up first and can be rolled back.
- **Continuity cockpit**: the novel / short-drama workbench projects the shelf, foreshadows, runs/candidates, recent audited saves, backups, history, state anomalies and chapter tracking into a "today" view with deterministic P0/P1/P2 risks. It is read-only and never calls a model; snapshots require explicit confirmation and only write under `.oh-story/backup/`, and the panel can copy a project handoff manifest with a SHA-256 checksum.
- **Fleet overview**: the 书库总览 panel aggregates shelves, chapter counts, backup freshness, runs, candidates, search indexes and tracking state across DSH workspaces with deterministic P1/P2 risks. It is read-only and never persists, scans at most 100 workspaces with a 2-second per-workspace and 20-second total timeout, and keeps a 10-minute in-process cache with refresh limited to once every 30 seconds. Chapter counting covers `正文/<book>/` and `<book>/正文/`; empty directories do not count as books, and tracking is probed only for the first 20 sorted books with an explicit `tracking-unprobed` marker instead of a false "missing". Roots come from the host `workspaceRegistry` (read through `Context.get`, with an unavailable service treated as "not provided"); when the host does not provide it, `OH_STORY_FLEET_ROOTS` may name absolute roots. Responses carry titles or basenames only, never absolute paths.
- **Chapter consistency check**: the 一致性 panel checks the current book's own `设定/` documents and `追踪/_tracking-state.json` for alias ambiguity, character-location conflicts and premature reveals when reviewing earlier chapters (P1), with workspace-relative evidence paths and line numbers that jump to the source. Premature reveals require the matched excerpt to cover most of the recorded fact, so a shared scene prefix no longer raises a false P1; a `书名/正文/` layout never falls back to another book's root tracking. Relation conflicts are deliberately not implemented because opposite-relation detection is unreliable. `GET` writes nothing; snoozing requires explicit confirmation and uses version CAS plus the sandbox policy to write only `.oh-story/consistency-snooze.json`. Analysis sidecars are never mistaken for the current book's world bible.
- **Audiobook (N4-D, whole-book batching and operations)**: the novel workbench's 有声剧 panel deterministically splits a chapter into narration and dialogue, supports a narrator plus multiple characters, per-segment speaker assignment and persisted voice mappings, calls an OpenAI-compatible TTS endpoint with per-segment content-addressed cache keys, and exports through ffmpeg. Changing one assignment or one character voice invalidates only the affected segments; unassigned dialogue (or dialogue pointing at a deleted character) is shown and blocks generation/export for the whole chapter. Starting, resuming or batch-creating a job may incur TTS cost (cached replays issue zero TTS requests), and starting, resuming, batch creation, asset generation and export all require explicit confirmation. The key is read only from the Host environment (required for generation: `OH_STORY_TTS_API_KEY`); the endpoint and model are fixed when the project is created, with optional `OH_STORY_TTS_BASE_URL` and `OH_STORY_TTS_MODEL` as fallbacks, and the key never enters a project, cache or response. N4-C completes a release-ready product: BGM/effect assets with an authorization document (an unauthorized asset cannot be attached as a cue and the check runs again before export), an editable cue timeline with a fixed 120 ms pause between segments, a two-pass loudnorm chapter master normalized to −16 LUFS, SRT/LRC subtitles, a chaptered M4B carrying the cover as an `attached_pic` stream, and a release package — the `有声剧/<book>/发布/` folder plus `发布/发布清单.json` with per-file path, bytes, sha256 and measured duration and a checksum recomputable from `path` + `sha256`. A zero-write preview runs before the real export; export and waveform preview need local `ffmpeg`/`ffprobe`. N4-D adds whole-book batching (`chapters` / `all`, at most 200 chapters per request, with a `dryRun` per-chapter estimate and stable skip reasons including `script-invalid`), resume after a restart (`/recover` demotes residual `running` jobs older than a 30-second grace to `paused`, automatically resumes only jobs explicitly created with `autoResume` and only within the current project, and re-checks source freshness, speaker assignment and the per-chapter limit before spending; queued/paused/failed jobs can also be resumed manually), an audit log (`.oh-story/audiobook/audit.jsonl` records counts/model/voice/estimated cost with real HTTP attempts and a per-job-deduplicated summary, but no text or key), orphan-file GC (preview by default; confirmation must echo the previewed `paths` and only those still-valid candidates are deleted; meta-less cache directories must be older than 10 minutes, symlinks are refused, user audio and the authorization document are untouched), 0.5–1.8 TTS-duration warnings visible in the chapter table, and a cache-keyed waveform preview (generation uses POST; GET only reads the cache). All state stays in `有声剧/<book>/` and `.oh-story/audiobook/`; no DSH Session, `workspace.json` or `~/.dsh` write is added.
- **Quality and performance skeletons**: `pnpm eval:quality` compares two structural artifact sets with fixed corpora and deterministic rubrics (no model calls, no quality verdict); the optional `pnpm eval:model` runs real-provider structural checks with dry-run by default, explicit confirmation before any paid call, request/token/cost budgets evaluated after every response, actual usage, redirect denial, key redaction and a separate atomically written report (`.tmp/model-report.json` by default), and is not a release gate; `pnpm perf:scale` generates a 1M-character / 10k-file workspace and measures raw filesystem and JSON primitives (not a plugin-level UI SLO). See [EVALUATION.md](docs/EVALUATION.md) and [PERFORMANCE.md](docs/PERFORMANCE.md).
- **Version history / rollback / audit / line annotations**: the latest 50 snapshots per file, rollback guarded by version checks against concurrent edits; `audit.jsonl` records writes, and annotations re-anchor by quote, marking `moved` or `stale` instead of being lost.
- **Candidate staging**: the agent registers suggestions with `oh_story_task stage_candidate` without writing files; you confirm, amend or apply them in the "任务与候选" panel.
- **run / checkpoint / resume**: long jobs track step progress and checkpoints and resume from the most recent paused or failed run (built-in recipes: novel-chapter, drama-batch, game-content).
- **Backup trio**: bundle, snapshot and full backup; restore always writes a new directory and never overwrites the original, and offline JSON import goes through the same checks. Media bytes are skipped and the full backup excludes DSH sessions and provider credentials; when the vault is enabled, a full backup includes text/JSON entries such as `vault/secrets.json` but **not `vault/master.key`**, so a restore without a separately backed-up key cannot decrypt it. Treat the master key as a sensitive file.
- **Foreshadow loop**: planting, per-chapter reminders, a resolution state machine and snooze; analysis sidecars can be imported read-only.
- **Bookshelf**: discover and manage multiple works; archiving only hides a record, and the 30-day recycle bin and permanent removal never delete workspace files.
- **Optional credential vault**: AES-256-GCM, off by default; it only works when `DSH_MIAOWU_VAULT_ENABLED=1` is set and never takes over DSH environment credentials. The story/drama workbench includes a Vault panel that lists names only; plaintext appears only after an explicit read.
- **Three fork-owned Skills**: `worldbuilding` (build the world first), `publishing` (submission packages and release tracking) and `finalize` (completion settlement and a foreshadow-resolution gate).
- **Local ComfyUI integration**: short-drama production adapters and the `oh_story_comfyui` tool call a local ComfyUI through API-format workflow placeholders; a missing workflow is an explicit error, never a silent switch to another image path.
- **喵呜小说工坊 preset**: the full standard-mode tool surface plus a Chinese fiction-writing persona, installed from a source checkout into DSH's Agent preset directory.
- **Live file-tree refresh**: files written by role subagents, background jobs and scripts are re-listed quietly about every 4 seconds while the Session runs; hidden pages and in-flight requests are skipped.
- **Per-session / per-workspace layout persistence**: three-pane and floating layouts are stored per session and the workbench open/closed choice per workspace; reset lives in layout settings.
- **Upstream sync skeleton**: `pnpm sync:upstream` is a dry run by default and compares the four knowledge pins plus the declared DSH range; `--apply` requires a clean tree, calls the existing asset scripts and never commits, pushes, tags or publishes. The report carries the rollback command.

See [docs/FORK-FEATURES.md](docs/FORK-FEATURES.md) for enablement, optional status and the UI/tool boundary of each capability.

## Start creating

Click **Add workspace** beside **Workspaces** in the left sidebar, choose your project folder, and start a session:

- **Existing creative folder**: the `小说 / 短剧 / 游戏 / 视频` tabs open automatically regardless of session preset.
- **Empty folder**: pick a skill-enabled preset (`Standard` or `PTC`) and send `/story`, `/short-drama`, `/novel-to-game quick`, or `/video-recap` in Chat; the workbench opens as soon as the first project file is written. Dismiss the welcome card inline or toggle it under **Plugins → `@dsh-miaowu/dsh`** (`welcomeGuide: false` in `cordis.patch.yml`).

Copy and adapt any starter prompt below:

**Start a new novel**

> I want to write an [urban high-concept / historical] serial novel where the protagonist starts in [one-line premise]. Map out the core conflict, POV limits, and situation shifts across the first three chapters, plus the open choices that need my call; let's lock the direction in Chat before drafting prose.

**Plan the next chapter of an existing manuscript**

> Read `追踪/上下文.md`, `[正文/第020章.md]`, and the relevant character sheets, then plan the next chapter. Propose two distinct conflict angles — what each character wants, what pushes back, and how the situation shifts by the end of the scene. Let's settle the chapter outline in Chat before editing files.

**Short drama, game adaptation, and video recap**

```text
Use /short-drama to initialize a vertical 9:16 revenge short drama; draft Episode 1's screenplay and visual settings first without generating media.
Use /novel-to-game quick to adapt the novel in this workspace into a playable interactive slice, keeping the first build around 15 minutes.
Use /video-recap to turn /path/to/video.mp4 into a 3-minute Chinese-narrated recap, preserving key original dialogue and burning in subtitles.
```

## See what it produces

Excerpts below come from the sample workspaces in this repository (synced from the [oh-story-claudecode demo](https://github.com/zenstory-ai/oh-story-claudecode/tree/abe96630d115afbd528f2329e2d8d604d5d5673c/demo/%E9%95%BF%E7%AF%87) and the [drama-skills sample](https://github.com/zenstory-ai/drama-skills/tree/028d8698c5ce18d66dba4d6e975fa82fb294869e/examples/creator-first/EP001)).

### 1. Novel: continuity tracking and outline gate

Before chapter 21 is drafted, [`追踪/上下文.md`](scripts/demo-fixtures/story/让你管账号，你高燃混剪炸全网/追踪/上下文.md) records the current story position, active foreshadowing threads, and continuity risks (translated):

```markdown
## Current position
- Current chapter: Chapter 20
- Scene: Rocket Force arts troupe, after Zhong Jiajia delivers the veterans' calligraphy gift
…
## Active foreshadowing
- F016 | Zhong Jiajia is not an ordinary military-press intern; her family's military background is still partly undisclosed | Planted: Ch. 7 | Payoff: TBD | High
…
## Continuity risks
- Chapter 21 has no chapter outline yet; do not draft prose directly.
```

If the agent tries to draft prose before the chapter outline exists, the plugin's pre-execute hook blocks the write on the spot (translated):

```text
Oh Story blocked writing Chapter 21: no matching 大纲/细纲_第021章*.md found. Build the chapter outline via the story-long-write single-chapter flow before drafting prose.
```

### 2. Short drama: one shot locked across five files

`视觉设定.md` locks recurring wardrobe details across shots, `分镜.md` defines framing and start-to-end beats, and `视频提示词.md` turns that action into model-ready English (translated; English prompt verbatim):

```markdown
- Continuity lock: LOCK-JIANGCHEN-DRESS "Jiang Chen's pine-green service uniform" (shots: SHOT-EP001-002, SHOT-EP001-003, SHOT-EP001-007…; image prompt: IMG-JIANGCHEN-SHEET) · Locked phrase: pine-green lapel service jacket
```

```markdown
## SHOT-EP001-002 · Four accounts, four followers
- Source: EP001-SC001
- Duration: 4s
- Start: Zhou Bosen sits bolt upright facing his laptop, right hand beside the tea tumbler; Jiang Chen leans on the glass desk edge with both palms flat, eyes unfocused.
- Action: As laughter rolls out of the speaker, Zhou Bosen's jaw tightens and his back straightens another notch; Jiang Chen blinks once and his eyes snap into focus.
- End: Holds on Zhou Bosen's tight face in the cold screen glow; Jiang Chen stays leaning at the right edge of the frame.
```

```markdown
## MOTION-EP001-002 · Four accounts, four followers
> … The seated officer's jaw tightens and his back straightens a little more.
> The young man blinks once and his eyes snap into focus. …
```

Full sample files: [`剧本.md`](scripts/demo-fixtures/drama/让你管账号/剧集/EP001/剧本.md) · [`视觉设定.md`](scripts/demo-fixtures/drama/让你管账号/剧集/EP001/视觉设定.md) · [`分镜.md`](scripts/demo-fixtures/drama/让你管账号/剧集/EP001/分镜.md) · [`图片提示词.md`](scripts/demo-fixtures/drama/让你管账号/剧集/EP001/图片提示词.md) · [`视频提示词.md`](scripts/demo-fixtures/drama/让你管账号/剧集/EP001/视频提示词.md).

### 3. Cross-file broken links pinpointed by line number

When a shot cites a missing scene, a video prompt points to a nonexistent shot, or an image ID is duplicated, **Production details** reports the exact file and line number (translated):

```text
Source EP001-SC009 of SHOT-EP001-002 does not exist in the screenplay.               分镜.md:36
MOTION-EP001-003 points to missing shot SHOT-EP001-030.                              视频提示词.md:31
IMG-JIANGCHEN-SHEET is duplicated in this episode; the later entry shadows the first. 图片提示词.md:3
```

### 4. Game: automated-QA record

See the complete [`qa/verification.json`](https://github.com/zenstory-ai/novel-to-game/blob/v0.9.0/examples/jin-ping-mei/qa/verification.json) for upstream's Jin Ping Mei example (the example is not bundled with the plugin). The simplified example below retains the six statuses and an experience limitation; its limitation wording is not a verbatim quote of the current record:

```json
"checks": { "launch": "PASS", "render": "PASS", "input": "PASS", "coreLoop": "PASS", "outcome": "PASS", "restart": "PASS" },
"limitations": [ ……
  { "scope": "体验判断", "reason": "自动化只证明当前候选可启动、渲染、输入、走到结果并重开，不判断主观吸引力、长期平衡或其他浏览器。" }
]
```

(Scope “experience judgement”: the automation proves only that the current candidate launches, renders, accepts input, reaches an outcome and restarts; it does not judge subjective appeal, long-term balance or other browsers.)

## FAQ

### I already use Claude Code or Codex — do I need this plugin?

No — all four skill suites are standalone open-source repositories ([oh-story-claudecode](https://github.com/zenstory-ai/oh-story-claudecode), [drama-skills](https://github.com/zenstory-ai/drama-skills), [novel-to-game](https://github.com/zenstory-ai/novel-to-game), [video-recap-skills](https://github.com/zenstory-ai/video-recap-skills)) for general coding agents, and [ZenStory](https://app.zenstory.ai) offers a zero-setup browser workspace for novels and short dramas. This plugin packages them for DeepSeek Harness and adds the four graphical workbenches in DSH Web. If `~/.agents/skills` already contains same-named skills, set `DSH_AGENTS_HOME=~/.dsh-agents` before launch to use the bundled versions.

### Will installing this affect normal coding sessions in DSH?

No — the workbenches stay hidden unless the workspace contains creative project files. You can collapse them anytime from the header or isolate the plugin in a separate `story` profile as shown under [Installation](#installation).

### Does DeepSeek generate images and video itself? How is token usage billed?

The plugin makes no hidden model calls; DSH natively meters every chat turn and Role call below each reply. DeepSeek writes scripts, storyboards, and prompts, while `short-drama-produce` calls the external media APIs you configure for images, video, speech, and music. Without video keys, you can still complete all five short-drama files and generate keyframe images.

### Troubleshooting install, authentication, or missing workbench tabs

If `plugin add` reports `pnpm not found on PATH`, run the full command under [Installation](#installation) with `--package pnpm@11.7.0`. For authentication prompts or port `3080` conflicts, open the full `?token=...` URL printed in the terminal or restart with `web --port 3081`. If the workbench tabs are missing, make sure `plugin add` and `web` use the same DSH version and profile (with `@deepseek-ai/dsh-web-app` in custom `bundles`), and run `/story` or another creation command in an empty folder to create the first project file.

### Does it run on Windows, macOS, and Linux?

Yes — CI runs type, asset, unit, and build checks across macOS, Windows, and Linux on every commit. Local pipeline scripts use standard local tools when invoked: Python 3 and Node.js 18+ for novel analysis and tracking, Python 3.9+ and `ffmpeg`/`ffprobe` for short-drama production and assembly (plus Node.js for Remotion text overlays), and Python 3.10+ with `ffmpeg`/`ffprobe` for video recaps.

### Do I need a plugin to write fiction with DeepSeek?

For a synopsis discussion or a revision of supplied text, ordinary model chat is enough — copy the result back into your manuscript. Install DSH plus this plugin when the work should continue around a local writing folder and you want to see the files in a workbench. For an account-based browser project, use the [hosted ZenStory workbench](https://app.zenstory.ai); see the [writing-environment comparison](https://zenstory.ai/compare/writing-workflows).

### Do I need an API key to browse existing work?

No. Choose "Configure later" in the first-run guide and open your work folder to browse the files; configure a model when you start creating with AI.

### The storyboard or game design is written — where do the film and the playable build come from?

The short-drama final cut is rendered by `/short-drama-edit` from `剪辑单.md`; it needs the media-generation APIs configured and per-shot footage produced first. The game build is produced by `/game-build` and appears in the game workbench's project list once `build/app/index.html` is ready.

### What do I do after upgrading?

Run the target-version command from [Installation](#installation): on the source path, `git pull`, rebuild, `pack`, then `dsh plugin add` the new tarball. Once a release is published, use the `miaowu-v*` asset on the Releases page and copy the full URL shown there instead of editing a version number; install `@dsh-miaowu/dsh@<version>` only after npm is published. Then restart DSH — bundled Skills and Roles ship with the plugin and need no redeployment into projects. Use the same host version for installation and startup; see [Installation](#installation) for the supported range.

Version 0.1.25 merges upstream v0.1.25–v0.1.31 (Oh Story 0.13.2, Drama Skills 0.14.0, NovelToGame 0.9.0, video-recap-skills 0.9.0) and moves the DSH host line to `0.2.2-rc.5` / `0.2.3-alpha.4`. No workspace data migration is needed; reinstall and restart. Per-version changes and validation evidence are in [CHANGELOG.md](CHANGELOG.md) and [docs/VALIDATION.md](docs/VALIDATION.md).

Check the actions relevant to your project:

- **Novel author memory:** entries labelled “本书：” left in the workspace before Oh Story 0.8.0 need `author_memory_commit.py migrate --workspace {workspace} --book-root {book dir}` once per book. Both arguments name the workspace in a single-book layout; you can also ask the Agent to “整理作者记忆”. Already migrated memory needs no repeat migration. Reports name habits that do not fit the writer's context; consolidate similar entries when needed.
- **Chapter outlines:** complete the chapter's outline before prose. An outline with fewer than 30 characters after removing `#` and whitespace is blocked.
- **Short-drama projects:** v0.5 structured projects cannot be migrated in place to creator-first projects. Start a new root and keep only the creative documents needed now. Preserve each shot's real source scene and visual basis, declare the purpose of `REF-*`, and account for unused `MOTION-*` before the first `## CUT-` in `剪辑单.md`. On-screen text needs Remotion; when upgrading from before Drama Skills 0.8, rerun `npm install` in `~/.cache/short-drama-edit/remotion`. To disable automatic same-scene cut matching, put `- 接镜匹配：无` in the delivery specification.
- **Character voice references:** bind audio to the character and validate `reference_roles`, identity and negative controls. Audio stays outside the image picker.
- **Video projects:** an older incomplete work directory may need rebuilding from the first stage; an old PASS is not a new result. Dub clones the original speaker's voice and requires confirmed audio rights and speaker consent before adding `--confirm-voice-rights`, including to older resume commands. Without libass, deliver an external SRT.

## Further reading

- [Writing fiction with DeepSeek](https://zenstory.ai/dsh/deepseek-novel-writing): choose the writing folder, configure the host's model, then specify genre, viewpoint and this turn's stopping point.
- [Import and continue](https://zenstory.ai/oh-story/import-and-continue): distinguish finished chapters from unfinished fragments, settings to preserve, and the next passage's bounds.
- [Short-drama character consistency](https://zenstory.ai/drama-skills/character-consistency): separate identity, look and per-shot state.
- [Meaningful game choices](https://zenstory.ai/novel-to-game/meaningful-choices): connect action costs, visible changes and later consequences.
- [Original sound versus narration](https://zenstory.ai/video-recap/original-audio-and-narration): identify essential dialogue, picture evidence and gaps that need explanation.
- [Writing-environment comparison](https://zenstory.ai/compare/writing-workflows): when plain chat, the DSH plugin or the hosted workbench fits.
- [Architecture](docs/ARCHITECTURE.md): what DSH owns, what the plugin owns, and the protocol boundary of each workbench.
- [Fork-only capabilities](docs/FORK-FEATURES.md): boundaries of search, history, tasks, backups, foreshadows, bookshelf, vault, ComfyUI and the preset.
- [Validation](docs/VALIDATION.md): what each test layer covers and which evidence stays out of Pull Request CI.

## Contributing and support

- **GitHub Issues**: [bugs, output-quality cases, feature requests](https://github.com/zuiyi233/dsh-miaowu/issues/new/choose); include the plugin version, DSH version and reproduction steps.
- Read [CONTRIBUTING.md](CONTRIBUTING.md) before changing code: `pnpm verify` is the quality gate for every Pull Request, and `pnpm test:dsh` packages the plugin and runs it inside an isolated official DSH Web.

## Acknowledgements

- [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness): the native plugin runtime, agents, sessions, permission approvals and Web workbench foundation.
- [LINUX DO](https://linux.do/): thanks to the community for discussion, feedback and open-source support.

[Changelog](CHANGELOG.md) · [Contributing](CONTRIBUTING.md) · [Architecture](docs/ARCHITECTURE.md) · [Security policy](SECURITY.md)

## Part of ZenStory AI

Upstream Oh Story DSH is maintained by [ZenStory AI](https://zenstory.ai) — open-source, agent-native tools for creating, adapting and producing stories (GitHub org: [zenstory-ai](https://github.com/zenstory-ai)). This repository, `dsh-miaowu`, is its authorized fork and is released independently by its maintainer. Sibling projects and the fork:

| Project | What it does |
| --- | --- |
| [oh-story-claudecode](https://github.com/zenstory-ai/oh-story-claudecode) | Web-fiction writing skill pack: chart scanning, deconstruction, drafting, de-AI-flavor, covers |
| [drama-skills](https://github.com/zenstory-ai/drama-skills) | AI short-drama / motion-comic suite: scripts, assets, storyboards, image & video prompts, review |
| [novel-to-game](https://github.com/zenstory-ai/novel-to-game) | Agent skills for source-grounded novel adaptation, target-runtime builds, and evidence-based QA |
| [video-recap-skills](https://github.com/zenstory-ai/video-recap-skills) | Create Chinese-narration recaps from supported video files, with optional editable JianYing/CapCut draft export |
| [oh-story-dsh](https://github.com/zenstory-ai/oh-story-dsh) | Upstream project: community DeepSeek Harness plugin with novel, short-drama, game and video-recap workbenches |
| [dsh-miaowu](https://github.com/zuiyi233/dsh-miaowu) | This repository: the authorized fork of `oh-story-dsh`, keeping the four workbenches and adding fork-only capabilities |
| [zenstory](https://github.com/zenstory-ai/zenstory) | Chat-to-create AI novel-writing workbench ([app.zenstory.ai](https://app.zenstory.ai)) |

<sub>This project is an independent open-source community plugin with no affiliation, partnership or endorsement from DeepSeek; DeepSeek Harness names and marks belong to their respective owners.</sub>
