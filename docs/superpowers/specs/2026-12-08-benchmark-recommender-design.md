# 对标推荐器（benchmark）设计规格：2–3 本参考书 → 1 主 2 副 + 基准卡

- 日期：2026-12-08
- 状态：已实现（M1+M2+M3 面板；真机 3 本 × 12 章样本已跑通）
- 适用仓库：`dsh-miaowu`（`@dsh-miaowu/dsh`）
- 关联：`docs/superpowers/specs/2026-12-08-fusion-preprocess-design.md`、`packages/knowledge/oh-story/skills/story-long-analyze/SKILL.md`、`packages/knowledge/oh-story/skills/story-long-write/references/benchmark-recall.md`、`packages/knowledge/oh-story/roles/story-architect.md`、`docs/FORK-FEATURES.md`

## 1. 背景与目标

作者的用法是：给插件两到三本**参考书**，拆完之后不直接用它们的内容（新故事与它们不同），而是把拆出来的结构当作**基准**——主角功能位、卷章节奏、情绪模块、爽点间隔、文风参数——再写自己的新书。插件里这条链路是 `story-long-analyze`（拆书）→ `story-long-write/references/benchmark-recall.md`（主对标 1 本 + 副对标 ≤2 本，只借结构）→ 写正文。缺的是**选书**：拆文库书一多，主/副对标全靠手工挑，既没有硬门槛（拆没拆完、是不是导入书），也没有可解释的打分与「借什么、不借什么」的交接卡。

本规格定义 `benchmark`：一个 fork 自有的选书技能 + 确定性推荐脚本。它不写正文、不改拆文库，只回答两件事——**哪几本适合当基准**，以及**每本具体借什么**。

### 1.1 目标

- 输入工作区 `拆文库/` 与目标新书 `设定/题材定位.md`，输出 **1 本主对标 + ≤2 本副对标**（附全量候选排序与淘汰原因）。
- 选书可解释：每本书、每个维度都给分数与证据行（文件 + 行号 + 原文片段），不给黑箱一个总分。
- 可定制：工作区 `.oh-story/benchmark-profile.json` 存题材、平台、目标篇幅、权重档、排除名单与硬门槛；命令行可临时覆盖。
- 可复现：纯 Node、零模型调用、不读原文；同输入两次运行字节一致。
- 产出「基准卡」：主对标给文风参数与节奏基线，副对标给互补的单点结构（EM/RH 编号），并附禁用清单。
- 只读 `拆文库/`，只写 `.oh-story/benchmark/`；`设定/题材定位.md` 的对标登记与 `对标/{书名}/` 的复制仍由 `story-long-write` 做。

### 1.2 非目标（首版明确不做）

- 不做内容相似度或「像不像」的语义比对：不读原文、不比对情节，避免版权风险与误判。
- 不评价书的好坏、不预测爆款；只评价「可借性」与「与目标新书的匹配度」。
- 不自动拆书、不下载书、不写 `拆文库/`（缺产物只给补拆清单）。
- 不写新书 `设定/`、`大纲/`、`正文/`，不复制 `对标/`，不改上游 `story-long-write` 的 references（避免同步冲突）。
- 不接 `扫榜/` 的选题决策（扫榜解决「写什么」，对标解决「跟谁学结构」）。
- 不做工作台面板（M3 可选）。

## 2. 现状与可复用部件

