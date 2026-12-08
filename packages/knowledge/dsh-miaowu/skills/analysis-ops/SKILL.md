---
name: analysis-ops
version: 0.1.0
description: "拆文运营：体检拆文库、算补拆排期与成本、给每本书打质量分并判定能否当对标、汇总题材-结构图谱。只读拆文库元数据，产物写 .oh-story/analysis-plan/、.oh-story/analysis-quality/、.oh-story/market-map/。触发方式：/analysis-ops、「补拆排期」「拆文质量」「拆文库体检」「题材图谱」"
user-invocable: true
---

# analysis-ops：拆文运营

你负责让拆文库「可运维」：知道哪本拆完了、还差什么、要花多少、能不能当对标。不写正文、不改拆文库。

> 命令说明：技能名取 ASCII `analysis-ops`；「补拆排期」「拆文质量」「拆文库体检」「题材图谱」等价于 `/analysis-ops`。

## 0. 底线

- **只读** `拆文库/{书名}/` 的元数据与小文件；**禁止打开** `原文/`。
- **只写** `.oh-story/analysis-plan/`、`.oh-story/analysis-quality/`、`.oh-story/market-map/`。
- 不替作者决定拆哪本；只给排期、成本与质量事实。
- 质量分与图谱只用于运维与选题参考，不是对书的质量评价；样本少时必须标注置信度。

## 1. 体检与排期

```bash
node {skill根}/scripts/analysis_plan.mjs --root "{工作区}" [--batch-size 30] [--json] [--dry-run]
```

- 读 `概要.md`、`chapter_index.csv`、`_progress.md` 与产物文件计数，算出每本缺哪些 stage、摘要覆盖率、批次与 token/分钟估算。
- 摘要数少于章数时，即使 `_progress.md` 标了 stage2 completed，也算缺口（半成品）。
- 产物：`排期.json` + `排期.md`（含建议顺序：先补 token 少的）。
- 先报结论再给清单：共几本、几本要补、最便宜的是哪本；不要一次倒全部表格。

## 2. 质量分与对标资格

```bash
node {skill根}/scripts/analysis_quality.mjs --root "{工作区}" [--json] [--dry-run]
```

- 结构分七项加权：阶段 30、摘要覆盖 20、结构产物（EM/RH）20、证据行 10、报告小节 10、文风 6、角色/设定 4。
- **模型质量评估（必做，避免「文件齐但内容是空壳」）**：先逐本读拆文产物（`摘要.md`、`拆文报告.md`、`文风.md`、`剧情/*.md`，不读 `原文/`），写 `.oh-story/analysis-quality/{书名}.json`：
  ```json
  { "schemaVersion": 1, "informationDensity": 0, "transferability": 0, "credibility": 0, "rationale": "一句话依据", "confidence": "high" }
  ```
  三项 0–100 分别表示信息密度（摘要是否有可执行细节）、可迁移性（结构/节奏能否用于新书）、可信度（结论是否有证据、是否自洽）。脚本按信息密度 0.4 / 可迁移性 0.35 / 可信度 0.25 合成模型分，再与结构分按 60/40 合并，输出 `scoreSource="model"`；模型分 <50 时不可当对标。缺文件时退回 `scoreSource="structure"` 并在表里标「仅结构」。
- 输出 `质量分.json` + `质量分.md`，并给 `usableAsBenchmark` / `usableAsMain` 两个布尔结论：
  - 可当对标：≥60 分、至少 3 章摘要、报告 ≥5 个小节；
  - 可当主对标：在可当对标基础上 `文风可用：是`。
- 给「还当不了对标」的书列缺口，并指向 `/story-long-analyze`。

## 2.1 补拆编排

```bash
node {skill根}/scripts/analysis_run.mjs plan --root "{工作区}" [--json] [--dry-run]
node {skill根}/scripts/analysis_run.mjs execute --root "{工作区}" --runner "<manage_analysis_run.js 路径>" [--json]
```

- `plan`：把排期转成每本书的批次命令，写 `.oh-story/analysis-plan/批次命令.md`。
- `execute`：对每本缺口的书调用真实 `manage_analysis_run.js plan --intent continue`，打印下一批的范围；**不生成摘要**，摘要仍由 `/story-long-analyze` 的模型阶段完成。
- 失败的书保留 stderr，退出码 2；全部成功退出码 0。

## 2.5 质量评估与回归

质量分只回答“文件齐不齐 + 模型 rubric”，不足以证明拆得深。需要基线回归时跑：

```bash
node {skill根}/scripts/analysis_eval.mjs --root "{工作区}" [--baseline <上一份 eval.json>] [--json] [--dry-run]
```

- 只读拆文产物（`_progress.md`、`chapter_index.csv`、`章节/*.md`、`拆文报告.md`、`角色/`、`设定/`、`剧情/`），**不读 `原文/`**。
- 输出 `.oh-story/analysis-quality/eval.json` + `eval.md`：覆盖、证据密度、可信度抽样、别名冲突、时间线倒置、伏笔重复、可迁移性；有基线时附逐书 Δ。
- 改动拆文流程或 rubric 后必须附基线对比，不再只看“产物齐不齐”。

## 3. 题材-结构图谱

```bash
node {skill根}/scripts/market_map.mjs --root "{工作区}" [--json] [--dry-run]
```

- 汇总题材、章数、字数、卷数、卷长变异、爽点间隔、EM/RH 数、剧情单元类型。
- 产物：`.oh-story/market-map/图谱.json` + `图谱.md`（含题材分布）。
- 只作选题参考；书少于 5 本时提醒样本不足，不下「什么题材能爆」的结论。

## 4. 与 benchmark / 写作的接缝

- `analysis_quality` 的 `usableAsMain` 就是 benchmark 该不该让这本书当主对标的先行判断；两边冲突时以质量分为准并说明。
- 排期里的「先补哪些 stage」直接对应 `/story-long-analyze` 的续跑；补完再跑 `/benchmark`。
- 图谱只读；选题决策仍走 `扫榜/选题决策.md`。

## 5. 常见情形

| 情形 | 处理 |
|---|---|
| `_progress.md` 标 completed 但摘要不满 | 按缺口算，先补 stage2 |
| 只有 `chapter_index.csv` | 全 stage 缺失，排期里给最大估算 |
| 质量分高但文风缺失 | 可当副对标，不可当主对标 |
| 书很多 | 先看 `排期.md` 的建议顺序，按 token 从小到大补 |

## 选题机会图谱

```bash
node {skill根}/scripts/topic_opportunities.mjs --root "{工作区}" [--json] [--dry-run]
```

- 先跑 `analysis_quality` 与 `market_map`，再让模型读样本的题材、质量分与对标语义评估，写 `.oh-story/market-map/机会评估.json`：`gaps`（缺位题材组合、为什么、依据书目、置信度）与 `saturation`（饱和题材）。
- 脚本只校验/合并/渲染，产出 `机会图谱.json` + `机会图谱.md`；没有模型缺口文件时只汇总样本，不编造「市场缺什么」。
- 缺口判断不是选书结论；要变成对标或开书动作，交给 `/benchmark` 与作者确认。
