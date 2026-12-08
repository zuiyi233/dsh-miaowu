# Fork 专有能力与边界

本文件说明 `dsh-miaowu` 相对上游 [`oh-story-dsh`](https://github.com/zenstory-ai/oh-story-dsh) 多出来的能力、各自落在哪一层，以及哪些限制是设计的一部分。当前源码对应 `@dsh-miaowu/dsh` 0.1.19；安装与版本说明见 [README](../README.md)。

上游负责四个创作工作台（小说、短剧、游戏、视频解说）以及随包的 Oh Story、Drama Skills、NovelToGame、video-recap-skills。本仓库保留这些内容，只在其上追加下列能力。

## 状态与所有权

- 检索、历史、任务、备份、伏笔、书架与保险库等 fork 状态默认写在当前工作区的 `.oh-story/` 目录下，按功能分为 `index/`、`history/`、`tasks/`、`backup/`、`vault/` 等子目录或 `shelf.json`、`foreshadows.json` 等单文件。没有 SQLite、没有 zip 依赖、没有第二套数据库。
- 不启动第二套 Agent 运行时、会话传输、Dashboard 或 SSE 服务。工作台 UI 只投影文件与插件状态；唯一的定期重列是下文约 4 秒的文件树刷新。
- DSH 仍然拥有会话持久化、模型与 Provider、Preset、权限与审批、workspace roots、runs 与 Session Log。除用户显式运行预设安装脚本外，本插件不写 `~/.dsh` 宿主状态；`喵呜小说工坊` 预设的写出目标只有 `~/.dsh/.agent-presets/dsh-miaowu/`（见下文）。
- `.oh-story/` 是否纳入你的版本控制由你决定；插件不会改写项目的 `.gitignore`。

## 能力一览

| 能力 | 形态 | 默认状态 | 状态位置 / 入口 |
| --- | --- | --- | --- |
| 全文检索（CJK + 拼音） | 小说 / 短剧工作台面板 | 随插件可用 | `.oh-story/index/`；`/oh-story/search` |
| 版本历史 / 回滚 / 审计 / 行级批注 | 小说 / 短剧编辑器面板 | 随插件可用 | `.oh-story/history/`、`audit.jsonl`、`annotations.json` |
| 候选暂存 | 小说 / 短剧面板 + `oh_story_task stage_candidate` | 随插件可用 | `.oh-story/tasks/candidates.json` |
| run / checkpoint / resume | 小说 / 短剧面板 + `oh_story_task checkpoint_run` | 随插件可用 | `.oh-story/tasks/runs.json` |
| 备份三件套 | 小说 / 短剧面板 + `/oh-story/backup/*` | 随插件可用 | `.oh-story/backup/` |
| 伏笔闭环 | 小说工作台面板 | 随插件可用 | `.oh-story/foreshadows.json`、`foreshadows-snooze.json` |
| 书架 | 小说 / 短剧工作台面板 | 随插件可用 | `.oh-story/shelf.json` |
| 可选凭据保险库 | HTTP 路由 + 小说/短剧工作台「保险库」面板 | **默认关闭** | `.oh-story/vault/`；需 `DSH_MIAOWU_VAULT_ENABLED=1` |
| 自诊断 | 小说 / 短剧工作台「自诊断」面板 + `/oh-story/diagnostics` | 随插件可用 | 六组只读检查、支持包、显式修复；状态盘点见 `.oh-story/` |
| 连续性驾驶舱 | 小说 / 短剧工作台「驾驶舱」面板 + `/oh-story/continuity` | 随插件可用 | 今天视图、P0/P1/P2 风险、显式快照、可复制交接清单与导入校验（manifest + SHA-256）、回滚 / 候选应用前自动创建创作树快照 |
| 书库总览 | 小说 / 短剧工作台「书库总览」面板 + `/oh-story/fleet` | 随插件可用；无宿主注册表时需 `OH_STORY_FLEET_ROOTS` | 只读跨工作区汇总，进程内 SWR 缓存，不落盘 |
| 章节一致性检查 | 小说工作台「一致性」面板 + `/oh-story/consistency` | 随插件可用 | 当前书 `设定/`、`追踪/_tracking-state.json`；忽略项写 `.oh-story/consistency-snooze.json` |
| 有声剧（N4-D） | 小说工作台「有声剧」面板 + `/oh-story/audiobook/*` | 需 TTS 服务；混音/字幕/M4B/发布包/波形需 ffmpeg/ffprobe；外部素材生成需 ComfyUI 配置 | `有声剧/` 项目、脚本、音频、`素材/`、`封面/`、`字幕/`、`发布/`；`.oh-story/audiobook/` 缓存、时长、波形、任务、审计与导出临时目录；旁白 + 多角色、逐段指派、cue 时间轴、响度归一、M4B 与发布清单、整书批量、显式续跑、审计、孤儿治理、时长质检与波形 |
| `worldbuilding` / `publishing` / `finalize` | 三个自有 Skills | 随插件可用 | 通过 Skills 目录发现，`/worldbuilding` 等入口 |
| 对标选书（`benchmark`） | 自有 Skill + 确定性推荐脚本 + 工作台「对标」只读面板 | 随插件可用 | 只读 `拆文库/` 元数据，产物写 `.oh-story/benchmark/`：候选体检、1 主 + ≤2 副推荐（题材分与副对标互补优先用模型写的 `语义评估.json`，缺失时才退回关键词/结构预筛并在卡片标注）、基准卡（借什么/禁什么）；工作台「对标」面板只读展示推荐与基准卡；`benchmark-profile.json` 可调权重与门槛，`pnpm test:benchmark` 覆盖 |
| 拆文运营（`analysis-ops`） | 自有 Skill + 四个确定性脚本 + 模型质量分 | 随插件可用 | 补拆排期/任务包/执行账本、拆文质量分（结构 + 模型 60/40，标 `scoreSource`）、题材-结构图谱、选题机会图谱（模型缺口 + 数据合并，并进入基准卡/任务包）；产物写 `.oh-story/analysis-plan/`、`analysis-quality/`、`market-map/` |
| 写作运营（`writing-ops`） | 自有 Skill + 四个脚本 | 随插件可用 | 细纲七字段蓝图草案与校验、单章文风校准、节奏检查；不改正文、不替作者拍板 |
| 创作总览 / 章节收尾链 | 服务 `creative-index` + `chapter-pipeline` + 工作台「创作总览」 | 随插件可用 | 汇总每本书的阶段/质量/对标/追踪/待审，并按 basis 标出过期的对标卡；正文保存后生成五步收尾链，工具提交与追踪写入推进状态 |
| 写作上下文包 | 工具 `oh_story_chapter_context` | 随插件可用 | 按书 + 章号组装蓝图段落、上一章结尾、到期伏笔、基准参数与未关闭语义 findings；只读 |
| 写后自动记录 + 伏笔语义核对 | 插件服务 `auto-review` + 工具 `oh_story_foreshadow_review` | 随插件可用 | 保存后记录字数/段长/对话比与一致性摘要；伏笔候选由模型语义判断提交（逐字证据校验），写 `.oh-story/auto-review/`；不改 `foreshadows.json`、不回滚正文 |
| 设定台账 | 工作台「设定台账」面板 + `/oh-story/state-ledger` + 工具 `oh_story_state` | 随插件可用 | 角色/地点/势力/规则/时间线的规范 ID、状态、别名、章节范围与逐字证据；证据带上下文锚点，改名/改稿后自动重定位或标失效；模型提交、作者停用/恢复；写 `.oh-story/state/{book}.json`，不改 `设定/` |
| 关联体检 | 工作台「关联体检」面板 + `/oh-story/relation-triage` | 随插件可用 | 只读汇总待处理/复发 finding、失效证据、逾期伏笔与线索、过期对标、悬空候选、未闭环收尾链，按“严重度 × 逾期”排序；底部给 finding 漏斗、线索按期关闭率与候选应用度量；本地记录上次查看时间做变化摘要 |
| 线索台账 | 工作台「线索台账」面板 + `/oh-story/threads` + 工具 `oh_story_threads` | 随插件可用 | 跨章悬念/情感/信息/承诺；模型提交带逐字证据，写 `.oh-story/threads.json`；证据同样带上下文锚点，改稿后重定位；伏笔以只读投影并入，不复制第二份事实；作者可关闭模型登记的线索 |
| 本章关联 | 工作台「本章关联」面板 + `/oh-story/chapter-relations` + 工具 `oh_story_chapter_context` | 随插件可用 | 同一份只读上下文包：本章蓝图、上一章结尾、到期/未回收伏笔、未关闭审阅、基准参数与 `设定/` 文件；面板按组展示并跳到证据行，工具把同一内容喂给模型 |
| 语义审阅（一致性/蓝图） | 工具 `oh_story_semantic_review` + 工作台「语义审阅」面板 | 随插件可用 | 模型按语义提交带逐字证据的 findings；规则结果并列展示；finding 按「类别 + 逐字证据」形成生命周期档案（待处理/待验证/已修复/复发/已忽略，跨次提交合并、候选应用回写），证据锚点带上下文哈希，改稿后自动重定位或标失效，面板可定位证据行、忽略/恢复或登记待改（`stage_fix` 带补丁正文时可直接应用）；写 `.oh-story/semantic-review/`，不改目标文件 |
| 融合前置（`fusion`） | 自有 Skill + 确定性对照脚本 | 随插件可用 | 只读 `拆文库/` 与 `.oh-story/analysis/*.json`，产物写 `融合/{slug}/`：冲突清单、人物/设定/剧情三张对照表、决策记录、`_progress.md`；脚本 `fusion_compare.mjs` 零模型调用、`pnpm test:fusion` 覆盖 |
| ComfyUI 本地接入 | 短剧生产适配器 + `oh_story_comfyui` 工具 | 需外部配置 | 本机或局域网 ComfyUI 服务 + API-format 工作流；有声剧的外部素材生成复用同一工具（`ComfyUiMusicProvider`），未配置时素材生成路由返回 503 |
| 喵呜小说工坊 | DSH Agent 预设 | 需手动安装 | 源码 checkout 运行 `pnpm --filter @dsh-miaowu/dsh preset:install` |
| 文件树运行中自动刷新 | 工作台行为 | 随插件可用 | 会话运行期间约每 4 秒安静重列 |
| 布局持久化 | 工作台行为 | 随插件可用 | 浏览器存储：布局按会话、开合按工作区 |

## 自诊断与状态版本

- 工作台「自诊断」面板调用 `/oh-story/diagnostics`，按宿主、运行时、工作区、数据、凭据、集成六组给出通过 / 注意 / 失败 / 未知，并用 P0（完全不可用）、P1（核心能力受损）、P2（提示）分级。报告只读，不写会话、`workspace.json` 或 `~/.dsh`。
- 支持包必须显式确认后才导出，默认深度脱敏：只含版本、运行时、顶层结构、状态盘点和诊断结论，不含文件内容、密钥字节、会话载荷或绝对路径。宿主没有官方日志读取接口，因此 `logSummary.available` 为 `false`，不伪造日志摘要。
- 显式修复只有三类：重建检索索引、重新做全量备份、检查过期锁。锁清理在已安装的 DSH 文件系统接口没有删除能力时只报告、不代删；状态迁移另有独立的计划 / 应用 / 回滚接口，应用前先写备份。
- 启动预检只读插件与宿主清单：宿主版本未知、超出 `engines.dsh` 或 Node 低于 24 时发出明确告警，不阻断加载，也不静默降级。
- `.oh-story` 的可变 JSON 文档（书架、伏笔抑制、拆书 sidecar、批注等）写入 `schemaVersion: 1`；历史 / 审计 JSONL、任务顶层数组、检索索引、锁和备份快照保持原格式，按兼容规则读取，不参与 v1 自动迁移。迁移必须显式确认，先备份再写入，可按备份清单回滚。

## 连续性驾驶舱

- 「驾驶舱」面板调用 `GET /oh-story/continuity`，把书架、伏笔与 snooze、run / 候选、最近审计保存、备份新鲜度、历史文件、状态盘点异常、章节文件与 `追踪/_tracking-state.json` 聚合成「今天」视图：下一章、到期伏笔、暂停 / 失败 run、待确认候选、最近保存与最近备份。只读、无模型调用、不写 `~/.dsh` 或会话。
- 确定性风险规则按 P0/P1/P2 分级：状态损坏或密钥库只有密文没有主密钥、schema 比插件新、多本书缺少或写坏 `.active-book`、追踪状态无法解析、失败 / 暂停的 run、待确认候选、到期伏笔、从未备份或超过 7 天未备份、追踪落后最新章节、最新章节没有历史快照、检索索引未建立、拆书 sidecar 缺失、回收站即将到期。每条风险在有文件可指向时给出可打开的相对路径，并附下一步；`正文/书名/` 与 `书名/正文/` 两种布局的候选会统一判定，多书一律不静默挑第一本。用户可编辑状态里出现的绝对路径 / `..` 会被过滤，不进入面板。
- `POST /oh-story/continuity/snapshot` 是面板唯一写入动作，必须 `confirm: true`，只写 `.oh-story/backup/`：按当前书根补收 `书名/正文/` 布局，包含 `.oh-story` 状态、不含 vault 主密钥；超过单文件上限或达到 2000 文件截断时拒绝写入。`GET /oh-story/continuity/handoff` 生成项目交接清单（文本资产 + 选定 `.oh-story` 状态 + 排序后的 SHA-256 校验和），不可读 / 超限的状态文件列入 `skipped`，达到 2000 个文件上限时拒绝而不是静默截断；`POST /oh-story/continuity/handoff/verify` 导入该清单后逐文件复算 SHA-256 并复算 checksum，只读不写。多书歧义时快照与交接都返回 409，要求先写 `.active-book`。面板可复制清单、选择清单文件校验。
- 历史回滚与候选应用是整文件覆盖：落盘前宿主写前钩子会按当前书自动创建一份创作树快照（10 分钟节流、并发共享、失败即 500 阻断），不重收 `.oh-story` 以避免历史 JSONL 增长导致必然失败；`.oh-story` 状态仍由手动整体快照保护。备份摘要按文件版本增量缓存，新增备份只解析新文件。
- P2-A 结构评测骨架见 [EVALUATION.md](EVALUATION.md)：固定语料 + 确定性 rubric + 双版本对比 + badcase 清单，**不调用模型、不是发布门禁**。P2-B 原始原语基准见 [PERFORMANCE.md](PERFORMANCE.md)，明确不是插件级 UI SLO。可选的 `pnpm eval:model` 在此之上做真实 provider 结构评测：默认 dry-run，必须 `--run --confirm` 才联网付费，预算、实际 usage、密钥脱敏与独立报告见 EVALUATION.md 第 13 节；它同样不是发布门禁。

## 书库总览

- 「书库总览」面板调用 `GET /oh-story/fleet`，跨 DSH 工作区汇总书架作品数、章节数、最近备份与备份年龄、活动 / 暂停 run、待确认候选、检索索引与追踪状态，并给出 P1/P2 风险。只读、不调模型、不写任何工作区、`workspace.json` 或 `~/.dsh`。
- 工作区来源优先宿主 `workspaceRegistry`。该服务不在插件的 `inject` 列表里，因此通过 `Context.get("workspaceRegistry")` 读取；宿主没有提供注册表（或未安装工作区插件）时按“未提供”处理，可用 `OH_STORY_FLEET_ROOTS` 指定以系统路径分隔符分隔的绝对根目录。两条路都没有时返回 `supported: false` 和可读原因，不报 500。
- 扫描直接用 Node `fs/promises`（跨工作区本来就要越过单工作区沙箱），但每个根都先 `realpath`，元数据必须仍在根内，符号链接与越界文件按不可读跳过；单工作区 2 秒、总计 20 秒、并发 4、最多 100 个工作区，超时或不可读进入 `skipped`，不影响其他工作区。章节统计覆盖 `正文/*.md`、`正文/<书名|卷>/*.md` 与 `<书名>/正文/*.md`；无书架时只有真正含章节的书目计入作品数。追踪只在排序前 20 本书内探测，达到预算未命中时标记 `tracking-unprobed`，不把未探测说成缺失。
- 结果只放进程内 10 分钟 SWR 缓存；`POST /oh-story/fleet/refresh` 30 秒内只返回 `stale: true` 的旧缓存。响应只含标题或 basename，绝不含绝对路径，也不把缓存持久化到磁盘。

## 章节一致性检查

- 「一致性」面板调用 `GET /oh-story/consistency`，解析**当前书自己的** `设定/` 文档与 `追踪/_tracking-state.json`，对选定章节跑确定性规则。拆文库 sidecar 描述的是别的参考书，不会被当作当前书的世界观；`书名/正文/` 布局缺少自己的追踪时也不会回退读取工作区根的另一本书追踪。
- 规则集 v2 在 v1 三类确定性规则上追加台账驱动的五类（角色状态/位置、关系冲突、事件时间线、别名冲突）；v1 三类：别名同时映射多个实体或撞另一个 canonical 名（P2）；追踪里的角色位置与本章明确的移动/身处句冲突（P2，回忆、梦境、计划与明确的离开/前往会被抑制）；回看更早章节时发现追踪记录在该章之后才揭示的事实已提前出现（P1）。追踪 schema 要求已揭示事件的 `reveal_chapter` 不晚于已提交章，所以这条规则只用于回看旧章节，不会对当前写作章生效。提前揭示要求最长公共片段覆盖事实足够比例（12 字以内要求全长，更长至少 60%），避免共享场景前缀造成假阳性。每条问题带工作区相对路径、1-based 行号与 160 字以内证据，面板可跳转原文。
- 关系冲突（`relation-conflict`）有意不实现：设定里的关系多是表格或自然语言，反向关系（师徒/父子/敌对）缺少可靠的“相反关系”判定，强行做只会制造假阳性。
- `GET` 零写入；设定缺失、追踪损坏或章节不可读降级为空报告加 `skipped`，不返回 500。书发现支持根级 `正文/`、`正文/<书名>` 与 `书名/正文/`，空 `正文/` 不再造成多书 409。忽略单条问题用 `POST /oh-story/consistency/snooze`，必须 `confirm: true`，用版本 CAS 与 sandbox policy 只写 `.oh-story/consistency-snooze.json`（schemaVersion 1，最多 2000 条），并发冲突返回 409，写失败不回传绝对路径。章节上限 2000、设定文件上限 500、每条规则最多 20 条问题。

## 状态台账与收尾门禁

- 「设定台账」面板与 `/oh-story/state-ledger*` 路由把每本书的结构化状态放在 `.oh-story/state/{book}.json`（schemaVersion 1）：实体（角色/地点/势力/规则/物品/概念）、关系、规则、事件各有稳定 id 与逐字证据。`oh_story_state` 的 `prepare` 读一章正文与现有台账给出候选，`submit` 校验每条 quote 逐字存在、关系端点与事件参与者存在后增量写入；没有 delete，实体废弃只改 `status`。证据复用证据锚点，读取时重定位，失效标 stale。
- 一致性规则集升到 v2，新增台账规则：已死亡/失踪/封印角色仍行动或说话（P1）、同一章内角色被登记在两个地点（P2）、同一对实体登记冲突关系（P2）、事件发生在角色死亡之后（P2）、同一别名指向多个实体（P2）；台账证据先走锚点解析，finding 按 id 去重，仍用 `.oh-story/consistency-snooze.json` 忽略。`rule-violation` 不靠关键词硬判：active 规则会随语义审阅 prepare 一起交给模型逐条判断。
- 收尾门禁 `oh_story_chapter_gate` / `GET /oh-story/chapter-gate` 只读判定本章能否标完成：P1 open/regressed、P1 证据 stale、tracking 缺失或落后、章节缺失为 `block`；语义审阅缺失、P2/P3、到期/逾期伏笔、对标过期、作者覆盖为 `warn`。`POST /oh-story/chapter-gate/override` 必须 `confirm: true` 且带原因，写 `.oh-story/gates/overrides.jsonl` 后只把 block 降为 warn，不静默放行。创作索引每本书带 `gateStatus`/`gateReasons`；每次写正文后的提醒附带即时门禁结果与原因（不阻断保存），本章关联面板显示原因、历史覆盖记录并可填写新覆盖。EPUB 导出支持可选 PNG/JPEG 封面（固定为 `OEBPS/images/cover.png|jpg`）。
- 台账草案审批：`oh_story_state` 的 `draft` / `draft_load` / `draft_apply` / `draft_reject` 与 `/oh-story/state-ledger/draft*`；草案只写 `.oh-story/state/drafts/{book}.json`，apply 前逐条重验 quote，作者可拒绝。台账每次写入前快照到 `.oh-story/state/history/{book}/{timestamp}.json`，`GET /oh-story/state-ledger/history` 列表、`POST /oh-story/state-ledger/rollback` 回滚，均要求 sandbox policy 且不覆盖证据。
- 全书门禁：`GET /oh-story/chapter-gate/book?book=` 与 `oh_story_chapter_gate`（省略 chapter）一次扫 `{book}/正文` 最多 500 章，返回逐章 pass/warn/block 与计数；面板「全书门禁」按阻止优先排序。
- 结构化例外：`.oh-story/consistency-exceptions.json` 按 `book + entityId` 登记，`GET/POST /oh-story/consistency/exceptions`；登记后该实体整条跳过台账规则，仍保留证据与审计，`confirm: true` 才写。
- 交付成品化：`delivery_export` 接受 `metadata`（title/author/description/language）、`fromChapter`/`toChapter` 与 `volume`，写入 EPUB OPF、DOCX core、TXT 头；章节范围过滤在导出前完成。
- 跨书总览：`GET /oh-story/state-ledger/cross-book` 只读汇总工作区各书台账，列出跨书同名实体与状态冲突；不合并系列、不写文件。
- 留存体检：`oh_story_retention` 与 `GET /oh-story/retention?book=` 用确定性启发式给每章开篇钩子、对白密度、段落长度、结尾钩子、篇幅打分并排序，标注「不代表真实读者留存」。
- 全书编舞：`oh_story_book_plan` 与 `GET /oh-story/book-plan?book=` 把全书门禁、到期伏笔、待关闭线索编译成逐章任务链，标出完成/待办/阻止；`GET /oh-story/book-plan/impact?book=&chapter=` 估算改动影响的下游章节；`POST /oh-story/book-plan/export` 必须 `confirm: true`，只写 `.oh-story/book-plan/{book}.md`，不自动改正文。工作台「全书编舞」面板展示逐章任务、下游影响并导出任务链。
- 稿件分支：`oh_story_prose_branch` 与 `/oh-story/revisions*` 提供章节目录级分支。`create` 记录当前章节目录哈希基线，`commit` 只把章节改动写进分支，`preview` 做 base/main/branch 三方检查（主稿未动则快进，双方都动则冲突），`apply` 必须 `confirm: true` 且每个冲突显式选 `branch`/`main`，应用前重读主稿拒绝覆盖；分支记录写 `.oh-story/revisions/{book}/`，不碰正文直到 apply。工作台「稿件分支」面板可建分支、预览、逐冲突选择、合并或放弃。
- 审阅管线：`oh_story_review_pipeline` 与 `GET /oh-story/review-pipeline?book=&chapter=` 把确定性规则 findings 与未关闭语义 findings 合成一条队列，按等级、证据锚点置信度、复发次数和作者反馈排序；`POST /oh-story/review-pipeline/feedback` 必须 `confirm: true`，按签名把 `false-positive` / `wont-fix` / `style` / `deferred` 记到 `.oh-story/review-feedback.json`，只降权不删除审阅记录。工作台「审阅管线」面板可逐条登记反馈并即时重排。

## 有声剧（N4-D）

- 入口是小说工作台的「有声剧」面板与 `/oh-story/audiobook/*` 路由。N4-A 先做单章单旁白的纵向切片；N4-B 在其上加入多角色：`cast` 恰好一个旁白加若干角色（id 唯一、保留值 `unknown` 不可用），项目保存/加载恢复音色映射；旁白片段固定旁白音色，对白按 `speakerId` 查角色；N4-C 把一章/一本书做成完整成品：素材与授权、cue 时间轴、混音响度、字幕、M4B 章节与封面、发布包与清单；N4-D 补上整书批量、显式续跑、请求审计、孤儿治理、时长质检与波形预览。
- TTS 走 OpenAI-compatible 语音端点，每次只发送 `model` / `input` / `voice` / `response_format` / `speed` 五个标准字段。端点与模型在创建项目时确定：请求体优先，缺省回退 `OH_STORY_TTS_BASE_URL` 与 `OH_STORY_TTS_MODEL`（没有内置默认值，两处都缺时创建返回 400）；端点只接受 https 或回环 http，拒绝内嵌凭证、query 与 hash。`OH_STORY_TTS_API_KEY` 只从宿主环境读取，生成音频时必需；请求体里出现密钥字段直接 400，密钥永不落盘。
- 缓存按内容寻址：`.oh-story/audiobook/cache/<sha256>/{audio.mp3|wav,meta.json}`，键只取端点（去尾斜杠）、模型、音色、语速、格式与文本，不含密钥、时间戳或本机路径；同段重跑命中缓存时不发 TTS 请求，`meta.json` 只记录请求参数、字节数、字符数、文本哈希与创建时间。N4-B 起每段按解析出的角色音色组键，改一段指派或改单个角色音色只失效相关段，其余段继续命中。章节任务进度在 `.oh-story/audiobook/jobs/`，每段结束后用 CAS 持久化，暂停或失败重跑不会重复累计已完成段。
- 说话人指派：`GET /oh-story/audiobook/script` 只读返回单章脚本，`PUT` 按 `segmentId` 打补丁并用客户端 `baseVersion` 做 CAS，写入后按设计文档重算片段 id；`unknown` 表示清空，角色必须存在于当前 cast，旁白段只能保持旁白。重新解析（`confirm: true` 覆盖）按 `(kind, text, sourceStart)` 保留文本未变片段的指派，响应返回 `preserved` / `dropped` 计数，不让手工指派被静默清空。工作台新增角色编辑器与「分段」指派面板。
- 导出需要宿主机上的 `ffmpeg` 与 `ffprobe`：预检逐项报告是否就绪；导出把缓存片段用 concat 拼接、以 libmp3lame 编码为 192 kbps MP3，再用 ffprobe 校验时长。ffmpeg/ffprobe 缺失时导出返回明确 503，不写半成品。
- 付费调用一律显式确认：启动任务、恢复任务与导出 MP3 都要求 `confirm: true`；面板「生成」先发一次 `dryRun` 取预估，再在确认框里列出预估费用、请求数、缓存命中与段数，用户确认后才真正建任务。恢复走显式 `POST /jobs/<id>/run`，排队、暂停与失败的任务都可以在章节行手动恢复；同一项目+章节同时只允许一个活动任务，新建与恢复都会拦。新建/恢复/导出前还会重算正文 sha256，正文在解析后改过则返回 409「源文件已变化，请重新解析」。未指派、或指向已删除角色的对白会在章节摘要显示计数，并让 `dryRun`、新建、恢复与导出返回 409，阻止整章完成；不做「回退旁白」的静默降级。
- 素材与授权：面板扫描 `素材/音乐` 与 `素材/音效`，授权落在书目录内的 `素材/授权.json`（CAS 读写，带 `baseVersion`；越界路径 403，密钥字段 400）。只有登记为已授权的素材才能挂到 cue，`assertCuesAuthorized` 在导出前再查一次，未授权直接拒绝。cue 与素材路径统一为**工作区相对**（`有声剧/<书>/素材/...`），与其余有声剧路径同一口径，不是设计文档示例里的书内相对。
- 外部素材生成：`POST /oh-story/audiobook/assets/generate` 走 `LocalAssetProvider` 与 `ComfyUiMusicProvider`，后者复用已有的 `oh_story_comfyui` 工具（不复制 Python 启动逻辑），生成回执（provider、model、receipt id、生成时间）写回 `素材/授权.json`。生成前必须 `confirm: true`，`preview: true` 零写入；ComfyUI 未配置工作流返回 503；provider 返回目录外的文件返回 403 且不写授权；授权保存失败（如 412 冲突）时回滚本次生成的文件。面板只显示文件名与授权状态，不显示密钥与绝对路径。
- 时间轴与混音：`buildTimeline` 按脚本顺序排段，段间固定插入 `DEFAULT_PAUSE_MS = 120` 毫秒静音；`cueWindow` 把 BGM/音效素材按实测时长裁进章节窗口（音效不循环，音乐可循环铺底），`assertCueWindow` 拒绝越界 cue。混音图先 concat 旁白/对白，再与 cue 走 `amix=…:normalize=0`，无 cue 时只过 `anull`；响度用两遍 loudnorm 归一到 −16 LUFS（TP −1.5、LRA 11），第一遍只测量、第二遍带实测值线性归一。
- 时长与字幕：ffprobe 实测的片段/素材时长按内容寻址缓存在 `.oh-story/audiobook/durations/`，缓存音频失效时时长一并重算；字幕由同一份时间轴生成 SRT 与 LRC，碎句贪心合并到每行 42 字上限，单句自身超限才按码点硬切。
- M4B、封面与发布包：M4B 用 ffmetadata 章节表（毫秒时间基，章节起止由实测时长累加）合成，封面以 `attached_pic` 视频流挂在 M4B 上，封面缺失在导出前就 409。发布包是 `有声剧/<书>/发布/` 目录加 `发布清单.json`：逐文件记路径、字节数、sha256 与时长，清单末尾带只由 `path` + `sha256` 复算的 checksum；一次完整导出按 staging（`.oh-story/audiobook/` 临时目录）→ promote → package → 清单最后写 的顺序编排，中途失败会让旧清单失效并清理已复制的发布文件。
- 导出：`POST /oh-story/audiobook/export` 继续兼容旧的单章 MP3 调用，并新增 `formats`（`mp3` / `m4b` / `subtitles` / `package`，package 强制含 SRT+LRC 字幕）与 `preview`（预检：逐条列出未授权素材、缺封面、缺缓存片段、缺 ffmpeg、章节缺失、空脚本等问题与成本预估，零写入、不要求 confirm）。真导出必须 `confirm: true`，预检未就绪时面板禁用导出。
- 整书批量（N4-D）：`POST /oh-story/audiobook/jobs` 接受 `chapters: [...]` 或 `all: true`，一次最多 200 章；`dryRun: true` 返回逐章预估、跳过清单与合计，零写入、零请求。跳过原因是稳定代码：已有活动任务（`active`）、缺脚本（`missing-script`）、脚本损坏/超限/不可读（`script-invalid`）、正文在解析后变化（`stale-source`）、有未指派对白（`unassigned`）、空脚本（`empty-script`）、超过上限（`over-limit`）与并发冲突（`conflict`）。真创建必须 `confirm: true`；`autoResume` 是请求顶层布尔值，作用于本次创建的任务，不是逐章开关。
- 显式续跑（N4-D）：`POST /oh-story/audiobook/recover` 必须 `confirm: true`，可带 `path` 收窄到当前项目、带 `autoResumeOnly: true` 只处理暂停任务。它只扫描 `.oh-story/audiobook/jobs/` 里已落盘的任务，把重启后残留且超过 30 秒宽限的 `running` 改判为 `paused`，再按所属项目的章节顺序**串行**续跑 `autoResume` 的 `queued` / `paused` 任务；续跑前重新校验任务版本/状态，并复用正文新鲜度、说话人指派与单章上限门禁，不满足的进入 `skipped`。它不创建新任务、不注册后台定时器，也不把没有 `autoResume` 的暂停任务偷偷继续计费。面板只在当前项目存在“创建时勾选了 autoResume 的暂停/残留 running 任务”时自动请求一次恢复（这是对创建时显式选择的执行，不跨项目）；排队任务和非 autoResume 任务留给用户手动「恢复」，手动操作前有确认框。
- 请求审计（N4-D）：每次创建、完成、失败、暂停与恢复都追加到 `.oh-story/audiobook/audit.jsonl`，字段只有任务、章节、事件、模型、音色（多音色章节记 `multiple`）、字符数、缓存命中、预估/实际请求与预估成本、时间；不记正文、不记密钥。顶层失败也会补一条 `failed`。`GET /oh-story/audiobook/audit?limit=` 返回最近记录与汇总；汇总的用量按每个任务最新一条快照计算，避免 created+completed 重复累计；`actualRequests` 是真实 HTTP 尝试数（含重试与缓存写入失败），`estimatedCost` 始终是预估。面板显示计数与最近事件表。
- 孤儿治理（N4-D）：`POST /oh-story/audiobook/gc` 默认只预览（`mode: "preview"`），`confirm: true` 时必须回传预览时的 `paths`；服务端只删除“请求路径 ∩ 重新扫描候选”且删除前条件仍成立的项，未预览、切换 `includeJobs` 或条件变化进入 `skipped`，绝不删除未展示的文件。候选仅限缺 `meta.json` 且超过 10 分钟的缓存目录、0 字节的缓存音频、超过 24 小时的导出暂存目录，以及显式 `includeJobs: true` 时超过 30 天的终态任务文件；最多 500 个。每个候选都先做工作区包含检查，再用 `lstat` 拒绝符号链接，目录树内发现链接就整目录跳过；绝不碰 `有声剧/` 用户音频、`素材/授权.json` 或未超龄任务。
- 时长质检与波形（N4-D）：每个片段按「字符数 / 4」估算预期秒数，ffprobe 实测 / 预期比值落在 0.5–1.8 之外只写入任务告警，不改变任务状态，章节摘要显示告警数。`POST /oh-story/audiobook/jobs/<id>/waveform?buckets=` 生成（默认 96、最多 512）：缓存命中零副作用，未命中才探测 ffmpeg 并把缓存音频解码为 8 kHz 单声道 PCM s16le，再取桶峰值；结果按音频缓存键缓存在 `.oh-story/audiobook/waveforms/`。`GET` 只读缓存，缺失返回 404，不探测 ffmpeg、不写文件。ffmpeg 缺失返回 503，解码失败或 PCM 为空明确报错，不返回假波形。
- 明确限制（N4-D 之后）：真实付费 TTS 与真实 ComfyUI 生成仍未运行（测试用本地假 provider），特定 provider 的音色、延迟、价格与时长分布仍未验证；连续两周实盘（G2）未执行。批量上限 200 章是防一次性误建大量付费任务的硬闸，不是推荐批次大小；恢复入口串行续跑，不做多任务并行计费，且是同步请求，超长批次可能让面板等待较久。执行中的任务只用进程内标记判断，两个 DSH 进程共享同一工作区时仍可能互相误判（30 秒宽限只降低概率）；没有跨进程租约。发布清单的逐音色 TTS 回执给出 `segments`（片段数），真实请求数见 `cost.requests`；spec 4.4 的 endpoint/voice 级回执未做。
- 状态归属：项目、脚本与音频、`素材/`、`封面/`、`字幕/`、`发布/` 写在工作区 `有声剧/<书>/`，缓存、时长、波形、任务、审计日志与导出临时目录写在 `.oh-story/audiobook/`；不写 DSH 会话、`workspace.json` 或 `~/.dsh` 状态。

## 上游同步

- `pnpm sync:upstream` 默认 dry-run：读取四套知识资产的固定 pin，与 `--latest` JSON 或 GitHub release 对比，报告 current / behind / ahead / diverged / unavailable 和 DSH 声明范围状态，不写任何文件。
- `pnpm sync:upstream --apply --upstream-root <dir>` 要求工作树干净，调用既有 `assets:sync:*` 与 `assets:check`；`--verify` 再跑 `pnpm verify` 与打包冒烟。它不提交、不推送、不打 tag、不发布，报告写到 OS 临时目录并打印回滚命令。回滚只覆盖已跟踪文件，同步新增的未跟踪文件需按报告中的提示手动清理。

## 检索与编辑

### 全文检索

- 覆盖创作白名单目录（`正文/`、`大纲/`、`设定/`、`追踪/`、`剧集/` 等）、拆文库与 `game-adaptations/`、`video-recaps/` 中的文本产物；只索引 `.md`、`.txt`、`.json`、`.jsonl`，单文件上限 2 MiB，一次检索最多检查 2000 个文件，默认返回 200 条、最多 1000 条。
- 中文按原文匹配，同时提供全拼与首字母两条拼音通道；命中带路径、行号、行内偏移与 `via`（`text` 或 `pinyin`）。
- 查询时按文件版本懒核对索引，结果落 `.oh-story/index/`；面板也提供全量重建。游戏 `build/`、视频 `sources/`、`outputs/` 与重型中间目录不索引。

### 版本历史、回滚、审计、行级批注

- 每个文件保留最近 50 个内容快照（版本、父版本、内容哈希、来源、时间）。回滚要求客户端带上当前磁盘版本，版本不一致返回 412，不覆盖并发修改。
- `audit.jsonl` 记录保存与回滚（路径、版本、来源、时间）；单个坏行会被跳过，不会让整份审计不可读。
- 行级批注绑定原文引用；文件变化后在引用附近重新定位，行号移动标 `moved`，引用消失标 `stale`，批注本身不删除。批注类型为 `note` / `todo` / `review`。

## 任务与数据安全

### 候选暂存与 run / checkpoint / resume

- Agent 用 `oh_story_task stage_candidate` 登记建议，**只登记、不写文件**；候选在「任务与候选」面板由人确认、修订、拒绝或应用，应用时才经文件写入并记录目标路径与版本。
- run 有 `pending/running/awaiting_user/paused/completed/failed/cancelled` 状态与 step 进度；`oh_story_task checkpoint_run` 为长任务落检查点。恢复入口返回最近一个 `paused` 或 `failed` 的 run，并带上它的检查点与已走步骤。
- run / step / candidate 的可用动作由服务端 `availableActions` 随响应下发，与状态机同源；面板不再维护第二张转移表。非法动作仍由路由以 409 拒绝。
- 内置 `novel-chapter`、`drama-batch`、`game-content` 三个 recipe 只是通用底座示例；未命中 recipe 的 run 不会自动生成步骤。任务状态不替代 DSH 自己的运行记录与审批。

### 备份三件套

- `bundle`（作品包）、`snapshot`（快照）、`full`（整体备份，含 `.oh-story/` 状态但排除 `.oh-story/backup/` 自身）。前两者可以指定作品根，省略时收录创作树。
- 备份产物是 JSON 文件，含内容哈希与文件/字节计数；恢复前校验哈希，写入后核对计数。恢复一律落到新的时间戳目录（如 `恢复备份-<时间>`），**不覆盖原项目**；离线下载的 JSON 也走同一流程。
- 媒体文件只跳过、不存字节。备份不含 DSH 会话、模型配置或 DSH Provider 凭据，不能当会话迁移工具使用。保险库目录也在 `.oh-story/` 下，`full` 备份不会主动排除 `.oh-story/vault/`；启用保险库时请把 full 备份当作敏感文件保管。

### 伏笔闭环

- 伏笔有 `planned/planted/resolved/abandoned` 状态、重要度、计划回收章与证据行；可手工登记，也可从拆书结构化 sidecar 只读导入（导入不回写分析结果）。
- 提醒是查询态而不是推送：按当前书/章查询命中时返回可回收项，`snooze` 可按书、章或时间抑制。
- `finalize` Skill 在完结结算前会跑伏笔回收检查，未回收项必须列为阻塞或显式遗留。

### 书架

- 从工作区发现小说、短剧、游戏、视频作品，写入 `.oh-story/shelf.json`。
- 归档只写 `archivedAt`，从默认书架隐藏；删除写 `deletedAt` 与 30 天 `deleteAfter`，进入回收站。恢复、回收站清理与永久移除都**只改书架记录，不删除工作区内容文件**。

### 可选凭据保险库

- AES-256-GCM；主密钥与密文都在工作区 `.oh-story/vault/`，文件权限收紧为仅当前用户。
- **默认关闭**：只有启动 DSH 前设置 `DSH_MIAOWU_VAULT_ENABLED=1` 才启用；未启用时相关路由返回 403 且不落任何文件。开启后提供状态、只列名称、按名读取、写入/更新、删除与原子轮换；小说/短剧工作台「保险库」面板默认只显示名称，明文只在显式「读取」后出现，列表接口不返回任何值。
- 工作台面板只在 `DSH_MIAOWU_VAULT_ENABLED=1` 时提供写入、读取、删除与轮换；关闭时只显示开关说明，不渲染写入控件。
- 不接管 `MIMO_API_KEY`、`FISH_API_KEY`、ComfyUI 或 DSH 的 Provider 凭据；这些仍走环境变量或 DSH 自身配置。保险库是给创作者自管附加密钥用的，不是 DSH 凭据存储的替代品。

## 创作流程

### `worldbuilding` / `publishing` / `finalize`

三个 Skill 都是本仓库自有，随插件打包并注入 DSH 桥接说明：

- `worldbuilding`：先建世界观再开书；按世界观、势力、规则、地理等维度产出条目，落到长篇 `设定/` 结构，供 `story-long-write` 后续消费。已有条目只增量补齐，不覆盖。
- `publishing`：投稿准备、投稿包组装、发行状态跟踪与上架复盘；投稿、登录、发布动作必须由创作者在平台完成，Skill 不模拟登录、不自动代投。组装前后调用 `oh_story_delivery` 做平台格式检查（起点/番茄/七猫/晋江/知乎，逐条 pass|warn|fail）并导出 EPUB 3 / DOCX / TXT 到 `{作品}/发布/`；导出需 `confirm: true`，不覆盖已有文件。
- `finalize`：完结判定、伏笔回收检查、收尾资产盘点、完结结算报告与后记/番外计划；以 `追踪/_tracking-state.json` 为结构化权威，派生视图只读。标完成前必须查 `oh_story_chapter_gate`，block 项处理或由作者显式覆盖。

三者都只使用当前 DSH Preset 可见的工具；需要架构或一致性协助时经 `oh_story_role` 调用上游 Role，不自建子代理运行时。

### ComfyUI 本地接入

- 两个入口：短剧生产的 `comfyui` 适配器（第一版只做图片，视频/音乐/TTS 为后续预留），以及通用工具 `oh_story_comfyui`（小说封面、游戏美术等）。
- 工作流必须是 ComfyUI 的 **API-format** JSON，用 `__PROMPT__`、`__WIDTH__`、`__INPUT_IMAGE__` 等占位符替换参数；未提供必需占位符、未配置工作流、连不上服务都会显式报错，不会静默切换到其他生图通道。
- 地址、工作流与工作流目录优先读环境变量，其次读工作区 `.comfyui/config.json`；超时方面，`oh_story_comfyui` 用工具参数 `timeout_seconds`（默认 600，上限 3600），只有短剧适配器读 `COMFYUI_TIMEOUT_SECONDS`。凭据只读环境变量，永不写入配置或响应。短剧适配器只认环境变量，工作区配置文件只对 `oh_story_comfyui` 与工作台状态生效。

### 喵呜小说工坊预设

- 一个 DSH Agent 预设：标准模式的全量工具面 + 中文小说创作 persona。预设文件在 `packages/dsh-plugin/presets/dsh-miaowu/`。
- 从源码 checkout 执行 `pnpm --filter @dsh-miaowu/dsh preset:install`，只写 `~/.dsh/.agent-presets/dsh-miaowu/`，不碰 `~/.dsh` 下其他文件；卸载用 `preset:remove`。发布用 tarball 不含 `presets/`，因此装预构建包的用户需要源码目录才能安装预设。
- `agent.cordis.yml` 复制自宿主内置 `standard`；宿主升级后需要手动 diff 同步（persona 行除外）。

## 界面行为

### 文件树运行中自动刷新

角色子代理、后台任务与脚本的写入不经过当前会话自己的工具调用，整轮结束前没有事件。会话运行期间，工作台约每 4 秒安静重列一次工作区；页面隐藏或上一次请求仍在进行时跳过，列表未变化时不触发重渲染。它只刷新列表，不改变当前打开文件的未保存草稿。

### 按会话 / 工作区布局持久化

- 三栏、分屏与浮动布局按会话存于浏览器存储的 `oh-story.layout.v1.<sessionId>`，不同会话互不串用；布局设置里的「重置」清空这些键。
- 工作台开合选择按工作区路径记住，优先于「工作区里有没有创作项目」的默认判断；浏览器禁用站点数据时只在当前会话内生效。
- 短剧生产视图（含「素材」「镜头」等 tab）可从编辑器头部「⧉」拖出为浮窗，浮窗内仍可切换 tab 与派发任务；放回后回到编辑器原位，浮窗几何随会话布局持久化。
- 布局、画布视野、选中引用等都属于界面状态，不是创作事实；项目文件仍是唯一权威。

## 明确边界

- 不新增数据库、不写会话持久化、不接管 DSH 的 `workspace.json` 或 `~/.dsh` 状态。
- 不模拟平台登录、不自动投稿或发布，不提供收益承诺。
- 备份、书架、保险库、检索都不改动 DSH 的会话、模型、Preset 或权限；这些仍由 DSH 管理。
- 可选项只有凭据保险库默认关闭；ComfyUI、预设、媒体供应商与三个自有 Skills 都需要显式配置或安装后才生效。
- 当前 npm 渠道尚未发布（`@dsh-miaowu/dsh` 在 registry 返回 404）；源码版本 0.1.19 需按 README 从源码构建，最近发布的 GitHub Release 预构建包是 v0.1.16，不含本文档记录的 0.1.17 / 0.1.18 / 0.1.19 新能力。