| 部件 | 位置与格式 | 在推荐器中的角色 |
|---|---|---|
| 全书概要 | `概要.md`：`总章数：`、`总字数：`、`题材：`，卷段表（卷名/章节范围/字数） | 规模与题材标签、卷段均衡度的来源 |
| 章索引 | `chapter_index.csv`：`chapter,source_chapter,volume,title,start_line,end_line,char_count,source_locator,status,...`（UTF-8 BOM） | 章数、章字数分布、长章占比、卷数；**只读该 CSV，不读原文** |
| 拆文进度 | `_progress.md` 受管区：阶段状态表（`stage1`…`stage6`、产物列）、最终状态 | 拆文完整度硬门槛与框架分 |
| 拆文报告 | `拆文报告.md`：`## 基本信息`（书名/题材/总章数/总字数/目标平台）、`### 爽点密度`、`## 不建议模仿` | 题材/平台匹配、爽点间隔、排除理由的权威来源 |
| 剧情产物 | `剧情/情绪模块.md`（`EM-###` 卡）、`剧情/节奏.md`（`RH-*`/`TR-*`）、`剧情/故事线.md`（框架类型）、`剧情/README.md`（剧情链清单） | 互补度与节奏分的标签源 |
| 人物/设定 | `角色/`、`设定/`（文件计数）；`.oh-story/analysis/{书名}.json` sidecar（`entities`/`foreshadows`，`schemaVersion` 必须匹配） | 框架完整度的加权证据 |
| 文风档案 | `文风.md`：`- 文风可用：是/否`、`## 竖屏网感量化指标`、`## 原文例段` 片段 A–D；`_style-sample.txt` | 主对标硬条件与文风分 |
| 对标登记 | 新书 `设定/题材定位.md`：`## 对标登记`、`主对标书：`、`对标书列表` 表（书名/题材类型/引用强度/用途） | 读取目标题材与平台；写入由 `story-long-write` 做 |
| 对标机制 | `benchmark-recall.md`：主对标 1 本管文风节奏、副对标 ≤2 本借单点结构；导入自拆不算对标 | 推荐器的输出必须与这套约束一致 |

## 3. 输入契约

### 3.1 工作区 profile：`.oh-story/benchmark-profile.json`

```json
{
  "schemaVersion": 1,
  "genre": ["都市异能", "系统流"],
  "platform": "番茄",
  "targetChapters": 900,
  "targetChapterChars": 3000,
  "expectedPayoffEveryChapters": 8,
  "preset": "balanced",
  "weights": { "genre": 30, "framework": 25, "rhythm": 20, "style": 15, "scale": 10 },
  "hardGates": { "minStage": 3, "minChapters": 30, "requireStyleForMain": true },
  "exclude": []
}
```

- 字段全部可选；缺省用默认值。`weights` 与 `preset` 同时存在时先套 preset 再叠 `weights`，最后按比例归一化。
- **解析失败不静默兜底**：JSON 坏、字段类型错、`schemaVersion ≠ 1` → 打印可读错误并以退出码 1 结束，提示改哪个字段。
- 读取顺序：`--profile` 指定文件 → 工作区 `.oh-story/benchmark-profile.json` → 内置默认档。
- 目标书信息按 `--book` 指定的新书目录读 `设定/题材定位.md`（题材、平台、篇幅），覆盖 profile 中缺省项；两者都没有时用默认档并在 `warnings` 里写「未找到目标题材，按 balanced 默认档」。

### 3.2 CLI 覆盖

`--preset`、`--exclude "书A,书B"`、`--target-chapters N`、`--genre "都市,系统流"`、`--platform 番茄` 临时覆盖 profile，不写回文件。

## 4. 硬门槛（先剔除，再打分）

| 原因码 | 判定 | 证据 |
|---|---|---|
| `self` | 目录名等于目标新书目录名 | 目录名 |
| `imported` | 工作区存在与拆文库条目同名的书目录，且 `{书目录}/.story/work/导入记录.md` 存在（`story-import` 的标记；导入自拆不算对标） | 目录 + 导入记录 |
| `incomplete` | `_progress.md` 受管区中 `completed` 的阶段数 < `hardGates.minStage`（默认 3），或没有 `拆文报告.md` | `_progress.md` 阶段表 + 文件存在性 |
| `short` | `chapter_index.csv` 行数或 `概要.md` 总章数 < `hardGates.minChapters`（默认 30） | CSV/概要 |
| `stale-sidecar` | `.oh-story/analysis/{书名}.json` 形状像 sidecar 但 `schemaVersion` 不匹配 | sidecar 头部 |
| `excluded` | 命中 profile `exclude` 或 `--exclude` | profile |

