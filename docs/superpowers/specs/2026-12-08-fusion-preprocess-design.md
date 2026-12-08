# 融合前置（fusion）设计规格：多本旧书 → 一本新书

- 日期：2026-12-08
- 状态：待评审（未写码）
- 适用仓库：`dsh-miaowu`（`@dsh-miaowu/dsh`）
- 关联：`docs/ARCHITECTURE.md`、`docs/FORK-FEATURES.md`、`docs/TODO-dsh-miaowu.md`、`packages/knowledge/oh-story/skills/story-long-analyze/SKILL.md`、`packages/knowledge/dsh-miaowu/skills/worldbuilding/SKILL.md`

## 1. 背景与目标

作者手里有若干部已写好的长篇（本机实测样本：902 / 1613 / 1821 / 1968 章，单本 4–8 百万字），想把它们的设定、人物、大纲、剧情线融进一本新书。原始正文不可能进上下文，拆文管线已经把每本书降维成逐章摘要、`角色/`、`设定/`、`剧情/`、`文风.md` 和结构化 sidecar；但对标机制只允许 1 主 + 2 副且「只迁移抽象机制，不复刻专有设定、事件链、场面或原句」，`story-import` 又只服务单本书。**跨书对齐、冲突裁决、落盘到新书**没有任何一等公民流程。

本规格定义这个前置步骤：`fusion`。它不写正文，只把「多本书 → 一套可写的新书设定与大纲输入」做成可检查、可断点续跑、每条结论带出处的流程。

### 1.1 目标

- 输入 ≥2 本 `拆文库/{书名}/`（含已解析的 sidecar），输出三张对照表：**人物 / 设定 / 剧情**，以及机器可读的**冲突清单**和**决策记录**。
- 每条合并项、冲突项都带出处：`书名` + 拆文库相对路径 + 行号（沿用 sidecar 的 `evidence`）。
- 全程不读原文正文；确定性阶段零模型调用；语义阶段按维度/按卷分批，主会话只读摘要。
- 产物只写工作区级 `融合/{新书 slug}/`；正式 `设定/` 由 `worldbuilding` 落、`大纲/` 由 `story-long-write` 落。
- 可断点续跑：状态进 `_progress.md` 受管区，与拆文一致。

### 1.2 非目标（首版明确不做）

- 不把任何一本旧书的正文、章节复制进新书；只产出条目化结论和出处。
- 不自动拍板：所有「保留/替换/合并/废弃」必须落到决策记录，作者未确认的项一律标 `待定`。
- 不为他人作品提供「搬设定/搬人物/搬剧情链」的路径；首启必须声明输入书为**自有或已获授权**，声明写入 `融合计划.md`。
- 不做面板 UI（M3 可选）；不改 DSH 会话、`workspace.json`、`~/.dsh`；不建第二套运行时。
- 不改上游 `story` 路由表（上游资产，避免同步冲突）；`fusion` 作为 fork 自有、可直接调用的技能注册。

## 2. 现状与可复用部件

| 部件 | 位置 | 在 fusion 中的角色 |
|---|---|---|
| 拆文产物 | `拆文库/{书名}/`：`概要.md`、`章节/第N章_摘要.md`、`角色/`、`设定/`、`剧情/节奏.md`、`剧情/情绪模块.md`、`剧情/故事线.md`、`文风.md`、`chapter_index.csv` | 语义融合的原料；只读 |
| 结构化 sidecar | `.oh-story/analysis/{书名}.json`：`entities`（name/type/aliases/mergedFrom/evidence）、`relations`、`timeline`、`foreshadows`、`scenes`、`suspicions`、`coverage` | 确定性对齐的唯一输入；由插件分析面板/路由生成 |
| 检索 | `/oh-story/search`（覆盖拆文库，中文 + 拼音，带路径/行号） | 语义阶段的定点取材 |
| 拆文批次机制 | `manage_analysis_run.js`（plan/commit/…）、`_progress.md` 受管区 | fusion 批次机制的参照实现 |
| 对标边界 | `story-long-write/references/benchmark-recall.md`：主对标 1 + 副对标 ≤2，只借结构 | fusion 与对标的分界；fusion 不写 `对标/` |
| 导入 | `story-import`：单书 → 可续写工程 | 可选；fusion 不依赖导入 |
| 落盘 | `worldbuilding`（`设定/世界观|势力|规则`）、`story-long-write`（`大纲/卷纲`、细纲）、`storyctl.js`/`tracking_commit.js` | fusion 的下游；fusion 不直接写 `设定/` 正文 |

