# dsh-miaowu 待开发清单

> 来源：参考项目（DSH-better-sidebar / NarraLume / Scriverse / oh-story-dsh 上游）借鉴分析 + `docs/小说全流程覆盖评估.md` 差距核查
> 基线：dsh-miaowu v0.1.6（oh-story-dsh fork + rebrand，2026-09-04）· 更新日期：2026-11-12 · 复核日期：2026-10-25
> 实施状态：✅ 已完成（2026-09-05，四个 Phase 全部落库，`pnpm verify` 全绿）· ⏳ 部分/简化交付 · ⬜ 未做
> 参考素材：`参考项目/` 目录下各调研文档（已被 git 忽略，仅本机留存）
> **当前执行计划**：见 [ROADMAP-novel-hardening.md](ROADMAP-novel-hardening.md)。顺序：状态台账 → 一致性规则接台账 → 收尾链门禁 → 拆书质量评估 → 交付格式；每批单独 verify 与真机冒烟。

## 2026-12-08 第十批：状态台账（S1）

- **台账 schema**：`.oh-story/state/{book}.json` 记录实体（角色/地点/势力/规则/物品/概念）、关系、规则与时间线事件；稳定 id、别名、状态、章节范围、fields 与逐字证据。
- **证据**：复用 evidence-anchor，提交时校验引用并计算行号/上下文哈希；读取时重定位，失效标 stale。
- **工具**：`oh_story_state` prepare/submit；prepare 汇总当前台账、`设定/` 与 `追踪/` 的规则候选与可选章节原文；submit 校验证据、关系端点与事件参与者。
- **面板**：工作台「设定台账」按类型分组，显示别名、状态、fields、证据与时间线；作者可停用/恢复实体（confirm）。
- **路由**：`GET /oh-story/state-ledger?book=`、`POST /oh-story/state-ledger/entity`。

### 真机验证（2026-12-08）

- 单测覆盖：prepare 候选、逐字证据校验、关系端点校验、实体/关系/规则/事件写入、锚点 moved、停用/恢复。
- 全量 `pnpm verify` 与真实面板冒烟见后续批次统一记录。

## 2026-12-08 第九批：关联体检与闭环度量（3–4/4）

- **关联体检**：新增只读 `/oh-story/relation-triage` 与工作台「关联体检」面板。汇总待处理/复发 finding、证据失效、逾期伏笔、逾期线索、过期对标、悬空候选、未闭环收尾链；严重度由 finding 等级与状态、线索重要度映射，按“严重度 × 逾期天数”排序。
- **变化摘要**：面板用浏览器 localStorage 记上次查看时间，显示“自上次查看以来 N 条新信号”；不写宿主状态、不落工作区文件。
- **闭环度量**：finding 各状态计数、线索未关闭/已关闭与按期关闭率、语义候选待确认/已应用、过期对标数；只读派生，不新增存储。
- **测试**：triage 服务覆盖逾期判定、失效证据、悬空候选与空工作区；面板覆盖严重度筛选、摘要和指标渲染。

### 真机验证（2026-12-08）

- 隔离 `DSH_HOME` 装 0.1.25 tarball、起真实 `dsh web`（0.2.2-rc.5），Playwright 打开「关联体检」：P0 finding、逾期伏笔、逾期线索、悬空候选与「闭环度量」全部出现，切 P1 筛选后逾期伏笔仍在；无 pageerror/console error，截图在 `~/.capy/work/panel-smoke/relation-triage.png`。
- 全量 `pnpm verify`：131 文件 / 1411 用例，bundle 547,849 字节。

## 2026-12-08 第八批：关联韧性（锚点 + 稳定身份，1–2/4）

- **统一证据锚点**：新增 `evidence-anchor.ts`，finding/thread 的逐字引用记录上下文哈希；列表读取时重新定位，状态为 current / moved / stale。章节文件改名时按同目录同章号回退寻找，面板跳到解析后的路径。
- **finding 稳定身份**：fingerprint 从 `level+category+message+evidence` 改为 `category+evidence`（忽略空白差异），换措辞重报同一处不会变成新条目；旧记录按「类别+证据」兼容匹配，命中后升级为新指纹。
- **会话 schema 3**：finding 增加 `anchorHash/anchorPath/anchorStatus`；thread evidence 增加 `anchorHash/status/resolvedPath`；旧记录读取时归一化，不批量迁移文件。
- **小口子**：本章关联纳入 blueprint findings；`overdueReminders` 支持按章号比较“逾期”；候选被拒绝时清掉 finding 的 `candidateId`；创作索引的拆文 basis 改成声明式常量。

### 真机验证（2026-12-08）

- 单测覆盖：换措辞后指纹不变、正文插入后 moved、引用消失后 stale、章节改名后按章号找回、旧指纹迁移、thread 锚点、blueprint finding 进入本章关联、逾期伏笔、候选拒绝清理。
- 全量 `pnpm verify` 结果见提交记录。

## 2026-12-08 第七批：关联功能下半场（问题档案 + 本章关联 + 线索台账，1–3/3）

- **finding 生命周期**：`SemanticReviewFinding` 增加 `status/firstSeenAt/lastSeenAt/occurrences/candidateId/resolvedAt`，schema 升 2；旧记录读取时归一化为 open，不迁移文件。
- **按指纹合并**：提交不再整表覆盖。再次出现保持 open/regressed、累加次数；本次缺席的 open/regressed 升 fixed（待验证），fixed 再缺席升 verified；fixed/verified 重新出现降 regressed；dismissed 跨提交保留。
- **候选回写**：`stage_fix` 登记后把 candidateId 写回 finding；候选应用成功后 `markSemanticFindingApplied` 把 finding 置 fixed，下一次审阅缺席才升 verified。
- **面板**：语义审阅增加「待处理 / 待验证 / 已修复 / 已忽略 / 全部」筛选、状态徽标、复发次数、已登记标记；已忽略项可恢复（新增 `/oh-story/semantic-review/restore`）。
- **计数口径**：创作索引与写作上下文只统计 open/regressed，不再把已修复/已验证算成待办。

- **本章关联面（2/3）**：`buildChapterContext` 在原文之外返回结构化 `items`（kind/title/detail/path/line/fingerprint/status/due）；新增只读路由 `GET /oh-story/chapter-relations?book=&chapter=`；工作台「本章关联」面板按蓝图/上一章/伏笔/审阅/基准/设定分组，每条可跳证据行。工具 `oh_story_chapter_context` 的输出保持不变。
- **线索台账（3/3）**：`.oh-story/threads.json` 记录跨章悬念/情感/信息/承诺，模型用 `oh_story_threads` 的 prepare/submit 提交，每条证据逐字校验并计算行号；伏笔从 `foreshadows.json` 只读投影，不复制状态。面板按类型分组、按状态筛选、跳证据行，作者可关闭模型登记的线索（伏笔请回伏笔面板）。

### 真机验证（2026-12-08）

- 单测覆盖：生命周期（重复提交累加、忽略跨提交保留、open→fixed→verified→regressed、恢复、候选应用回写、旧 schema 归一化）、本章关联（条目分组、蓝图行号、到期伏笔、已修复 finding 不进列表、面板跳转）与线索台账（伏笔只读投影、证据校验、同名更新合并证据、关闭与只读拒绝）。
- **真实面板冒烟**：隔离 `DSH_HOME` 装 0.1.25 tarball、起真实 `dsh web`（0.2.2-rc.5），Playwright 依次打开「本章关联」「线索台账」「语义审阅」：本章关联在第 3 章读到蓝图与「本章回收」伏笔；线索台账同时显示模型线索与伏笔投影；语义审阅读到复发项并切到「待验证」筛选。全程无 pageerror/console error，截图在 `~/.capy/work/panel-smoke/`。
- 全量 `pnpm verify` 结果见提交记录（129 文件 / 1399 用例，bundle 540,262 字节）。

## 2026-12-08 第六批：关联功能收尾（过期标记、选题接入、补丁候选、真实面板冒烟）

