# 小说功能加固路线图

> 依据 2026-12-08 的小说功能审计：技能/流程层厚、状态层薄、收尾链不强制、拆书质量无度量、交付只有清单。
> 本路线图只覆盖**小说工作台**，不改短剧 / 游戏 / 视频；所有批次沿用仓库规则：`pnpm verify`、真实 `dsh web` 受控冒烟、知识 manifest 重建、独立提交。

## 0. 完成定义

每个批次做完必须同时满足：

- [x] 设计写入本文件对应小节，接口与状态文件有 schema 版本。
- [x] 旧数据可读：新增字段可选，读取时归一化，不批量改用户文件。
- [x] 单测覆盖正常路径、坏数据、边界与旧格式。
- [x] `pnpm verify` 全绿；`docs/FORK-FEATURES.md` 与相关 SKILL 更新。
- [x] 真实 `dsh web` 冒烟：面板能打开、数据来自真实文件、无 pageerror/console error。
- [x] 单独提交并推送，提交信息写清用户可见行为。

## 1. 状态台账（P1，底座）

**要解决的问题**：角色、地点、势力、规则、时间线现在只存在于 markdown；一致性引擎用正则把文档再解析一遍，自由文本一多就漏。所有下游（一致性、蓝图、审阅、发布）都在重复“让模型重新读文档”。

**目标**：给每本书一份可确认、可追溯、可增量更新的结构化状态；markdown 仍是作者可读视图，台账是机器可用的规范状态。

### 1.1 数据模型

存放：`.oh-story/state/{book}.json`（插件管理，随工作区；不写 `~/.dsh`）。

```json
{
  "schemaVersion": 1,
  "book": "长夜行",
  "entities": [
    {
      "id": "char-linyuan-3f2a",
      "type": "character",
      "name": "林远",
      "aliases": ["小远"],
      "status": "active",
      "firstChapter": 1,
      "lastChapter": 37,
      "fields": { "goal": "找回妹妹", "faction": "faction-qingyun" },
      "evidence": [{ "path": "长夜行/正文/第1章 雨夜.md", "line": 3, "quote": "林远把铜钥匙按在桌上" }]
    }
  ],
  "relations": [
    { "id": "rel-linyuan-laoren-1a2b", "from": "char-linyuan-3f2a", "to": "char-laoren-9c1d", "kind": "师徒", "sinceChapter": 3, "status": "active", "evidence": [] }
  ],
  "rules": [
    { "id": "rule-key-once-7e4f", "title": "铜钥匙只能开门一次", "scope": "world", "evidence": [] }
  ],
  "events": [
    { "id": "evt-ch12-...", "chapter": 12, "storyTime": "第三日黄昏", "participants": ["char-linyuan-3f2a"], "location": "loc-old-house-2b3c", "summary": "林远第一次开门", "evidence": [] }
  ]
}
```

- `id` 稳定：`{type}-{slug}-{hash8}`；改名/别名不换 id。
- 所有证据复用 `evidence-anchor.ts`：path + quote + 行号 + 上下文哈希；读取时重定位，失效标 stale。
- `status`：实体 `active | dead | missing | sealed`；关系 `active | broken | secret`；规则 `active | broken | retired`。
- 旧数据：首次读取时从 `设定/` 与 `追踪/_tracking-state.json` 生成“待确认草案”，不直接覆盖。

### 1.2 工具与面板

- 新工具 `oh_story_state`：
  - `op:"prepare"`：读一章正文 + 现有台账，返回候选实体/关系/事件与已有冲突，要求逐字证据。
  - `op:"submit"`：校验证据逐字存在、id 合法、引用实体存在；写台账；返回新增/更新/冲突。
  - 不提供 `delete`；实体废弃用 `status`，保留历史。
- 新路由 `/oh-story/state-ledger`：GET 台账 + 冲突摘要；POST `apply`/`reject` 候选（作者确认）。
- 新工作台面板「设定台账」：实体卡（别名、首末章、状态、证据）、关系列表、时间线、未决冲突；每条可跳证据行。
- 面板默认只读；写操作必须 `confirm: true`，与候选/伏笔同样的作者确认模型。

### 1.3 一致性引擎接台账

保留现有 3 条确定性规则，新增按台账驱动的检查：

- [x] `character-state`：已死亡/失踪角色在本章行动或说话（P1）。
- [x] `character-location`：同一章内角色被登记在两个地点（P2）。
- [x] `relation-asymmetry`：同一对实体登记冲突关系（实现名 `ledger-relation`，P2）。
- [x] `rule-violation`：不由台账关键词硬判；active 规则注入语义审阅 prepare，由模型逐条判断并附证据。
- [x] `timeline-order`：事件发生在角色死亡章之后（实现名 `ledger-timeline`，P2）。
- [x] `alias-drift`：同一别名指向多个实体（实现名 `ledger-alias`，P2）。