## 3. 用户可见接口

- 技能名：`fusion`（ASCII，符合打包约束 `[a-z0-9-]`；中文意图「融合开书」「把旧书融进新书」「两本书合成一本」）。
- 触发：直接调用 `/fusion`；不做自动触发，避免误把普通拆文当融合。
- 输入确认（一次只问一个会改变流程的问题）：
  1. 输入书：列出 `拆文库/` 候选并排除当前书；要求 ≥2 本，且逐本给出「自有 / 已获授权」声明来源。
  2. 目标书：新书目录（已存在则只增量；不存在则先 `/story-setup` 建长篇结构）。
  3. 融合范围：全量 / 只做人物 / 只做设定 / 只做剧情（默认全量）。
- 输出：`融合/{新书 slug}/`（见第 4 节），以及一句「下一步可进 `/story-long-write` 出卷纲」的交接。

## 4. 目录与产物契约

工作区级，理由：输入跨书、输出不属于任何一本旧书；新书目录保持干净。

```text
融合/{新书 slug}/
├── 融合计划.md          # 输入书、授权声明、范围、阶段勾选、批次表（人读）
├── _progress.md         # 受管区（机器读）；阶段状态与批次状态
├── 冲突清单.json        # 机器读；schemaVersion 1，见 4.1
├── 对照-人物.md         # 三张表（人读），表头见 4.2
├── 对照-设定.md
├── 对照-剧情.md
├── 决策记录.md          # 保留/替换/合并/废弃 + 理由 + 出处 + 作者确认时间
└── _cache/
    ├── 输入-{批次ID}.md
    └── 批次-{批次ID}.md
```

- 所有写入限 `融合/`；覆盖已有文件需显式 `confirm`（交互）或批次 CAS（脚本）。
- 拆文库、新书 `正文/`、`.oh-story/analysis/`、`~/.dsh` 一律只读；不删除任何输入。

### 4.1 `冲突清单.json`（schemaVersion 1）

```jsonc
{
  "schemaVersion": 1,
  "generatedAt": "2026-12-08T00:00:00.000Z",
  "sources": [{ "book": "书名A", "sidecar": ".oh-story/analysis/书名A.json", "entities": 0, "relations": 0 }],
  "conflicts": [
    {
      "id": "C-001",
      "kind": "same_name_different_person | alias_collision | power_scale_conflict | timeline_overlap | foreshadow_duplicate | type_mismatch",
      "entities": ["书名A:上官能人", "书名B:上官能人"],
      "evidence": [{ "book": "书名A", "path": "角色/…md", "line": 12 }],
      "suggestion": "keep_a | keep_b | merge | rename | manual",
      "status": "open"
    }
  ],
  "stats": { "sharedNames": 0, "aliasHits": 0, "timelineOverlaps": 0 }
}
```

### 4.2 三张对照表（人读）

统一列：`新书条目 | 来源A | 来源B | 建议 | 冲突ID | 证据`。`建议` 只有五个值：`保留A / 保留B / 合并 / 改写 / 废弃`；没结论写 `待定`。表由脚本生成骨架，语义阶段由 Agent 填 `建议` 与理由。

## 5. 流程