- **对标卡过期**：创作索引按与 `benchmark_recommend` 同口径的 `semanticBasis`（六个拆文产物 + 索引章数）比对 `推荐.json` 记录的 basis；不一致时该本对标标 `stale`，总览显示「主对标（过期）」。
- **选题接入 benchmark**：`benchmark_recommend` 读 `.oh-story/market-map/机会图谱.json`，基准卡追加「选题机会/题材饱和度」，`推荐.json` 带 `opportunities`；`benchmark_brief` 任务包追加「选题提示」。
- **可应用补丁候选**：`oh_story_semantic_review` 新增 `op:"stage_fix"`，除 fingerprint 外必须给 `content`（修复后的完整正文），候选 payload 带 content，作者可在任务面板直接应用；面板「登记待改」不带 content 时只作问题记录。
- **真实 dsh web 冒烟**：在隔离 `DSH_HOME` 里 pack + 安装插件、起真实 `dsh web`、Playwright 打开工作台，点击「创作总览」「语义审阅」，两个面板都读到真实数据（总览 6 本书；语义审阅显示「定位第 21 行 / 登记待改 / 忽略」），截图落在 `~/.capy/work/panel-smoke/`。
- **过程中修的真实 bug**：扩展路由段必须与注册名一致，`/oh-story/index` 改成 `/oh-story/creative-index` 才被扩展缝分发，否则客户端收到 `not found`。

### 真机验证（2026-12-08）

- **面板**：`creative-index.png` / `semantic-review.png` 均为真实 `dsh web` 页面；无 pageerror/console error。
- **过期**：未改拆文产物的四本 basis 比对为 fresh；单测覆盖 basis 不一致 → stale。
- **选题**：真机机会图谱的「都市异能 + 规则怪谈」进入推荐 payload 与卡片（单测）；brief 也会带选题提示。
- **补丁**：stage_fix 候选 payload 含完整正文，目标文件未改；工具/服务测试覆盖。
- **测试**：全量 `pnpm verify` 结果见提交记录。

## 2026-12-08 第五批：关联功能（索引、收尾链、写作上下文、失效、审阅转候选、选题机会）

- **创作索引**：`GET /oh-story/index` 与工作台「创作总览」把每本书的拆文阶段、质量分、对标角色、正文/最新章节、追踪、伏笔、语义待审与最近收尾链压成一张只读表；每次请求重建，坏文件跳过。
- **章节收尾链**：正文保存后写 `.oh-story/auto-review/{书}/{章}.pipeline.json`，五步（指标、规则一致性、语义复核、伏笔核对、追踪提交）；`oh_story_semantic_review`/`oh_story_foreshadow_review` 提交与追踪状态写入会推进对应步，总览显示「未收尾 X/Y」。
- **写作上下文包**：`oh_story_chapter_context` 按书 + 章号组装本章蓝图段落、上一章结尾、到期伏笔、基准参数、未关闭语义 findings 与设定文件清单；只读，不写盘。
- **审阅转候选**：`POST /oh-story/semantic-review/task` 把 finding 登记到任务与候选（`semantic-fix`），不直接改目标文件；面板加「登记待改」。
- **失效传播**：`baseline_synthesis` 在 `基准参数.json` 记录 `source.recommendHash`；`benchmark_brief` 发现推荐已变会标 `stale`、stderr 警告并在任务包顶部提示重跑。
- **选题机会图谱**：新增 `analysis-ops/scripts/topic_opportunities.mjs`，模型写 `.oh-story/market-map/机会评估.json`（缺位题材/理由/依据），脚本合并质量分与语义评分，产出 `机会图谱.json/.md`；缺模型文件只汇总、不编缺口。

### 真机验证（2026-12-08，`~/.capy/work/benchmark-e2e`）

- **索引/收尾**：真机索引返回 6 本书、24 章、2 条待审（4 本拆文 + `希灵帝国-补拆` + `新书样本`）；希灵第 2 章收尾链为 metrics/规则/语义/伏笔 done、tracking blocked（样本无追踪状态）。
- **上下文包**：对 `希灵帝国` 第 3 章组装出 1581 字包：上一章结尾、3 条伏笔、基准参数（章长 3222）与 1 条未关闭语义 finding。
- **审阅转候选**：把希灵第 2 章 P2 finding 登记为 `semantic-fix` 候选（id `40eded3b…`），目标文件未改。
- **失效**：改动推荐后 `benchmark_brief` 返回 `stale=true` 并写警告头。
- **选题机会**：四本书的质量/语义数据 + 模型缺口判断合并为 1 条缺口（都市异能 + 规则怪谈）与 1 条饱和度提示。
- **测试**：索引 4、收尾链 3、上下文 2、语义（含转候选）6、选题 2、写作运营 8；全量 `pnpm verify` 见提交记录。
- **限制**：收尾链状态由文件推导，模型不提交时永远 pending；创作总览只汇总，不提供跨书编辑；机会图谱不自动推荐书单。

## 2026-12-08 第四批：统一语义审阅、拆文模型质量分、补拆任务包与语义缓存

- **统一语义审阅层**：新增 `services/semantic-review.ts`、工具 `oh_story_semantic_review`（`prepare`/`submit`、kind=`consistency|blueprint`）、`/oh-story/semantic-review/list|dismiss` 与工作台「语义审阅」面板。模型按语义提交 findings，每条必须带目标文件逐字证据；插件校验证据存在与行号，写 `.oh-story/semantic-review/{kind}/{书目录}/`，不改目标文件、不覆盖规则结果。面板可定位证据行、逐条忽略（`confirm: true`）。
- **触发**：正文写后提醒加入一致性语义复核指令（规则引擎只覆盖别名/位置/提前揭示）；`writing-ops` 要求 `blueprint_check` 通过后再做蓝图语义校验。
- **拆文质量模型分**：`analysis-quality/{书名}.json`（信息密度/可迁移性/可信度 0–100）由模型写；`analysis_quality` 按 0.4/0.35/0.25 合成模型分，与结构分 60/40 合并，输出 `scoreSource`/`modelScore`，模型分 <50 不可当对标；缺文件退回「仅结构」。
- **补拆批次**：`analysis_run plan` 为每本缺口书写 `.oh-story/analysis-plan/任务包/{书名}.md`（缺口、批次估算、执行步骤、验收口径）；`execute` 生成任务包、调 runner、把结果追加到 `执行记录.json`（最多 100 条）。真正拆文仍由模型/子代理按任务包执行。
- **语义评估缓存与扩展**：`scan --json` 输出每本书 `semanticBasis`（拆文产物哈希），`语义评估.json` 可带 `basis`、`framework`、`style`；basis 不一致整条忽略并 warning，framework/style 与结构测量各占 50% 并标 `model+structure`。
- **追踪滞后提醒**：正文写后若 `追踪/_tracking-state.json` 的 `last_committed_chapter` 小于当前章，提醒收尾补提交 Tracking。
- **写前回收提醒**：写后提醒会读伏笔清单的 `plannedPayoffChapter`，把「下一章计划回收」的条目列给模型，写完本章即可为下一章预留呼应。

### 真机验证（2026-12-08，`~/.capy/work/benchmark-e2e`）

- **语义审阅**：`拆文库/希灵帝国/正文/第2章 危险的苏醒.md` 提交 P2「不了解权限体系却触发战略打击」证据落第 21 行；`新书样本/大纲/蓝图草案-填充-第1-2章.md` 提交 P2「爽点依赖系统权限但第1章没交代来源」落第 19 行；`list` 返回 2 条记录，两个目标文件哈希前后一致。
- **拆文质量**：四本书写模型评估后重跑：希灵 94（结构 100 / 模型 84）、我的尤物老婆 94（84）、遮天 91（77）、仙逆 90（75），全部 `scoreSource="model"`；无模型文件的 `希灵帝国-补拆` 显示「仅结构」。
- **补拆**：`analysis_run plan` 对 `希灵帝国-补拆`（stage3 pending）生成 1 份任务包；`execute` 调 runner 退出 0，`执行记录.json` 追加 1 条。
- **测试**：`auto-review` 13、`semantic-review` 5、`semantic-review-tool` 2、`semantic-review-view` 3、`native-hooks` 39、`foreshadow-review-tool` 3、`analysis-ops` 8、`benchmark` 20；全量 `pnpm verify` 见提交记录。
- **限制**：一致性规则引擎仍并列保留；补拆批次的实际模型执行由 Agent 按任务包完成，脚本只负责排期、任务包与验收账本；语义审阅面板的路由/视图已测，未在真实 `dsh web` 里做浏览器冒烟。

## 2026-12-08 第三批：判断归模型（伏笔语义核对 + 题材语义评估）