规则只报“台账与正文可对照”的冲突；台账没有的事实不猜，交给语义审阅。

### 1.4 迁移与验收

- [ ] 用 3 本已有拆文/设定样本生成台账草案，人工确认至少 1 本（草案已生成到 `~/.capy/work/analysis-eval/state-drafts/`，待作者确认）。
- [ ] 实体/关系抽取对样本的召回 ≥ 90%（以证据行为准），坏数据不崩。
- [ ] 干净章节 0 条 P1 假阳性；故意构造的 6 类冲突各命中 1 条。
- [x] 「设定台账」面板真实 `dsh web` 冒烟通过。

## 2. 收尾链门禁（P2）

**要解决的问题**：五步收尾链只是状态投影；P1 未清、伏笔逾期、审阅未提交都不会阻止“本章完成”。

### 2.1 门禁判定

新增 `chapter-gate.ts`，输入书/章，输出：

```json
{
  "chapterPath": "长夜行/正文/第12章 ....md",
  "status": "pass | warn | block",
  "reasons": [
    { "code": "p1-open", "severity": "block", "message": "还有 2 条 P1 finding 未关闭", "path": "...", "line": 5 }
  ],
  "checkedAt": "..."
}
```

判定表：

| 条件 | 级别 | 动作 |
| --- | --- | --- |
| 本章 P1 finding open/regressed | block | 跳到语义审阅 |
| 本章证据 stale 且 finding 为 P1 | block | 先修证据或忽略 |
| tracking `last_committed_chapter` < 本章 | block | 提交追踪 |
| 语义审阅缺失 | warn | 提示提交 |
| 伏笔到期未判断 | warn | 打开伏笔面板 |
| 伏笔逾期（计划章 < 当前章） | warn | 打开伏笔/线索 |
| P2/P3 finding | warn | 可继续 |
| 对标过期 | warn | 重跑基准 |

### 2.2 执行点

- [x] 新路由 `/oh-story/chapter-gate?book=&chapter=`，只读。
- [x] 创作索引每本加 `gateStatus`；「创作总览」显示 block/warn。
- [x] 正文保存后的写后提醒附带即时 gate 结果；不阻断保存。
- [x] `oh_story_chapter_gate` 工具：模型在宣布“本章完成”前必须查一次。
- [x] 作者显式覆盖：`POST /oh-story/chapter-gate/override`，必须 `confirm: true` + `reason`，写 `.oh-story/gates/overrides.jsonl`，面板可查。
- [x] 不做自动改稿、不自动提交追踪；门禁只给判定与入口。

### 2.3 验收

- [x] P1 未清 → block；清掉 → pass。
- [x] 过期伏笔 → warn；作者覆盖 → warn + override 记录。
- [x] 门禁结果与真实 `dsh web` 面板一致；无 pageerror。

## 3. 拆书质量评估（P3）

**要解决的问题**：质量分是模型自己写 0–100，再与结构分加权；没有抽样复核与回归，无法证明“拆得深”。

### 3.1 固定评估集

- [x] 选 3 本本地 e2e 样本（仙逆/希灵帝国/希灵帝国-补拆，不入库；只记录书目哈希与指标）。
- [ ] 每本人工写一份“最低可接受答案”清单：关键角色、主线阶段、爽点节奏、文风特征、伏笔回收。
- [x] 评估集放 `~/.capy/work/analysis-eval/`，仓库只放脚本与匿名基线数字。

### 3.2 指标

脚本 `analysis_eval.mjs`（只读拆文库，禁止读原文）：

| 指标 | 口径 |
| --- | --- |
| 覆盖 | Stage 完成数、摘要数/章数、报告小节数、角色/设定文件数 |
| 证据密度 | 每千字结论里带 locator/引用的比例 |
| 自洽 | 别名冲突、关系不对称、时间线倒置、伏笔重复登记 |
| 信息密度 | 模型按固定 rubric 打分（0–100），附一句依据 |
| 可迁移性 | 基准卡/任务包是否真的用到该书的参数与结构 |
| 可信度 | 结论能否在原文章节定位（抽样 20 条） |

输出 `.oh-story/analysis-quality/eval.json` + `eval.md`；与基线对比，给出回归/提升。

### 3.3 验收

- [x] 3 本样本可重复跑出同一组确定性指标。
- [ ] 模型 rubric 与人工抽样至少 1 轮校准，记录分歧。
- [x] 任何“拆书质量提升”的改动必须附基线对比，不再只看文件齐不齐。

## 4. 交付格式（P4）

**要解决的问题**：`publishing` / `finalize` 是清单，没有真正的 EPUB/DOCX/平台格式校验。

### 4.1 导出