| 时刻 | 作者确认 | 读什么 | 写什么 |
|---|---|---|---|
| Phase 0 计划 | 输入书、授权声明、目标书、范围 | 本章 §3/§4 | `融合计划.md`、`_progress.md` |
| Phase 1 预检 | 无需 | 每本 `inspect_existing_assets.js`、sidecar 是否存在/schema/覆盖 | `融合计划.md` 勾选；缺拆文/sidecar 给出补跑选项 |
| Phase 2 确定性对齐 | 不打扰 | sidecar（全部） | `冲突清单.json`、三张表骨架、阶段标记 |
| Phase 3 语义融合 | 每批 ≤3 个待拍板项 | 对应对照表 + 拆文产物切片（不读原文） | 三张表 `建议` 列、决策候选 |
| Phase 4 决策 | 逐项确认（可批量） | `决策记录.md` | 决策记录、`设定/_融合草稿/`（交给 worldbuilding 的输入） |
| Phase 5 落盘交接 | 确认写入范围 | `worldbuilding`、`story-long-write` | 新书 `设定/`、`大纲/卷纲`（由下游 skill 写） |

- Phase 2 之后任何一步都不重读原文；语义阶段每批输入 ≤ 3 万字符，批间摘要 ≤ 2 千字。
- 批次粒度：人物按核心 20–30 人/批；设定按体系/势力/地理各 1 批；剧情按卷 1 批（两本 18 卷 ≈ 36 批 + 汇总）。
- 断点续跑：Phase 3 的批次表进 `_progress.md`；重启后按未完成批次继续。

## 6. 与拆文 / 对标 / 导入的边界

| 关系 | 规则 |
|---|---|
| 拆文 | fusion 只读 `拆文库/` 与 sidecar；缺产物提示先跑 `/story-long-analyze`（可只补缺），不代跑、不改拆文库 |
| 对标 | 对标是「借结构」且 1 主 + ≤2 副；fusion 是「自有/授权作品的条目合并」。两者产物不互通：fusion 不写 `对标/`，`题材定位.md` 的「对标登记」不因 fusion 改变 |
| 导入 | 导入把单本旧书变成可续写工程；fusion 不依赖导入，也不复制导入工程的正文。已导入的书可作为输入来源之一（读取其 `设定/` 与 sidecar） |
| worldbuilding | fusion 产出 `设定/_融合草稿/` 与决策记录；正式 `设定/` 条目、修订记录与索引由 worldbuilding 写 |
| story-long-write | fusion 产出卷纲输入（分卷、主线/支线、伏笔迁移表）；`大纲/`、细纲、追踪由 story-long-write 与其脚本写 |
| 一致性/伏笔 | 新书的追踪初始化与伏笔登记由 `storyctl.js`/`tracking_commit.js` 接管；fusion 只给「继承/不继承」清单 |

## 7. 确定性脚本契约：`fusion_compare.mjs`

- 位置：`packages/knowledge/dsh-miaowu/skills/fusion/scripts/fusion_compare.mjs`（随技能打包；与 oh-story 的 Node 脚本同风格，零依赖）。
- 用法：
  ```text
  node fusion_compare.mjs compare --root "{工作区}" --books "书名A,书名B" --slug "{新书 slug}" [--json] [--dry-run]
  node fusion_compare.mjs mark    --root "{工作区}" --slug "{新书 slug}" --phase phase3 [--outputs 对照-人物.md]
  node fusion_compare.mjs status  --root "{工作区}" --slug "{新书 slug}" [--json]
  ```
- `mark` 只改 `_progress.md` 受管区，保留作者在标记外的备注；`status` 读回阶段与批次状态。
- 输入：`.oh-story/analysis/{书名}.json`；`schemaVersion` 不匹配 → 该书记 `stale` 并跳过，不阻断其他书。
- 输出：`融合/{slug}/冲突清单.json`、三张对照表骨架、`_progress.md` 阶段标记；`--dry-run` 只报数量不写。
- 规则（首版）：
  1. `same_name_different_person`：两书同名实体，`type` 相同但 `evidence` 指向的文档集合不重叠。
  2. `alias_collision`：A 的 `aliases`/`mergedFrom` 命中 B 的另一实体名。
  3. `type_mismatch`：同名实体在两书 `type` 不同。
  4. `timeline_overlap`：两书 `timeline` 标签语义相近（同名/同前缀）但 `at` 不同。
  5. `foreshadow_duplicate`：两本 `foreshadows.title` 完全相同或编辑距离 ≤1 且状态不同。
  6. `power_scale_conflict`：`设定/` 文件名与 `type=power|rule` 实体在两书取值不同（首版只做「同名不同文」的确定性检测，语义判断留给 Phase 3）。