- 被剔除的书仍进 `books[]`，带 `status: "excluded"` 与原因码，供「先补拆」清单使用；不参与排序。
- 门槛可用 profile 放宽（例如 `minStage: 1` 只要求黄金三章），但放宽到没有 `拆文报告.md` 时仍给 `incomplete`，因为题材与爽点密度没有权威来源。

## 5. 五维打分（每维 0–100，带证据）

所有归一化都在 `[0,1]`，再乘 100 取整；具体阈值写死，便于回归测试。

### 5.1 题材/平台匹配（默认权重 30）

- 取书侧题材文本：`拆文报告.md`「基本信息 → 题材」优先，`概要.md`「题材：」兜底；按 `/`、`、`、空格、`｜` 切成标签集合。
- 命中规则：profile 每个题材标签与书侧任一标签互为子串（大小写归一后）记 1 分；`matched / profile.genre.length` 占 80%。
- 平台：书侧「目标平台」与 profile `platform` 相同（子串命中）加 20 分；书侧为空时该项记 0 并在 `warnings` 提示。
- `genre = round(80 * matchedRatio + 20 * platformHit)`。

### 5.2 框架完整度（默认权重 25）

| 分项 | 满分占比 | 判定 |
|---|---|---|
| 阶段完成度 | 0.30 | `completed` 阶段数 / `max(minStage, 6)`，上限 1 |
| 情绪模块 | 0.15 | `EM-\d+` 唯一编号数 ≥3 记 1，2 记 0.6，1 记 0.3，0 记 0 |
| 节奏条目 | 0.10 | `剧情/节奏.md` 中 `RH-`/`TR-` 唯一编号数 ≥3 记 1，否则按比例 |
| 角色条目 | 0.15 | `角色/*.md` 计数 ≥8 记 1，按 `n/8` 比例 |
| 设定条目 | 0.10 | `设定/**/*.md` 计数（不含 `_融合草稿/`）≥6 记 1，按 `n/6` 比例 |
| 章节覆盖 | 0.10 | (`章节/*_深度拆解.md` + `章节/*_摘要.md`) / 总章数 ≥0.8 记 1，按比例 |
| sidecar 实体 | 0.10 | `entities.length ≥ 10` 记 1，按 `n/10` 比例；sidecar 缺失记 0 |

`framework = round(100 * Σ占比项)`。

### 5.3 节奏可借性（默认权重 20）

| 分项 | 满分占比 | 判定 |
|---|---|---|
| 章字数对齐 | 0.40 | `1 - min(1, |ln(median(char_count)/targetChapterChars)| / ln(2))`；缺 CSV 记 0.5 |
| 爽点间隔 | 0.25 | 从「爽点密度」行解析「每 X 章」（取不到按 8）：`1 - min(1, |ln(X/expectedPayoffEveryChapters)| / ln(3))` |
| 卷段均衡 | 0.15 | 卷段字数变异系数 `cv`：`1 - min(1, cv)`；卷数 <2 记 0.5 |
| 长章占比 | 0.10 | `char_count > 1.5 × targetChapterChars` 的章节占比 `p`：`1 - min(1, p/0.3)` |
| 章数规模 | 0.10 | 同 5.5 的章数对齐项（与 scale 共享公式，权重不同） |

### 5.4 文风可用性（默认权重 15，主对标硬条件）

| 分项 | 满分占比 | 判定 |
|---|---|---|
| `文风.md` 存在 | 0.30 | 存在记 1 |
| 「文风可用：是」 | 0.20 | 明确写 `是` 记 1；写 `否` 记 0 且 `styleUsable = false`；缺失该项按 `未知` 记 0.5 |
| 量化指标 | 0.20 | 命中「段长」「对话占比」「句长」「章名」四类关键词的条数 /4 |
| 例段 | 0.20 | `### 片段` 出现次数 /4，上限 1 |
| `_style-sample.txt` | 0.10 | 存在记 1 |