- **伏笔候选不再靠标题/关键词**：删除 `buildAutoReview` 的标题查找；新增 `oh_story_foreshadow_review`（`prepare` 读待核对清单与正文，`submit` 提交 planted/echoed/absent + 逐字证据）。插件只校验证据确实出现在本章、条目存在，写 `.oh-story/auto-review/{书}/{章}.json` 与 `latest.json`（`foreshadowReview.status="submitted"`），不改 `foreshadows.json`。
- **写后触发**：`tools/post-execute` 在正文保存后发现 `planned/planted` 伏笔时注入语义核对提醒；`story-long-write` / `story-short-write` 的 DSH 覆盖说明写明不得用标题匹配。
- **题材与副对标语义分**：`benchmark_recommend` 读 `.oh-story/benchmark/{slug}/语义评估.json`（模型写 `genre` / `complement` / `rationale` / `confidence`），题材分优先用模型分、副对标排序优先用模型互补分；缺失时才退回关键词/结构预筛，并在 `推荐.json`（`genreSource`/`complementSource`/`semantic`）与 `基准卡.md` 明标。
- **文档**：新增 `docs/语义判断与确定性边界.md`，逐项列明哪些判断归模型、哪些是确定性测量、哪些只剩兜底预筛。
- **验证**：见下方真机结果。

### 真机验证（2026-12-08）

- **伏笔语义提交**：`拆文库/希灵帝国/正文/第1章 梦.md` 用真实 service 走保存 + 提交：F1「三颗巨球」以原文「悬挂于天空的那三个无比巨大的灰色球体」判 planted（第 3 行），F2/F3 判 absent；`latest.json` 从 `pending`（3 条待核对）变 `submitted`。随后第 2 章提交 F2 echoed（原文「调用天顶远程空间打击系统，准备试探性攻击」，第 21 行），`latest.json` 候选更新为 F2；两个章节各自落 `第1章 梦.json`、`第2章 危险的苏醒.json`，`foreshadows.json` 字节前后完全一致。
- **证据校验**：伪造引用「林远掏出一把枪」被拒；空白差异引用能定位到行号；全无效提交抛错且零写入；嵌套书目录（`拆文库/{书}/正文/`）与根级书目录都写对 `.oh-story/auto-review/{书目录}/`。
- **题材语义**：给四本书写真 `语义评估.json` 后重跑：主对标《我的尤物老婆》82 分（模型题材 88，`genreSource="model"`）；《希灵帝国》74 分（题材 62）但互补分 35，未进副对标；副对标《遮天》72（互补 70）、《仙逆》67（互补 55），均标 `complementSource="model"`；卡片顶部注明「题材匹配来自模型语义评估」。
- **命令**：`pnpm test:benchmark` 19/19、`auto-review` 12/12、`foreshadow-review-tool` 3/3、`native-hooks` 38/38，随后全量 `pnpm verify`。

## 2026-12-08 对标选书（benchmark）M1/M2 已交付

- **能力**：新增自有技能 `packages/knowledge/dsh-miaowu/skills/benchmark/`（`/benchmark`，触发「对标选书」「挑对标」「三本书当基准」）。只读 `拆文库/` 元数据（禁读 `原文/`），产物写 `.oh-story/benchmark/{slug}/`：`推荐.json` + `基准卡.md`；`设定/题材定位.md` 的对标登记与 `对标/{书名}/` 复制仍由 story-long-write 做。设计规格见 `docs/superpowers/specs/2026-12-08-benchmark-recommender-design.md`。
- **门槛与打分**：同名书、导入自拆（`.story/work/导入记录.md`）、阶段不足、章数不足、sidecar 过期是硬门槛；题材/平台 30、框架完整度 25、节奏可借性 20、文风可用性 15、规模可比 10；主对标必须文风可用，副对标按结构差异互补（≤2：标签 0.40 / 章节长度曲线 0.35 / 节奏强度 0.15 / 规模 0.10），同质书跳过。
- **结构互补（M2.1）**：副对标差异度由单一标签 Jaccard 升级为结构差异，`推荐.json` 给 `complementParts` 分项，基准卡展开；同质门槛按新尺度校准为 15。
- **定制**：`.oh-story/benchmark-profile.json`（题材、平台、目标章数/章长、爽点间隔、权重、门槛、排除）+ 四档 preset（balanced/style-first/structure-first/velocity）；`--dry-run` 零写入，同输入 `推荐.json` 字节一致。
- **验证**：`pnpm test:benchmark` 15/15（中文路径、BOM/CRLF、坏 `_progress.md`、profile 报错、dry-run、字节一致等）；真机 4 本书全部被 `incomplete` 门槛剔除并输出补拆清单（预期行为）；`pnpm verify` 全绿。

## 2026-12-08 对标面板与真机端到端（3 本 × 12 章样本）

- **M3 面板**：工作台新增只读「对标」页（`/oh-story/benchmark/list` + `benchmark` 客户端特征），列出现有推荐、候选分数/淘汰原因、warnings 与基准卡，可一键打开；服务与视图 8 条测试。
- **结构互补**：副对标差异度升级为结构差异（标签 0.40 / 章节长度曲线 0.35 / 节奏强度 0.15 / 规模 0.10），`推荐.json` 给 `complementParts`，基准卡显示分项；同质门槛校准为 15。
- **真机跑**：在 `~/.capy/work/benchmark-e2e` 用三本真实书各取前 12 章（我的尤物老婆、遮天、仙逆），真实拆到 stage1–6 并过 `validate_long_output.js`（stage1/3/4/5/6 全 PASS）；`recommend` 产出真实 1 主 2 副：主=我的尤物老婆（79，题材 80/框架 74/节奏 73/文风 80/规模 100），副=仙逆（差异 48%）、遮天（差异 44%），基准卡落 `.oh-story/benchmark/新书样本/`；面板服务读回同一份卡（main/secondary/cardText 均正确）。
- **限制**：样本是 12 章、摘要为演示级精简字段；完整 902/993/1002 章的拆解未做，真实选书置信度以样本为准。

## 2026-12-08 第二批完善：写后闭环、蓝图校验、节奏预警与补拆编排

- **一致性自动核对**：`auto-review` 在正文保存后调用 `checkConsistency`，把 findings 摘要写进 `.oh-story/auto-review/{书}/latest.json`；检查失败只留痕，不阻断保存。
- **伏笔候选确认流**：新增 `POST /oh-story/auto-review/confirm`（`confirm: true` + diff 语义），只把候选更新为 `planted`，已 resolved/abandoned 的进 skipped。
- **蓝图校验**：`writing-ops/blueprint_check.mjs` 检查七字段、章号连续、字数目标与爽点间隔，缺口退出码 2。
- **节奏预警**：`writing-ops/rhythm_check.mjs` 对比章长中位、偏短章、卷章数，偏差退出码 2。
- **补拆编排**：`analysis-ops/analysis_run.mjs` 的 `plan` 生成批次命令、`execute` 调真实 `manage_analysis_run.js plan --intent continue`（不生成摘要）。

### 真机验证（2026-12-08，`~/.capy/work/benchmark-e2e`）

- **样本**：4 本真实书各 12 章（`我的尤物老婆`/`遮天`/`仙逆`/`希灵帝国`），`希灵帝国` 由子代理产出 stage1–6 共 40 文件，`validate_long_output` 对 stage1/3/5/6 与 full 全 PASS、`direct_use`。
- **排期/质量**：`analysis_plan` 4 本 0 缺口；`analysis_quality` 4 本均 100 分、`usableAsMain` 全真。
- **推荐**：`benchmark_recommend` 出 1 主 2 副（主 `我的尤物老婆` 79；副 `仙逆` 差异 50、`遮天` 差异 48），`希灵帝国` 67 分落选副对标（与主结构差异仅 25），卡片候选概览 4 本全部可解释。
- **基准/任务包**：`baseline_synthesis` 得章长 3222、爽点每 3 章、卷长 40；`benchmark_brief --stage draft` 落盘。
- **蓝图**：`blueprint_batch 1-5` 出草案；`blueprint_check` 草案退出码 2（七字段占位），手填 1–2 章退出码 0。
- **节奏**：`rhythm_check` 对 `希灵帝国` 12 章真报「中位 2416 字，偏离基准 3222 超过 25%」。
- **文风**：`style_calibrate` 报「对话占比 9.8%，低于对标 18%」。
- **写后闭环**：`reviewChapter` 真实落 `latest.json`（chars 2197、注入一致性 finding 被摘要）；`confirmForeshadowCandidates` 把 F1/F2 置 `planted`，F3 保持 `planned`。
- **补拆**：把副本 `_progress.md` 的 stage3 改为 pending 后，`analysis_run plan` 报 1 本 1 缺口，`execute` 以正确 argv 调起 runner。
- **已知限制（已被第三批替换）**：当时伏笔候选是标题精确匹配，真实章节未直接出现「三颗巨球」时不会命中；第三批已删除该逻辑，改为模型语义判断。