- [x] `export-epub.ts`：EPUB 3（zip：mimetype、container.xml、OPF、NAV、XHTML 章节），可选 PNG/JPEG 封面。
- [x] `export-docx.ts`：最小 OOXML（document.xml、styles），章节标题分页。
- [x] `export-txt.ts`：平台友好纯文本（章节分隔、无 markdown）。
- [x] 自写 store-only ZIP writer，不引第三方依赖；单次导出上限 4M 字，超出直接拒绝。
- [x] 路由 `/oh-story/delivery/export`（`confirm: true`）与 `format-check`；产物写 `书/发布/`，不覆盖已有文件。

### 4.2 平台格式检查

| 平台 | 检查 |
| --- | --- |
| 起点 | 章名格式、单章字数、段落缩进、无 markdown |
| 番茄 | 章名、字数区间、段落长度、标题/正文分离 |
| 七猫 | 同上 + 章节连续性 |
| 晋江 | 段落、标点、标题格式 |
| 知乎盐选/小程序 | 短篇模板、导语长度、付费断点标记 |

- [x] `format-check` 输出 `pass | warn | fail` 与逐条位置。
- [x] `publishing` SKILL 改为调用 `oh_story_delivery` 并读取结果，不再只写清单。

### 4.3 验收

- [ ] EPUB 通过 `unzip -t` 与 XML 解析；阅读器人工确认（自动验收已完成）。
- [ ] DOCX 通过 `unzip -t` 与 `document.xml` 解析；LibreOffice/Word 打开（未人工确认）。
- [x] 平台检查对构造的坏样本给出 fail，对干净样本给出 pass。
- [x] 真实 `dsh web` 导出面板冒烟（EPUB/DOCX/TXT 三格式导出；zip -t 与 XML 解析通过）。

## 5. 顺序、依赖与提交

1. **S1** 台账 schema + 只读面板 + 迁移草案。
2. **S2** 一致性规则接台账。
3. **S3** 门禁服务 + 面板 + 覆盖记录。
4. **S4** 拆书评估脚本 + 基线。
5. **S5** EPUB/DOCX/TXT + 平台检查。

依赖：S3 依赖 S1/S2 的台账与 finding 状态；S4 独立；S5 独立但最后做，避免过早陷入格式细节。每批单独 verify + 冒烟 + 提交。

## 6. 风险与边界

- **台账与 markdown 双份事实**：台账只存“已确认”的结构，markdown 仍是作者视图；冲突时以台账 + 证据为准，面板显示差异，不静默改稿。
- **模型抽取错误**：所有条目必须逐字证据 + 作者确认；抽取失败只报缺口，不补编。
- **门禁过度阻断**：block 只用于 P1/证据失效/tracking 断裂；其余 warn；作者可覆盖并留痕。
- **导出格式**：先做最小合法 EPUB/DOCX，不追求排版精美；平台规则以官方最新要求为准，脚本只做可核验的格式项。
- **评估样本版权**：样本与原文不入库，仓库只保留匿名指标与脚本。

## 7. 明确不做（本轮）

- 跨书/系列状态合并写入（只读跨书总览已在第 9 节补上）。
- 读者评论、平台后台数据接入。
- 多章批量自动重写与自动发布。
- 用关键词替代模型判断；台账抽取也不靠关键词硬猜。

## 8. 待办总表

### S1 状态台账

- [x] schema + 读写 + 归一化 + 旧数据草案
- [x] `oh_story_state` prepare/submit
- [x] `/oh-story/state-ledger` 路由
- [x] 「设定台账」面板
- [ ] 3 本样本迁移与验收（3 本草案已生成到 `~/.capy/work/analysis-eval/state-drafts/`，待作者逐本人确认）

### S2 一致性

- [x] 台账规则（确定性五类；规则违反交语义审阅）
- [x] 证据锚点接入（台账 evidence 走锚点解析）
- [x] 冲突去重与忽略（finding id 去重 + consistency-snooze）
- [x] 假阳性/命中测试

### S3 门禁

- [x] `chapter-gate.ts` + 路由
- [x] 创作索引 gateStatus
- [x] 写后提醒 + 工具
- [x] 覆盖记录与面板
- [x] 真实面板冒烟

### S4 拆书评估

- [ ] 评估集与最低答案清单
- [x] `analysis_eval.mjs`
- [ ] rubric 校准（需要作者抽样确认）
- [x] 基线报告（脚本输出 eval.json/eval.md，支持 --baseline 回归）

### S5 交付

- [x] ZIP writer（store-only，不引第三方依赖）
- [x] EPUB / DOCX / TXT
- [x] 平台格式检查（起点/番茄/七猫/晋江/知乎）
- [x] 导出路由与发布面板
- [ ] 阅读器人工确认（zip/XML 已自动验收）

## 9. 10 方向加固切片（2026-12-09）