`styleUsable = 文风.md 存在 && 未明确写「文风可用：否」`。主对标必须 `styleUsable`；不满足的最高分书降为副对标并在 `warnings` 说明。

### 5.5 规模可比（默认权重 10）

- 章数：`1 - min(1, |log10(max(1, chapters/targetChapters))|)`。
- 字数：`1 - min(1, |log10(max(1, words/targetWords))|)`，`targetWords = targetChapters × targetChapterChars / 10000`（万为单位）。
- `scale = round(100 * (0.6*章数项 + 0.4*字数项))`；目标篇幅缺失时记 60 并进 `warnings`。

### 5.6 综合分

`total = round(Σ(weight_i × score_i) / Σ weight_i)`，权重为 0 的维度不参与归一化分母。

## 6. 组合与去重

1. **主对标**：所有 `eligible` 且 `styleUsable` 的书按 `total` 降序，取第 1；同分按书名 Unicode 码位升序，保证稳定。
2. **副对标（≤2）**：剩余书算结构差异 `difference`（0–100，权重：标签 0.40 / 章节长度曲线 0.35 / 节奏强度 0.15 / 规模 0.10）。标签集 = `EM-\d+` 编号 ∪ `剧情/节奏.md` 的 `RH-`/`TR-` 编号 ∪ 剧情单元「类型」列的取值；章节长度曲线按全书位置分 8 桶、按中位归一后取平均绝对差；节奏强度取爽点间隔与章字数中位差；规模取章数 log 差。`rank = 0.5×total + 0.5×difference`，JSON 里同时给 `complementParts` 分项。
3. **去同质**：选下一本副对标时，要求它与已选书的 `difference ≥ 15`；不满足则跳过该候选看下一名，最多取 2 本。
4. **候选不足**：`eligible` 少于 2 本时只给主对标（或只给副对标候选）并进 `warnings`；一本可用都没有 → 退出码 2，输出补拆清单。

## 7. 产物

### 7.1 `.oh-story/benchmark/{新书 slug}/推荐.json`

```json
{
  "schemaVersion": 1,
  "tool": "benchmark-recommend",
  "profile": { "...归一化后的生效配置..." },
  "preset": "balanced",
  "generatedBy": "benchmark_recommend.mjs",
  "books": [
    {
      "name": "书名",
      "status": "eligible",
      "gates": [],
      "scores": { "genre": 90, "framework": 72, "rhythm": 65, "style": 100, "scale": 80, "total": 80 },
      "styleUsable": true,
      "tags": ["EM-001", "RH-002", "打脸"],
      "evidence": [
        { "file": "拆文报告.md", "line": 8, "text": "题材：都市异能（系统流）/ 都市后宫" },
        { "file": "chapter_index.csv", "line": 2, "text": "char_count=3230" }
      ]
    }
  ],
  "pick": { "main": "书名", "secondary": ["书A", "书B"], "warnings": ["副对标只找到 1 本：其余候选与主对标同质"] },
  "cardPath": ".oh-story/benchmark/{slug}/基准卡.md"
}
```

- **不写时间戳、不写绝对路径**：保证同输入字节一致（`generatedBy` 固定字符串）。
- 证据最多每本 6 条，超过按维度优先级截断，避免 JSON 膨胀。

### 7.2 `.oh-story/benchmark/{新书 slug}/基准卡.md`