## 2026-12-08 十个方向：运营与写作链路（M1 批量交付）

- **1 补拆排期**（`analysis-ops/analysis_plan.mjs`）：阶段/摘要覆盖率、批次与 token 估算、建议顺序，产物 `.oh-story/analysis-plan/`。
- **2 拆文质量分**（`analysis_quality.mjs`）：七项加权 + `usableAsBenchmark` / `usableAsMain`，产物 `.oh-story/analysis-quality/`。
- **3 基准直连写作**（`benchmark/benchmark_brief.mjs`）：按 world/volume/outline/draft 生成任务包。
- **4 结构基准合成**（`benchmark/baseline_synthesis.mjs`）：章长/卷长/爽点间隔 → `基准参数.json` + `结构基准.md`。
- **5 细纲蓝图批量**（`writing-ops/blueprint_batch.mjs`）：七字段 + 五小节草案，未定写 `[待填]`。
- **6 写后自动记录**（`src/services/auto-review.ts`）：正文保存后记录指标并跑一致性核对（摘要写入 `latest.json`，检查失败只留痕）。
- **7 伏笔候选**：随 auto-review 产出命中候选，**不自动改** `foreshadows.json`；作者经 `POST /oh-story/auto-review/confirm` 确认后才落 `planted`。
- **8 文风校准**（`writing-ops/style_calibrate.mjs`）：段长/对话/句长对比对标参数，给 3 条建议。
- **9 题材图谱**（`market_map.mjs`）：题材/规模/爽点/EM-RH 汇总，产物 `.oh-story/market-map/`。
- **10 成本预算**：并入 1 的排期（token/分钟估算）。
- **验证**：`pnpm test:analysis-ops`、`test:writing-ops`、`test:benchmark`（17）、`auto-review`（4）与全量 `pnpm verify`。

## 2026-12-08 融合前置（fusion）M1/M2 已交付

- **能力**：新增自有技能 `packages/knowledge/dsh-miaowu/skills/fusion/`（`/fusion`，触发词「融合开书」「把旧书融进新书」「两本书合成一本」）。只读 `拆文库/` 与 `.oh-story/analysis/*.json`，产物写工作区级 `融合/{slug}/`：`冲突清单.json`、人物/设定/剧情三张对照表、决策记录、`融合计划.md`、`_progress.md`；正式 `设定/`、`大纲/` 与追踪分别交给 worldbuilding、story-long-write 与 `storyctl`/`tracking_commit`。设计规格见 `docs/superpowers/specs/2026-12-08-fusion-preprocess-design.md`。
- **确定性脚本**：`fusion/scripts/fusion_compare.mjs`（零依赖 ESM）：六类冲突（同名不同人、别名交叉、类型冲突、力量体系冲突、时间线重叠、伏笔重复）+ 三张表骨架；同输入字节一致，`--dry-run` 零写入；退出码 0/2/3/1。`mark`/`status` 维护受管进度并保留作者在标记外的备注。
- **验证**：`pnpm test:fusion` 14/14（中文路径、损坏/过期 sidecar、幂等、零越界写入、进度保护、`--help`）；`pnpm verify` 全绿（113 个测试文件 1332 条用例、4/4 parity、构建 505,236 字节）。
- **未做**：M3 工作台面板（规格标可选）；两本书的语义融合需作者提供自有/授权作品的拆文产物后执行。

## 2026-11-12 拆文库全量增强 + TODO 清零

- **拆文库批次 A/B/C/D 与库纵深已交付**：`analysis.ts`（原 808 行）拆出无 IO 的 `analysis-extract.ts`（纯文本抽取，规则与行为不变）与 `analysis-report.ts`（报告/diff/覆盖率纯函数），路由与 IO 留在 analysis.ts 并 re-export，回到 900 行软上限内（865 行）。批次 A：解析失败清单（sidecar `failures`，reason 为 too-large/not-utf8/read-error，失败文件不进解析集）、增量/单书解析（parse 接受 `{ book?, mode?: auto|force }`，auto 按文件路径集合与 bytes+version 判等，响应 `changed`/`skipped`/`orphans`，orphans 只报告不删——DSH fs 无删除 API）、sidecar schema 过期以 `staleBooks` 报告（升版走重解析 drop-and-rebuild，不自动升版）、编辑器保存拆文库文件后 per-book 防抖后台重解析（agent 工具直写不触发）。批次 B：query 分页（limit 默认 200/上限 1000，响应 `{ hits, total, staleBooks }`）、拼音双通道（`via: "pinyin"` 徽标）、导出 JSON、时间线「第N章」序数排序。批次 C：别名等价归并（`mergedFrom`，迭代到不动点）与 `suspicions` 疑似清单（同 type、名长 ≥3、编辑距离 ≤1，只提示不自动合并）。批次 D：证据多锚点（>3 条折叠 + 展开）、空库引导文案、关系按 from 分组。纵深：覆盖率 `coverage`（未产出记录的分节清单按需读取）、重解析 diff `lastDiff`（面板提示「本次新增 X 实体 / 移除 Y 实体 / 伏笔状态变化 Z」）、Markdown 报告（`GET /oh-story/analysis/report?book=` 四节 text/markdown）、伏笔显式导入（`POST /oh-story/foreshadows/import-sidecar` 需 `confirm: true`，旧 `/import` 兼容）。
- **有声剧 gc/audit/jobs 清零已交付**：跨进程 CAS 租约 `.oh-story/audiobook/lease.json`（`audiobook-lease.ts`，TTL 30 分钟逐章续期、409 带持有方与剩余时间、释放写 `holder: null` 空标记），批量创建与显式恢复在同步段竞争租约（409 先于 202 冒出，不做「先答应再异步失败」）；恢复与批量逐章执行后台化（`setImmediate` 批次，恢复报告 `resumed` 更名 `queued`，恢复请求只改判 + 预检，单章失败落 `failed` 并写审计、不中断批次，续租失败立即中止剩余章节）；GC 新增 `orphan-waveform`/`orphan-duration` 候选（波形/时长缓存按音频缓存键内容寻址，对应缓存无音频才收，音频回来了不删、10 分钟最小年龄避开重建窗口）；审计追加失败进程内计数 `appendFailures` 随 `GET /audit` 汇总返回。
- **一致性清零已交付**：规则集 v2 把本书同名拆书 sidecar 接为第三证据源（新增 `consistency-sidecar.ts`：只读文件名匹配本书的 `.oh-story/analysis/<书名>.json`、`schemaVersion` 匹配才启用、aliases 只扩展别名歧义索引、location 实体不进地点索引、证据标 `source: "sidecar"`，缺失/损坏/schema 过期记 `skipped` 静默降级，不阻塞设定/追踪既有数据源）；`正文/<书名>/` 嵌套章节目录与一级书目录同名归一，根章节与嵌套布局混排不再误报多书 409。
- **state-migrations v2 清零已交付（登记为终态）**：现状调查确认顶层任务数组（runs/candidates）读写两端自洽、全库无包装对象读端，「无版本字段可加、不参与 v1 迁移」是稳定终态而非待办；补落盘形状/盘点 `legacy`/迁移计划字节不动三组测试钉子（`tasks.test.ts`、`state-inventory.test.ts`、`state-migrations.test.ts`），并写明未来引入包装对象格式必须同时改全部读端并登记专用迁移，不得复用 adopt-v1。
- **perf 拆书基准与冒烟接线已交付**：`pnpm perf:scale` 新增 `analysis-parse-10x100`（固定 10 书 × 100 文档，真实 `parseBookTree` 经 tsx 子进程测量，预算 2 秒；语料 `scripts/perf-analysis-corpus.mjs`、测量 `scripts/perf-analysis-helper.ts`）；打包冒烟（`native-dsh-smoke.ts`）新增拆书面板探测（空态引导文案逐字断言、增量/强制双解析按钮、导出按钮禁用态、语料解析后的计数断言）。
- **验证**：本会话定向复跑 11 个测试文件 255 项全绿（analysis 32、consistency 41、audiobook-route 73、audiobook-n4d 19、audiobook-gc 17、state-migrations 17、audiobook-lease 12、foreshadows 14、tasks 12、state-inventory 16、audiobook-audit 2）；`node --test scripts/perf-scale.test.mjs` 8/8（含拆书语料与拆书解析基准两项新工装测试）。完整 `pnpm verify` 与真宿主双冒烟由工作流门禁统一执行，本会话未单独运行。
- **未完成**：creative-workbench.tsx 拆分未做（上游合并 #104 后现为 1566 行，仍超 900 行软上限，维持单独立项）；#104 四工作台窄/宽布局系统性走查未执行；真实付费 TTS、真实 ComfyUI 与真实模型评测仍未运行；G2「100 个项目日用 2 周实盘」未执行。