- 纯函数：抽取/比对逻辑与 IO 分离，单测直接灌 fixture；同一输入两次运行输出字节一致。
- 退出码：`0` 有产出；`2` 输入不足（<2 本可用）；`3` 全部 sidecar 不可用；`1` 参数/IO 错误。

## 8. 上下文与预算

- 原文 0 字进入上下文；Phase 2 完全不调模型。
- Phase 3 每批：`对照-*.md` 相关行 + 若干摘要文件（≤ 10 个）+ 当前位置的决策记录节选，≤ 3 万字符；主会话只留「本批结论 ≤ 2 千字」。
- 两本 800 章书的语义批次数估算：人物 8–12 批、设定 4–6 批、剧情 36–40 批，合计约 50–60 批；可只做范围子集。

## 9. 失败与降级

| 情况 | 行为 |
|---|---|
| sidecar 缺失/过期 | 该书写 `unavailable`，其余书照常；提示重建分析面板索引或重跑拆文 |
| 拆文库不完整 | 列出缺的阶段（`inspect_existing_assets.js` 的 `recommended_path`），给「先补拆 / 只融合已有」两个选项 |
| 输入书 < 2 | 退出码 2，提示「融合至少需要两本」 |
| 同名实体无证据 | 记 `type_mismatch` 但 `status: "needs_evidence"`，不进入决策候选 |
| 写入冲突 | 批次 CAS 失败返回 409 语义，重读后重试；不覆盖未预览内容 |

## 10. 验收标准

**单测（确定性）**
- 同名不同人、别名交叉、类型冲突、时间线重叠、伏笔重复各 1 例；空 sidecar、损坏 JSON、schema 过期、3 本书、中文书名/路径、0 实体各 1 例。
- 幂等：同输入两次输出字节相同；`--dry-run` 零写入。
- 只写 `融合/`：用临时工作区断言 `拆文库/` 与 `.oh-story/analysis/` 的 mtime/哈希不变。

**真机（受控）**
- 两本 800+ 章样本（可用 `~/.capy/work/fusion-lab` 的产物做夹具）跑出三张表与冲突清单，每条带 `书名 + 路径 + 行号`。
- 语义 1 批（如人物前 20 人）能完成并写入，上下文不超过 §8 预算。
- 中断后按 `_progress.md` 续跑，不重复已完成批次。

**性能与边界**
- 两本各 2 万实体时，对比 < 2s（本机 i7 基准）。
- `pnpm verify` 全绿；新增文件进 `manifest.json` 后 `check-dsh-miaowu-parity` 通过；不新增 DSH 边界违规（`dsh:boundary`）。

## 11. 实施顺序

| 里程碑 | 内容 | 预估 |
|---|---|---|
| M1 | `fusion_compare.mjs` + 单测 + fixture；manifest 更新；`/fusion` SKILL.md 骨架（Phase 0–2） | 1 个工作日 |
| M2 | 语义批次模板与 `_progress.md` 协议；三张表填写规范；Phase 3–5 与 worldbuilding/story-long-write 的交接文 | 1 个工作日 |
| M3（可选） | 工作台融合面板：读 `冲突清单.json` + 决策记录，只读展示与手动确认 | 2–3 个工作日 |

## 12. 未决问题

1. 产物目录用工作区级 `融合/{slug}/`（推荐），还是书内 `{新书}/设定/_融合/`？
2. 首版是否要求先 `/story-import` 每本旧书？（推荐：不要求，只读拆文库 + sidecar；导入作为可选增强。）
3. `/fusion` 是否需要出现在 `/story` 的查询/路由话术里？（推荐：不改上游资产，只在 fork 文档与技能描述里出现。）