```markdown
# 对标基准卡：{新书}

> 由 benchmark_recommend.mjs 生成；登记与复制仍由 story-long-write 执行。

## 主对标书：{书名}
- 为什么是它：{3 条证据，含分数与行号}
- 借什么：文风参数（段长中位/对话占比/句长/章名基线）、节奏基线（章字数中位、爽点每 X 章、卷段章数）、开局三章指标
- 不借什么：专有设定、人物关系、事件链、场面、原句

## 副对标：{书A}（补 {差异标签}）
- 借哪个单点：{EM-编号 / RH-编号 / 人物反差模板}
- 与主对标差异：{Jaccard 差异度}%，依据 {文件名:行}

## 副对标：{书B}（补 {差异标签}）
...

## 禁用清单
- 不得复刻：专有名词、角色关系、事件顺序、标志性台词、原文句子
- 不得把对标书条目抄进本书 `设定/`；只借结构位与参数

## 登记建议（由 story-long-write 落盘）
- 主对标书：{书名}
| 书名 | 题材类型 | 引用强度 | 用途 |
|---|---|---|---|
| {书名} | {题材} | 主 | 文风与节奏基线 |
| {书A} | {题材} | 辅 | {互补点} |
```

## 8. CLI 契约

```text
node benchmark_recommend.mjs scan      --root <工作区> [--json]
node benchmark_recommend.mjs recommend --root <工作区> [--book <新书目录>] [--profile <路径>]
                                       [--preset balanced|style-first|structure-first|velocity]
                                       [--exclude "书A,书B"] [--target-chapters N]
                                       [--genre "都市,系统流"] [--platform 番茄]
                                       [--json] [--dry-run]
node benchmark_recommend.mjs --help
```

- `scan`：只做硬门槛体检，打印每本书的可用性与补拆清单；不写文件。
- `recommend`：体检 + 打分 + 选书 + 写 `推荐.json` 与 `基准卡.md`。`--dry-run` 只打印结果，零写入。
- **只写** `.oh-story/benchmark/`；**只读** `拆文库/` 的元数据与小文件，**禁止打开** `拆文库/*/原文/`、`章节/*.md` 全文（单文件读取上限 200 KB，超出只读头部）。
- 退出码：`0` 正常（允许有被剔除的书）；`2` 没有可用候选；`3` 没有 `拆文库/`；`1` 参数/IO/profile 错误。
- `--json` 输出与 `推荐.json` 同构，便于管道；文本模式按人话输出（先结论，再表格，再补拆清单）。

## 9. 与现有流程的接缝

| 下游 | 谁做 | 推荐器的责任 |
|---|---|---|
| `设定/题材定位.md` 的「对标登记」 | `story-long-write`（Phase 1 / benchmark-recall） | 只给「登记建议」区块，不写文件 |
| `对标/{书名}/` 复制 | `benchmark-recall.md` 的「登记并复制」 | 不复制；基准卡里提醒复制哪些（章节/角色/剧情/设定/文风/拆文报告） |
| 各阶段召回 | `recall_long_benchmark.js --stage …`、`build_architect_brief.js` | 基准卡的「借什么」正好是这些脚本要的标签与参数 |
| 拆文补产 | `/story-long-analyze` | 输出 `incomplete/short` 清单与缺的阶段，供补拆 |

## 10. 定制

| 预设 | weights（genre/framework/rhythm/style/scale） | 适用 |
|---|---|---|
| `balanced`（默认） | 30/25/20/15/10 | 不知道选什么时 |
| `style-first` | 20/20/15/35/10 | 主要想学文风与语感 |
| `structure-first` | 20/35/25/10/10 | 主要想借卷章结构、节奏循环 |
| `velocity` | 20/20/30/15/15 | 快节奏爽文，重爽点间隔与章长 |

profile 里还可改 `expectedPayoffEveryChapters`（默认 8）、`hardGates`、`exclude`。定制全部落在 JSON 与权重，不写死在提示词里。

## 11. 确定性、性能与安全