## 2026-10-25 四方向并行交付（N4-D / 书库总览 / 一致性 / 真实评测骨架）

- **有声剧 N4-D 已交付**：整书批量（`chapters` / `all`，单次上限 200 章，`dryRun` 逐章预估与稳定原因跳过）；`POST /oh-story/audiobook/recover` 显式恢复（残留 `running` 改判 `paused`，`autoResume` 任务按章节顺序串行续跑，不建新任务、不跑后台定时器）；`.oh-story/audiobook/audit.jsonl` 请求审计与 `GET /audit` 汇总；`POST /gc` 孤儿治理（默认预览、确认后删除、包含检查 + 拒绝符号链接、不碰用户音频与授权文档）；TTS 时长 0.5–1.8 质检告警；按音频缓存键复用的片段波形预览；工作台新增批量、审计、恢复、清理面板、波形按钮与暂停任务恢复按钮。服务与测试提交 `21a2496`，面板提交 `3a37859`。
- **跨项目书库总览已交付**：`GET /oh-story/fleet` + `POST /oh-story/fleet/refresh`，宿主 `workspaceRegistry`（经 `Context.get`，属性读取仅作单测回退）或 `OH_STORY_FLEET_ROOTS`，只读 Node fs + `realpath` 包含检查，100 工作区 / 并发 4 / 单工作区 2 秒 / 总计 20 秒，进程内 10 分钟 SWR、30 秒刷新节流，响应不含绝对路径。提交 `1bfa6f7`，真宿主修复 `73c8362`。
- **结构化一致性检查已交付**：`GET /oh-story/consistency` 读取当前书自己的 `设定/` 与 `追踪/_tracking-state.json`，规则 v1 覆盖别名歧义（P2）、角色位置冲突（P2）、提前揭示（P1），证据带相对路径与行号；关系冲突有意不做；`POST /snooze` 需确认并只写 `.oh-story/consistency-snooze.json`。提交 `61ae368`。
- **真实 provider 评测骨架已交付**：`pnpm eval:model` 默认 dry-run，`--run --confirm` 才联网付费；Anthropic / OpenAI-compatible 协议、请求/token/费用预算、429/5xx 有限重试、实际 usage、错误体密钥脱敏、独立 `model-report.json`、`--base-report` 与 badcase；`pnpm test:eval:model`（15 项本地 mock 工装）已进入 `pnpm verify`。提交 `3fb12f8`，随后 `d03e141` 把工装测试并入 verify。
- **独立复审与修复**：四个只读代理分域（有声剧 / 书库总览 / 一致性 / 真实评测）审查了交付，未改文件。Critical 已修：GC 确认必须回传预览 `paths` 且只删重新扫描后仍成立的候选（含 10 分钟缓存最小年龄与逐条复核）；恢复不再绕过脚本新鲜度、指派与字数上限，统一走 `prepareChapterExecution`；一致性只在根 `正文/` 布局回退读工作区根追踪，避免串书；snooze 改走 CAS/sandbox 写入且错误不回显绝对路径；评测请求禁止跟随重定向（`redirect:"manual"`，3xx 报错）并在每次响应后检查预算；面板自动恢复收窄到当前项目、仅 `autoResume` 的 paused/running 任务。Important 已修：审计按 `jobId` 最新一条累加；`actualRequests` 每次 HTTP 尝试都计数；失败任务补写审计；批量单章失败不再中断其余章节；时长 QC 告警落盘并在面板可见；波形 GET 改为只读缓存、POST 才生成；书库总览补根/嵌套章节计数、`tracking-unprobed`、缓存键含限额与 `stale:true` 刷新；一致性修正空 `正文/` 误判多书与 8 字场景前缀误报；评测补 `usage` 缺失停止、2xx 计费、`--base-report` removed 警告与默认报告原子写入。
- **验证**：`pnpm verify` 退出 0（94 个测试文件 / 1101 项；ESLint、两套 tsc、typecheck:lint、五项资产 parity、DSH boundary、release、upstream-update、sync-factory、eval、eval:model 26/26、perf、unit、build），浏览器包 445,843 字节 / 600,000。`pnpm test:dsh`（DSH 0.2.1-rc.3）与 `pnpm test:dsh:rc`（DSH 0.2.0-rc.2）均退出 0、`"ok": true`，新增书库总览、一致性与有声剧审计/GC/恢复的真宿主探测及两个新面板的浏览器探测。复审后定向复跑 14 个文件 / 246 项全绿：fleet 20+6+4、consistency 29+9+4、有声剧 8 个文件 174 项。
- **未完成 / 剩余风险**：真实付费 TTS、真实 ComfyUI 与真实模型评测均未运行，provider 音色、延迟、价格与模型质量没有实测结论；波形只在单测用合成 PCM 验证，未在真 ffmpeg 上跑过；连续两周实盘（G2）未执行。重复执行只有进程内守卫，没有跨进程 runner 租约；恢复是单个请求内同步串行，大 `autoResume` 批次会长时间占用请求；GC 不收集 waveform/durations 缓存；审计追加失败为 best-effort，可能静默；根章节与嵌套 `正文/<书>/` 混排时一致性仍可能判为多书歧义。关系冲突规则、跨项目并行付费任务与真实素材库治理仍不在范围内。

## 2026-10-24 N3-2 / N2 可靠性收尾

- **N3-2 已交付**：保险库 `GET /oh-story/vault/secrets` 无 `name` 时只返回排序后的条目名（不读主密钥、不返回密文），工作台新增默认关闭说明的「保险库」面板；任务 run/step/candidate 的 `availableActions` 改由服务端状态机随响应下发，前端删除重复转移表；短剧生产视图可拖出独立浮窗并复用会话/工作区布局持久化；`read-hash-1m` 改为 5 次取中位数（预算仍 500 ms）；`native-dsh-smoke.ts` 的 41 个类型错误清零并纳入 `pnpm typecheck:lint`，冒烟新增 vault 默认关闭、短剧浮窗、availableActions 与交接校验探测；客户端包体预算按决策放宽到 600,000 字节并打印实际大小（不拆包）。
- **N2 已交付**：新增 `onWorkspaceBeforeWrite` 写前钩子并接入历史回滚与候选应用：按 `realm.fs` 10 分钟节流、并发共享 in-flight、非创作工作区与多书歧义静默跳过，快照失败以 500 阻断写入；自动快照只收创作树（不重收 `.oh-story`，避免历史 JSONL 增长把快照拖成必然 413）。`POST /oh-story/continuity/handoff/verify` 与驾驶舱「校验交接清单」对导入的 manifest 逐文件复算 SHA-256 并复算 checksum，零写入。备份摘要改为按文件 version/size 增量缓存，新增备份只解析新文件。
- **验证**：`pnpm verify` 退出 0（85 个测试文件 / 974 项；ESLint、两套 tsc、五项资产 parity、DSH boundary、release 25/25、upstream-update 3/3、sync-factory 16/16、evaluation 7/7、performance 6/6、build）；浏览器包 412,086 字节 / 600,000。`pnpm test:dsh`（DSH 0.2.1-rc.3）与 `pnpm test:dsh:rc`（DSH 0.2.0-rc.2）均 `"ok": true`。
- **未完成**：G2「100 个项目日用的 2 周实盘」未执行，不能用合成数据宣称通过；跨项目书架扫描仍不在单工作区切片内。

## 2026-10-20 复核

- **Phase A-D 已交付**：全文检索、候选暂存、长任务恢复、备份、版本/审计/批注、布局、拆书结构化、世界观、保险库等均已落库；`pnpm verify` 在代码状态 `abacaa3` 退出 0（lint、typecheck、五项资产 parity、DSH boundary、release 25/25、upstream-update、56 个测试文件 / 561 项、build）。打包冒烟 `pnpm test:dsh` 与 `pnpm test:dsh:rc` 在 DSH 0.2.1-rc.2 / 0.2.0-rc.2 上均为 `"ok": true`（2026-10-20，修复 Windows 8.3 临时路径后）。`client/index.tsx` 已拆为 16 行入口壳，仅该入口脱离 900 行软上限；`client/creative-workbench.tsx` 仍为 1347 行，软上限债务未整体关闭。
- **发布管线已适配 fork**：发布身份（仓库/包名/tarball 前缀）由 `packages/dsh-plugin/package.json` 派生；稳定 tag 为 `miaowu-vX.Y.Z`；`release.yml` 只接受该前缀，并拒绝上游 `v*` tag、缺 fork 入口或源提交不在 `main` 上（`main` 的祖先）的发布；上游专用 `recover-v0.1.13.yml` 已删除。**仍待办**：npm 首次发布（granular `NPM_TOKEN`）与 0.1.16 之后的预构建包发布，目前 0.1.17 / 0.1.18 只有源码；发布前还需在 GitHub 为 `main` 开启分支保护（`ci-proof` 要求 `branches/main.protected === true`，2026-10-20 仍为 false），并启用当前 `disabled_manually` 的 Release 工作流。
- **剩余 P2 / 延后项**：esbuild 多入口拆包（2026-10-24 决策暂不做，预算放宽到 600,000）；真 provider 质量评测仍需付费授权，未运行。
- **明确不在范围**：改编 P3（有声/漫画/翻译/版权签约）不随本轮交付，见 `docs/小说全流程覆盖评估.md`。