| # | 方向 | 状态 | 交付 |
| --- | --- | --- | --- |
| 1 | 台账草案审批流 | 完成 | `createStateLedgerDraft` / `load` / `apply` / `reject`，草案落 `.oh-story/state/drafts/{book}.json`；面板展示草案与历史；apply 仍逐字校验 quote |
| 2 | 全书门禁与任务链 | 完成 | `buildBookGate` 最多 500 章；`oh_story_chapter_gate` 省略 chapter 返回全书总览；「全书门禁」面板 |
| 3 | 结构化例外/抑制 | 完成 | `.oh-story/consistency-exceptions.json`；按实体整条跳过；一致性面板「登记例外」 |
| 4 | rubric 校准与回归门禁 | 完成（人工校准待作者） | `analysis_eval.mjs --answers` 输出 `calibration` 与 markdown「人工校准」段；`analysis-ops.test.mjs` 覆盖 |
| 5 | 交付成品化 | 完成 | 书名/作者/简介/语言、章节范围、卷名进入 EPUB/DOCX/TXT；路由与工具透传 |
| 6 | 阅读器兼容矩阵 | 自动验收完成，人工打开待做 | [DELIVERY-COMPATIBILITY.md](DELIVERY-COMPATIBILITY.md)；ZIP/XML/容器结构自动校验，阅读器保持 ⬜ |
| 7 | 性能与增量 | 完成切片 | 全书门禁批量 200 章 < 4s 回归测试；500 章上限；不再逐章读全书审阅记录 |
| 8 | 台账版本化与手工编辑 | 完成 | 写前快照到 `.oh-story/state/history/{book}/`；版本列表与回滚；面板历史 UI |
| 9 | 系列/跨书连续性 | 只读切片完成 | `buildCrossBookOverview` 汇总各书台账，标出同名实体与状态冲突；不合并、不写文件 |
| 10 | 读者留存/节奏模拟 | 启发式切片完成 | `buildRetentionReport` / `oh_story_retention` / 「留存体检」面板；开篇钩子、对白密度、段落长度、结尾钩子、篇幅打分；不代表真实读者数据 |

未做：跨书合并写作、真实读者数据、人工阅读器打开、S1 三本草案逐本人确认、S4 人工答案清单与 rubric 抽样。100 章以上真实书稿的整书门禁耗时与面板滚动体验仍需真机复核。

## 10. 下一阶段：全书编舞器 v1（2026-12-09）

- [x] `buildBookPlan` 把全书门禁、到期伏笔、待关闭线索编译成逐章任务链（完成/待办/阻止）。
- [x] `GET /oh-story/book-plan`、`GET /oh-story/book-plan/impact`、`POST /oh-story/book-plan/export`（`confirm: true`，只写 `.oh-story/book-plan/{book}.md`）。
- [x] `oh_story_book_plan` 工具：省略 chapter 返回任务链，传入 chapter 返回下游影响。
- [x] 「全书编舞」面板：逐章任务、下游影响、导出任务链。
- [ ] 真正按任务图批量执行/断点续跑（当前只编译计划与导出，不自动改写）。
- [ ] 基于正文改动的精确影响分析（当前按章节顺序与任务类型估算）。

## 11. 下一阶段：Prose Git v1（2026-12-09）

- [x] 章节目录级分支：`create` 记录当前章节哈希基线，`commit` 只写分支记录。
- [x] 三方检查：base/main/branch；主稿未动快进，双方都动报冲突，不自动猜测。
- [x] `preview` / `apply`：apply 必须 `confirm: true`，每个冲突显式选 `branch` / `main`，应用前重读主稿拒绝并发覆盖。
- [x] 工具 `oh_story_prose_branch`、路由 `/oh-story/revisions*`、「稿件分支」面板。
- [ ] 行级三方合并与冲突块标记（当前按整章选择，不做行级自动合并）。
- [ ] 分支 diff 视图与变更集审阅批注联动（当前只列可合并/冲突文件）。

## 12. 下一阶段：审阅管线 2.0 v1（2026-12-09）

- [x] 合并确定性规则与语义审阅 findings，统一 key、等级、证据与出现次数。
- [x] 置信度按证据锚点（current/moved/stale）与复发次数估算；排序 = 等级 + 置信度 + 复发 - 反馈降权。
- [x] 作者反馈原因 `false-positive` / `wont-fix` / `style` / `deferred`，写 `.oh-story/review-feedback.json`，同一签名只降权不删除审阅记录。
- [x] 工具 `oh_story_review_pipeline`、路由 `/oh-story/review-pipeline*`、「审阅管线」面板。
- [ ] 真正多阶段编排（抽取→规则→语义→裁判）与审阅预算/失败降级（当前合并两阶段结果，不代替模型审阅）。
- [ ] 置信度校准基准（需要人工标注集）与误报分类统计导出。