- 零模型调用；不读原文；不访问网络；不写工作区外路径。
- 输出不含时间戳与绝对路径；数组一律按固定键排序（书名码位序、标签字典序）。
- 中文路径、UTF-8 BOM（`chapter_index.csv` 首行带 BOM）、CRLF 都要兼容；损坏文件降级为 `unknown` 并进 `warnings`，不中断整次扫描。
- 性能目标：4 本书 < 300 ms；100 本书 < 3 s（只做 stat + 小文件头部读，不扫全库）。

## 12. 测试与验收

单测 `scripts/benchmark-recommend.test.mjs`（`node:test`，合成 fixture；实际 15 条）：

1. 完整度门槛：`stage1` 的书被剔除并给 `incomplete` + 缺的阶段。
2. 同名/导入书被剔除（`self` / `imported`）。
3. 题材命中优先：同题材书排在同分异题材书之前。
4. 预设切换改变排序：`style-first` 选中文风更全的书，`structure-first` 选中框架更全的书。
5. 主对标必须 `styleUsable`：最高分但文风写「否」的书降为副对标并给 warning。
6. 副对标互补：两本同质书只取一本，第二本换成差异度 ≥40% 的书。
7. 同分 tie-break：按书名码位序稳定，两次运行 JSON 字节一致。
8. 中文路径 + BOM CSV + CRLF 正常解析。
9. 损坏 `_progress.md` / 缺 `概要.md` 不崩，降级并给 warning。
10. profile 非法（坏 JSON、`schemaVersion` 错）退出码 1，错误信息点名字段。
11. `--dry-run` 零写入；正常写入只落 `.oh-story/benchmark/`。
12. 目标书 `题材定位.md` 自动提供题材/平台；缺省时用默认档并 warning。
13. 无可用户退出码 2，输出补拆清单。
14. `--help` 退出码 0 且打印两个子命令。

真机验收：用 `~/.capy/work/fusion-lab/拆文库`（4 本书）跑 `scan`，预期 3 本 `incomplete`（只有 `chapter_index.csv`）、1 本 `incomplete`（只到 stage1），输出补拆清单；再用合成 fixture 跑通正向选书。最后 `pnpm test:benchmark` 接入 `verify` 与 `verify:portable`，全量 `pnpm verify` 通过。

## 13. 里程碑

| 阶段 | 内容 | 估计 |
|---|---|---|
| M1 | `benchmark_recommend.mjs` + 14 条单测 + profile 解析 + 输出 JSON/基准卡 + 文档 | 0.5 天 |
| M2 | `benchmark` 技能包装（SKILL.md、触发词、与 story-long-write 的交接）、manifest、`test:benchmark` 接线、真机跑 | 0.5 天 |
| M3（可选） | 工作台面板：候选表 + 一键确认（走 `registerWorkbenchFeature` 缝） | 1 天 |

## 14. 未决问题与推荐

1. **推荐器要不要直接写 `设定/题材定位.md` 的对标登记？** 推荐不写：登记是 `story-long-write` 的既有职责，越权写会让来源与覆盖规则分叉。
2. **副对标互补度用标签 Jaccard 够不够？** 首版够用：标签来自拆文产物，确定、可解释；语义级「结构互补」留给作者在基准卡上确认。
3. **要不要把「导入自拆不算对标」做成硬门槛？** 要：`story-import` 的产物代表本书前身，拿它当对标会自我循环。
4. **权重默认值是否先跑真实语料再定？** 合成 fixture 先定 30/25/20/15/10；拿到两本以上完整拆文库后再按作者反馈微调，调的是 profile 不是代码。

## 15. 风险

- 真实 `拆文库` 大多停在 stage1 或只有章索引，推荐器会大面积输出 `incomplete`——这是预期行为，先补拆才有推荐；基准卡在只有 1 本可用时会降级为「单主对标」。
- 标签抽取依赖 `拆文报告.md`「基本信息」与 `EM/RH` 编号格式；格式变动时需同步更新解析，解析失败按 `unknown` 降级而不是崩溃。
- 权重与阈值是启发式，分数只用于排序与解释，不作为「书的质量」结论；基准卡里要写清这一点。