## 2026-10-20 P1-A 自诊断 / P1-C 同步工厂骨架

- **已交付**：只读状态盘点（`state-inventory.ts` + `state-contract.ts`）、显式可回滚迁移（`state-migrations.ts`）、六组诊断引擎（`diagnostics.ts`）、宿主路由与支持包（`diagnostics-route.ts` / `support-bundle.ts`）、启动预检、小说/短剧「自诊断」面板、`pnpm sync:upstream` 骨架。
- **状态版本**：书架、伏笔/抑制、拆书 sidecar、批注写入 `schemaVersion: 1`；历史/审计 JSONL、任务顶层数组、检索索引、锁与备份快照按兼容规则读取，不参与 v1 自动迁移。迁移必须显式确认，先备份后写入，支持按清单回滚；中途失败会补偿已写文件并在错误里给出备份目录。
- **修复审计发现**：检索 `meta.json` 不再被误判为行索引；不可迁移的 legacy 文档不再显示无效迁移按钮；GET 计划可直接用于 POST apply；会话「不可读/超时/畸形」分流；密钥文件不再产生逐条 P2；Windows 路径脱敏不区分大小写；冒烟不再用 JSON 转义后的字符串做恒真路径断言。
- **验证**：`pnpm verify` 退出 0（61 个测试文件 / 650 项；sync-factory 16/16）；`pnpm test:dsh` 与 `pnpm test:dsh:rc` 在 DSH 0.2.1-rc.2 / 0.2.0-rc.2 上均 `"ok": true`，并新增诊断路由、支持包确认/脱敏、状态盘点与面板六组断言；浏览器包 392,311 字节。
- **已知限制**：DSH fs 缝没有删除 API，过期锁只报告不代删；`sessionQuery.readSession` 没有 abort 信号，5 秒超时只能分类不能取消底层读取；顶层任务数组与 JSONL 的 v2 迁移未做。P1-B 连续性驾驶舱、P2-A 质量评测、P2-B 性能规模尚未开工；P3 仍按条件触发。

## 2026-10-21 P1-B 驾驶舱 / P2-A 评测 / P2-B 基准

- **P1-B 已交付（只读纵向切片）**：`continuity.ts` 聚合书架、伏笔/snooze、run/候选、审计保存、备份、历史、状态盘点异常、章节与 `追踪/_tracking-state.json`，输出「今天」视图和确定性 P0/P1/P2 风险；`/oh-story/continuity` 只读，`/oh-story/continuity/snapshot` 需 `confirm: true` 且只经备份服务写 `.oh-story/backup/`（按当前书根收录创作树 + `.oh-story` 状态、不含 vault 主密钥；超过单文件上限或 2000 文件截断时拒绝写入），`/oh-story/continuity/handoff` 生成带排序 SHA-256 校验和的交接清单，不可读状态/创作文件列入 `skipped`，达到 2000 文件上限时拒绝而非静默截断；多书歧义时快照与交接都拒绝，要求先写 `.active-book`。章节发现支持 `正文/书名/第N章.md`、`书名/正文/` 与 `.active-book`，多书歧义、无效 `.active-book` 和非法追踪给出 P1；用户可编辑状态里的绝对路径 / `..` 会被过滤。工作台「驾驶舱」面板支持刷新、显式快照、复制交接清单、点击路径跳转与显示当前书目录。
- **P1-B 未完成（按路线图）**：高风险写前自动快照钩子（当前只有编辑器保存的历史快照与手动整体快照）、100 项目日用的 2 周实盘（G2）、项目交接的导入/校验动作（当前只生成 manifest）。跨项目（书架）扫描未纳入本切片，避免把 100 项目扫描成本塞进单工作区请求；单工作区概览仍会调用状态盘点与备份列表，备份数量很大时成本随文件数增长，尚未做缓存/增量。
- **P2-A 骨架**：`scripts/eval-quality.mjs` + 7 个固定结构样本 + 7 条确定性 rubric + badcase 清单，双版本对比输出 JSON/Markdown；`pnpm test:eval` 已入门禁，**工具本身不是发布门禁，且未运行任何真实 provider 评测**。详见 `docs/EVALUATION.md`。
- **P2-B 骨架**：`scripts/perf-scale.mjs` 合成 1000 章 / 1M 汉字 / 10k 文件 / 200 run，测遍历、章节枚举、读取+hash、状态 JSON、备份式收集；`pnpm test:perf` 已入门禁，完整基准不入门禁。本机最终复核 `read-hash-1m` 以 537.32 ms 超出 500 ms 原始预算，已如实记录；它不是插件级 UI SLO。详见 `docs/PERFORMANCE.md`。
- **构建优化**：客户端 esbuild 直接输出 UTF-8，避免默认 ASCII 将中文转成 `\uXXXX`；包体从 392,311 降到 372,317 字节，400,000 预算不变。
- **P3**：仍按路线图条件触发，默认不做多端/云/实时协作。

## 2026-10-21 有声剧 N4-A 交付

- **N4-A 已交付（单章单旁白纵向切片）**：`audiobook-*` 服务（项目发现/持久化、确定性切分、内容寻址缓存、OpenAI-compatible TTS、章节 job、ffmpeg 导出、二进制存储）、`/oh-story/audiobook/*` 路由、小说工作台「有声剧」面板；项目/脚本/音频写 `有声剧/`，缓存与任务写 `.oh-story/audiobook/`，不写 DSH 会话、`workspace.json` 或 `~/.dsh`。启动任务、恢复任务与导出都必须 `confirm: true`；`OH_STORY_TTS_API_KEY` 只从宿主环境读取，密钥不入项目、缓存、响应或日志。
- **N4-A 验证**：`pnpm verify` 退出 0（lint、typecheck、五项资产 parity、DSH boundary、release 25/25、upstream-update 3/3、sync-factory 16/16、eval 7/7、perf 6/6、72 个测试文件 / 834 通过 + 1 跳过、build），浏览器包 386,196 字节（预算 400,000）；`pnpm test:dsh` 与 `pnpm test:dsh:rc` 在 DSH `0.2.1-rc.2` / `0.2.0-rc.2` 上均 `"ok": true`。打包冒烟新增只读 overview 探测（`ttsKey` 必须为 `present`、`sources` 非空且至少一个来源有章节、密钥与绝对路径不泄漏）和「有声剧」面板探测（`TTS 密钥已配置` 文案、无错误、不建项目、不调 TTS）。本机没有 ffmpeg/ffprobe，真实 MP3 编码未验证。详见 [VALIDATION.md](VALIDATION.md) 的 2026-10-21 有声剧审计。
- **N4-B 已交付（多角色）**：`cast` 恰好一个旁白 + 若干角色，音色映射随项目保存/加载恢复；新增 `GET|PUT /oh-story/audiobook/script` 读取脚本与逐段指派，PUT 用 `baseVersion` CAS 并在改说话人后重算片段 id；重新解析覆盖时按 `(kind, text, sourceStart)` 保留手工指派并返回 `preserved`/`dropped`；成本预估、任务执行与导出按每段角色音色组缓存键，改一段或改单个角色音色只失效相关段；未指派/指向已删除角色的对白会显示计数，并让预估、新建、恢复与导出返回 409。工作台新增角色编辑器与「分段」指派面板。验证与限制见 `docs/VALIDATION.md` 的 2026-10-22 有声剧 N4-B 审计。
- **N4-C 待交付（完整有声剧）**：本地 BGM/音效与可编辑 cue 时间轴、响度 -16 LUFS ±1 与 true peak ≤ -1.5 dBTP、SRT/LRC、M4B 章节与封面、发布包与授权清单校验。（2026-10-24 已交付，见下方「2026-10-24 有声剧 N4-C 交付」。）
- **N4-D 待交付（批量化与质量）**：≥20 章整书批量、成本报告可审计、无孤儿文件、两周实盘或等效样本。**DSH 重启后的自动续跑也延后到 N4-D**（N4-B 只支持显式恢复排队/进行中/暂停/失败任务，不会在启动时自动继续计费）。
- **P3**：仍按路线图条件触发（漫画/翻译/版权签约等改编能力不随 N4-A 解锁；有声由 N4 承接）。

## 2026-10-22 有声剧 N4-B 交付

- **N4-B 已交付（多角色）**：`audiobook-cast.ts` 统一解析旁白/角色并判定未指派；项目保存/加载校验 `cast`（恰好一个旁白、id 唯一、保留值 `unknown` 不可用）；脚本服务新增 CAS 说话人指派与按文本/源偏移迁移的重新解析保留；成本预估、任务执行、恢复与导出统一按每段音色组缓存键；项目视图新增 `unassignedSegments`，四道付费/导出入口对未指派对白返回 409。工作台新增角色编辑器、分段指派面板、未指派高亮与按钮禁用。
- **N4-B 验证**：`pnpm verify` 退出 0（73 个测试文件 / 855 通过 + 1 跳过；lint、typecheck、五项资产 parity、DSH boundary、release 25/25、upstream-update 3/3、sync-factory 16/16、eval 7/7、perf 6/6、build），浏览器包 394,416 字节（预算 400,000）；有声剧 9 个测试文件 168 通过 + 1 跳过（新增 cast 校验、指派 CAS、重解析保留、逐段音色缓存键、只重生成受影响段、未指派四道门禁与 10 章 + 旁白 + 3 角色样本）。`pnpm test:dsh` 与 `pnpm test:dsh:rc` 在 DSH `0.2.1-rc.2` / `0.2.0-rc.2` 上均 `"ok": true`。
- **限制**：本机仍无 ffmpeg/ffprobe，真实 MP3 编码/拼接/时长未验证；未发起真实付费 TTS。N4-C（BGM/音效、cue 时间轴、响度、SRT/LRC、M4B、封面、发布包）与 N4-D（整书批量、成本审计、重启自动续跑）仍待交付。

## 2026-10-24 有声剧 N4-C 交付

- **N4-C 已交付（完整有声剧）**：`audiobook-assets.ts` 扫描 `素材/音乐`、`素材/音效`，用 CAS 读写 `素材/授权.json` 并以 `assertCuesAuthorized` 拒绝未授权素材挂到 cue；`audiobook-timeline.ts` 用 `DEFAULT_PAUSE_MS = 120` 排出片段时间轴，`buildTimeline`/`cueWindow`/`assertCueWindow` 供混音与字幕共用；`audiobook-duration.ts` 把 ffprobe 实测时长按内容寻址缓存在 `.oh-story/audiobook/durations/`；`audiobook-mix.ts` 生成 concat/apad/amix filter graph 与两遍 loudnorm（目标 −16 LUFS / TP −1.5 / LRA 11）参数并解析测量 JSON；`audiobook-subtitles.ts` 输出 SRT/LRC，按 42 字贪心拆行；`audiobook-m4b.ts` 写 ffmetadata 章节表与 M4B/封面参数（封面缺位在导出前 409）；`audiobook-package.ts` 写 `发布/发布清单.json`（逐文件 sha256 + 可复算 checksum）；`audiobook-asset-provider.ts` 提供 `LocalAssetProvider` 与复用 `oh_story_comfyui` 工具的 `ComfyUiMusicProvider`，生成回执写回授权文档。`audiobook-binary.ts` 增加 `hash`/`copy`。路由新增 `GET|PUT /oh-story/audiobook/assets` 与 `POST /oh-story/audiobook/assets/generate`（生成需 `confirm: true`、`preview` 零写入、ComfyUI 未配置 503、素材越界 403、授权保存失败回滚本次生成文件），`POST /oh-story/audiobook/export` 兼容旧单章 MP3 调用并新增 `formats`（mp3/m4b/subtitles/package）与 `preview`（预检零写入），完整导出按 staging → promote → package → 清单最后写。工作台「有声剧」面板新增 `AssetPanel` 与 `ExportPanel`：未授权素材不能加入 cue，预检未就绪时禁用完整导出，生成/导出前 `window.confirm`，不显示密钥与绝对路径。数据仍在 `有声剧/<书>/`（`素材/`、`封面/`、`字幕/`、`发布/`）与 `.oh-story/audiobook/`（时长缓存、任务、导出临时目录），不写 DSH 会话、`workspace.json` 或 `~/.dsh`。
- **N4-C 验证**：`pnpm verify` 退出 0（84 个测试文件 / 956 项通过；lint、typecheck、五项资产 parity、DSH boundary、release 25/25、upstream-update 3/3、sync-factory 16/16、eval 7/7、perf 6/6、build），浏览器包 399,864 字节（预算 400,000）。真实 ffmpeg 验收（`tests/audiobook-ffmpeg.test.ts`，ffmpeg/ffprobe 9.0.2 实跑、非伪造）：两遍 loudnorm 后母带实测综合响度 −16.0 LUFS（落在 −16±1 门限内）、真峰值 −10.6 dBFS；混音母带时长 920 ms，与时间轴长度一致；M4B 产出 2 个章节并带 `attached_pic` 封面流。响度读数取自 ffmpeg 9 的 ebur128 `Summary:` 块（`Integrated loudness: I: … LUFS`、`True peak: Peak: … dBFS`）。如实说明：`TP=-1.5` 写死在 loudnorm 第二遍参数里，真峰值上限的判别力有限，该用例是混音/章节/封面嵌入链路的验收，不是独立的限幅器证明。`pnpm test:dsh` 与 `pnpm test:dsh:rc` 在隔离 `DSH_HOME` 下于 DSH `0.2.1-rc.2` / `0.2.0-rc.2` 均 `"ok": true`、退出 0。详见 [VALIDATION.md](VALIDATION.md) 的 2026-10-24 有声剧 N4-C 审计。
- **N4-C 有意偏离设计文档之处**：cue 与素材路径统一为**工作区相对**（`有声剧/<书>/素材/...`），不是 spec 4.3 示例里的书内相对；发布清单的 `providerReceipts` 收录素材生成回执 + `cost`，spec 4.4 的 TTS endpoint/voice 级回执本切片未做；外部素材生成默认依赖 ComfyUI 配置，未配置时路由返回 503。
- **N4-D 待交付（批量化与质量）**：≥20 章整书批量与进程中断后的自动续跑、成本与实际请求数审计与孤儿文件治理、TTS 时长 QC 的 0.5–1.8 比值复检、波形预览、真实付费 provider、连续两周实盘。另：本切片未发起真实付费 TTS，也没连真实 ComfyUI（provider 测试注入假 `oh_story_comfyui` 端口），特定 provider 的音色、延迟与价格仍未验证。
- **P3**：仍按路线图条件触发。

## 2026-10-24 客户端包体门禁放宽（N3 决策）

- **决策**：客户端不做 esbuild 多入口拆包。宿主 `dsh-client-modules` 原生支持包内懒加载 chunk（`require.async("./client.xxx.js")` + `__ModuleLoader__.load({ chunk })`），官方插件已有先例；本轮按用户决策直接放宽预算，保留单 bundle 形态。
- **变更**：`scripts/build-dsh-plugin.ts` 的浏览器包预算从 400,000 提到 600,000，构建成功时打印实际字节。当前 `client.js` 为 399,864 字节。
- **影响**：每次启动仍加载整包；600,000 是上限不是目标，后续 UI 增长需继续盯住。N3 其余项（保险库 UI、短剧生产素材/分镜板浮动面板、`availableActions` 服务端下发、`read-hash-1m` 结论）按原路线推进。

## 2026-10-24 N3-1 工程债清零

- **类型门禁**：`scripts/native-dsh-smoke.ts` 在 `tsc -p tsconfig.lint.json --noEmit` 下的 41 个既有类型错误已清零（`topBox` / `editorBox` / `editorCellBox` / `chatFlowBox` 的 null 收窄，textarea / iframe 断言，紧凑布局六元组断言）；新增 `pnpm typecheck:lint` 并加入 `pnpm verify` / `pnpm verify:portable`。
- **验证**：`pnpm verify` 退出 0（84 个测试文件 / 956 项通过；lint、typecheck、typecheck:lint、五项资产 parity、DSH boundary、release 25/25、upstream-update 3/3、sync-factory 16/16、eval 7/7、perf 6/6、build）；浏览器包 399,864 字节（预算 600,000）。`pnpm test:dsh` 在隔离 `DSH_HOME`、DSH `0.2.1-rc.3` 上 `"ok": true`，退出 0；`pnpm test:dsh:rc` 在 DSH `0.2.0-rc.2` 上 `"ok": true`，退出 0。

## 第一优先（高价值，直接对应现有差距）

| # | 功能 | 借鉴来源 | 落点 | 状态 | 落点（实施后） |
|---|---|---|---|---|---|
| 1 | 全文检索 | Scriverse（FTS5 trigram + 拼音双通道） | 小说工作台 | ✅ | `src/services/search.ts` + `pinyin-map.ts`（26k 字拼音表）+ 搜索面板：行级索引落 `.oh-story/index/`，懒增量刷新，GET /oh-story/search 返回 path/line/offset/text（via text/pinyin），10 万字 <2s |
| 2 | AI 建议不自动成为决策（candidate staging） | NarraLume | 短剧生产 / 小说章节采纳 / 游戏生成 | ✅ | `src/services/tasks.ts` 候选底座：propose→confirm→apply(reject/amend 分支、幂等、file committer CAS 写入)，confirmed 产物独立于 run 生命周期；Agent 侧新增 `oh_story_task stage_candidate` 工具（skill bridge 已告知自有 skill），登记候选不写文件，确认/应用留在「任务与候选」面板由人执行 |
| 3 | 长任务可中断可恢复 | NarraLume（steps/checkpoints/runs）、Scriverse（analysis_tasks 状态机） | 短剧批次生产 / 小说长文生成 | ✅ | `src/services/tasks.ts` run/step/checkpoint：resume 返回最近 paused/failed run 含 checkpoint；内置 novel-chapter / drama-batch / game-content 三 recipe；任务中心面板；Agent 侧新增 `oh_story_task checkpoint_run` 工具，长写 agent 可在中断前落检查点，工作台按 resume 恢复 |
| 4 | 备份三件套 | NarraLume（bundle/snapshot/全库备份） | workspace 数据层 | ✅ | `src/services/backup.ts` + 备份面板：bundle/snapshot/full（hash+counts+sizeBytes），恢复一律新目录不覆盖，支持离线 JSON 导入；备份→篡改→恢复回归测试 |
| 5 | 版本化 + 审计 + 行级批注 | Scriverse（entity_versions/audit_logs/行 ID 锚定） | 小说编辑器 / 短剧五文档 | ✅ | `src/services/history.ts` + 历史面板：保存快照（≤50/文件去重）+ 回滚（CAS 412）+ audit.jsonl 留痕 + 行级批注（quote 窗口重锚 moved/stale），LCS 逐行 diff 展示 |
| 6 | 异步双面板 + 自由窗口 | DSH-better-sidebar | 游戏/视频两栏 + 素材浮动 | ✅ | `src/client/layout/`（split-tree/split-pane/free-window）+ 会话隔离布局持久化（oh-story.layout.v1.<sessionId>）；故事/短剧 tree\|editor 递归 split、游戏/视频 Studio 浮动镜像 + 回 dock；短剧生产视图整体浮窗（含素材/镜头 tab） |
| 7 | **拆书结果结构化** | NarraLume（ImportAnalysis JSON）、Scriverse | 拆文库 | ✅ | `src/services/analysis.ts` + 分析面板：拆文库 Markdown → sidecar JSON（实体/关系/时间线/伏笔/场景 + 原文证据行号），parse/query/export 路由 |
| 8 | **独立世界观构建入口** | 参考项目（世界观维度体系）+ 全流程断档① | 新建/扩展 skill 或独立 workflow | ✅ | `packages/knowledge/dsh-miaowu/skills/worldbuilding/`（自有子包 + 自建 manifest + parity）：先建世界观再开书，产物落 story-long-write Phase 2 设定/ 目录，story-architect 经 oh_story_role 协作 |

## 第二优先（中价值，协商取舍）

| # | 功能 | 借鉴来源 | 落点 | 状态 | 落点（实施后） |
|---|---|---|---|---|---|
| 9 | 插件注册表开放（registerTab/registerFileViewer） | DSH-better-sidebar | 远期插件内核 | ✅ | `src/client/features/registry.ts` 扩展 registerFileViewer（priority/extensions/match/detect/catch-all + disposer + snapshot 订阅），编辑器「视图」tab 渲染命中 viewer；内置 source-map JSON 树形示例 |
| 10 | 密钥加密存储（AES-GCM） | Scriverse | 媒体适配器凭据 | ✅（可选模块，默认关闭） | `src/services/vault.ts` + `docs/凭据保险库评估.md`：AES-256-GCM（node:crypto 零依赖），DSH_MIAOWU_VAULT_ENABLED 显式开启，rotate 原子轮换，不改现有 DSH 环境凭据路径 |
| 11 | 声明式设置开放 / 布局推挤 / 懒加载 | DSH-better-sidebar | 工作台 UI | ✅（代码级拆包 ⏳） | `src/client/layout/layout-settings.tsx` 设置面板（重置布局/偏好切换/特性开关）；推挤语义确认（grid 挤 Chat、浮窗/抽屉不推挤）；懒加载=打开才挂载才请求；esbuild 多入口拆包留后续（单 bundle 形态） |
| 12 | 伏笔埋设→提醒→回收闭环、书架多作品管理 | Scriverse / NarraLume | 小说第二阶段 | ✅ | `src/services/foreshadows.ts`（状态机/按章提醒/snooze/A3 sidecar 导入）+ `src/services/bookshelf.ts`（发现/归档/30 天回收站/不删内容）+ 双面板 |
| 13 | P0/P1/P2 问题分类法 + 端到端链路审计方法 | 旧项目审计文档（历史基线） | VALIDATION 门禁 / 工作台链路检查表 | ✅ | `docs/VALIDATION.md` 扩展：P0/P1/P2 分类表 + 工作台链路检查表（每链路的确定性证据映射，🔒 标记 verify 强制项） |
| 14 | 出版/投稿/发行执行 | 全流程断档③ | 新 skill | ✅ | `packages/knowledge/dsh-miaowu/skills/publishing/`：投稿准备/组包/{作品}/发行/ 状态跟踪/上架复盘，投稿动作由创作者执行 |
| 15 | 完结/收尾专项结算 | 全流程断档④ | 新 skill | ✅ | `packages/knowledge/dsh-miaowu/skills/finalize/`：完结判定（含伏笔回收门禁）/资产盘点/完结结算报告/平台完结指引 |

## 明确不借鉴

- Scriverse SQLite + 127 迁移体系（dsh-miaowu 是 DSH 插件形态、无本地库）——实施中全程遵守：检索/任务/备份/保险库全部 JSON/JSONL 落 `.oh-story/` 隐藏目录
- Drama 独立 Dashboard 等上游已排除项

## 待核实项

- ✅ 已核实（2026-09-05）：`story` skill 引用的 `scripts/dashboard-server.mjs` 在**上游 `oh-story-dsh@main` 全树同样不存在**（`packages/knowledge/oh-story/skills/story/scripts/` 仅含 `author_memory_commit.py`），本地 fork 该目录与上游 diff 为空；`build-dsh-plugin.ts` / `knowledge-assets.ts` 显式排除、`check-upstream-parity.ts` 跳过——系上游刻意不随包分发 Dashboard 服务，但 `SKILL.md`「Dashboard 工作台」引用未同步清除（短剧侧 `dashboard_server.py` 同模式）。处置：回馈上游（issue 文案已备，本机 `gh` 未装待手动贴出），本地保持基线不改。

## 工程注记（实施后，2026-09-05，历史）

- 扩展缝：`src/services/registry.ts`（registerWorkspaceExtension + onWorkspaceWrite）+ `src/client/features/registry.ts`（registerWorkbenchFeature + registerFileViewer），并行代理据此无冲突交付
- 客户端构建已开 esbuild 完整 minify，并自 2026-10-20 起对 `?inline` CSS 做构建期 minify；2026-10-21 起直接输出 UTF-8；`client.js` 386,196 字节（2026-10-21，预算 400,000），2026-10-24 N4-C 后为 399,864 字节；同日预算放宽到 600,000（余量 200,136 字节）
- 历史债务（2026-09-05）：`client/index.tsx` 约 2060 行超 900 行软上限；该债务已于 Phase A-D 拆为 16 行入口壳（见 2026-10-20 复核）。仍延后：esbuild 多入口拆包（2026-10-24 决策暂不做）