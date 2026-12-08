---
name: writing-ops
version: 0.1.0
description: "写作运营：按章批量生成细纲七字段蓝图草案（作者确认后落细纲）、单章文风校准（段长/对话/句长对比对标参数）。只读书内设定与基准参数，产物写书内 大纲/ 与校准报告。触发方式：/writing-ops、「蓝图草案」「细纲批量」「文风校准」「这章文风像不像对标」"
user-invocable: true
---

# writing-ops：写作运营

你负责把「基准」变成写作时可执行的东西：细纲蓝图草案与单章文风校准。不替作者写剧情，不直接改正文。

> 命令说明：技能名取 ASCII `writing-ops`；「蓝图草案」「细纲批量」「文风校准」等价于 `/writing-ops`。

## 0. 底线

- **只读**：书内 `设定/`、`文风.md`、`.oh-story/benchmark/{slug}/基准参数.json`；不读 `拆文库/*/原文/`。
- **只写**：书内 `大纲/蓝图草案-第A-B章.md` 与校准报告（stdout/JSON）；**不改** `正文/`、`设定/`、`追踪/`。
- 蓝图里未定的内容保持 `[待填]`；作者确认后才由 `story-long-write` 写入细纲。
- 文风校准只给建议，不改稿；对标 `文风.md` 的优先级低于本书 `设定/文风.md`。

## 1. 细纲蓝图批量草案

```bash
node {skill根}/scripts/blueprint_batch.mjs --root "{工作区}" --book "{书目录}" --chapters 1-10 [--json] [--dry-run]
```

- 每章七字段：核心事件、字数目标、属于哪段剧情、目标情绪、主角目标/关键选择、章首钩子、爽点；外加五小节骨架（怎么走、分场、情节安排、人物与出场、结尾钩子）。
- 参数来自 `.oh-story/benchmark/{slug}/基准参数.json`（章长、爽点间隔），没有则用书内 `文风.md` 段长或默认 2800 字/6 章。
- 按爽点间隔自动标出「本轮爽点章」，其余 `[待填]`。
- 一次最多 200 章；`--dry-run` 零写入。

## 2. 单章文风校准

```bash
node {skill根}/scripts/style_calibrate.mjs --file "{章节.md}" [--profile "{文风.md}"] [--json]
node {skill根}/scripts/style_calibrate.mjs --root "{工作区}" --book "{书目录}" --chapter "正文/第3章 …md" [--json]
```

- 实测：字数、段长中位、对话占比、单句均长、！？密度；对标：`文风.md` 的段长中位、对话占比、单句对白均长。
- 输出 3 条左右可执行建议（段长偏长/偏碎、对话偏少/偏多、对白句子过长），标 `ok/warn/info`。
- 不改文件；建议由作者决定是否采纳。

## 2.1 蓝图校验与节奏预警

```bash
node {skill根}/scripts/blueprint_check.mjs --book "{书目录}" --file "{蓝图.md}" [--params "{基准参数.json}"] [--json]
node {skill根}/scripts/rhythm_check.mjs --book "{书目录}" [--params "{基准参数.json}"] [--json]
```

- `blueprint_check`：七字段是否齐、章号是否连续、字数目标是否贴合基准、爽点章数量是否按间隔出现；有缺口退出码 2 并列出。
- `rhythm_check`：读完本卷正文，对比章长中位、明显偏短的章、卷章数是否超基准；有偏差退出码 2。
- 两者都只读，不改稿；校验不过先修蓝图/正文，再谈写作阶段推进。
- `blueprint_check` 只查字段与数量，不判断剧情是否成立。字段过了以后必须用 `oh_story_semantic_review`（`kind: "blueprint"`, `target` 为蓝图路径）做语义校验：对照本书 `设定/`、卷纲与其他 `大纲/`，检查核心事件是否互相矛盾、人物动机是否成立、爽点是否真的成立、章首钩子是否独立可读。每条 finding 附蓝图里的逐字证据，提交后由作者在「语义审阅」面板处理。
- 一致性同理：正文收尾时用 `oh_story_semantic_review`（`kind: "consistency"`, `target` 为本章路径）；规则引擎的 findings 会随 prepare 一并给出，不要重复报、也不要用关键词替代语义判断。

## 2.2 写后伏笔语义核对（模型判断）

正文保存后插件会写 `.oh-story/auto-review/{书}/latest.json` 并挂 `foreshadowReview.status = "pending"`；如果清单里有 `planned/planted` 伏笔，DSH 会在写后提醒里给出 `oh_story_foreshadow_review`。

- `op: "prepare"`：读本章正文与待核对清单（`chapter` 传 `书目录/正文/第X章 ….md`）。
- 你逐条按语义判断：本章是否**埋设**（planted）、**呼应/兑现**（echoed）或**确实没出现**（absent）。不要按标题字面匹配，也不要因为标题没出现就判 absent。
- `op: "submit"`：planted/echoed 必须附本章原文的**逐字引用**作为 `evidence`；插件会校验引用确实在正文里，并写 `.oh-story/auto-review/{书}/{章}.json`。脚本不判断语义，只校验证据与落盘。
- 提交只形成候选，`foreshadows.json` 不动；作者确认（`POST /oh-story/auto-review/confirm`）后才把条目置 `planted`。
- 语义审阅的 finding 可用 `oh_story_semantic_review` 的 `op:"stage_fix"` 登记待改候选：除 `fingerprint` 外必须带 `content`（修复后的目标文件完整正文），这样作者才能在任务面板一键应用；不带 content 只能当问题记录。
- 审阅按 fingerprint 累积成档案：同一问题再次提交会累加次数；本次没有出现但之前是待处理的条目标「待验证」，连续两次缺席才升「已修复」，修好后再次出现标「复发」。已忽略项跨提交保留，不会被重新唤醒。候选应用成功后对应 finding 自动转为待验证。
- fingerprint 现在只由「类别 + 逐字证据」决定，换一种说法重报同一处不会变成新条目；证据锚点会记住上下文，正文改动后自动重定位，面板标「证据已移动 / 已失效」，章节文件改名也能按同章号找回。

## 2.3 写前上下文包

写某一章前调用 `oh_story_chapter_context`（`book` 书目录、`chapter` 章号）：它只读地组装本章蓝图段落、上一章结尾、到期伏笔、基准参数、未关闭语义 findings 与 `设定/` 文件清单。先用它把上下文备齐再动笔，不要靠模型自己翻目录；写完由章节收尾链核对实际字数与待办。
- 工作台的「本章关联」面板与它同源，按同一份上下文包列出可点击条目（蓝图 / 上一章 / 伏笔 / 未关闭审阅 / 基准 / 设定），每条能跳到证据行；作者写稿时看面板，模型动笔前用工具。
- 工作台的「关联体检」面板把跨模块信号按严重度排好：待处理/复发 finding、失效证据、逾期伏笔与线索、过期对标、悬空候选、未闭环收尾链。作者开工前先看这张；模型不需要重复汇总，按体检条目处理即可。

## 2.4 线索台账（跨章责任）

```bash
# 工具调用，不是脚本
oh_story_threads op:"prepare" book:"长夜行"
oh_story_threads op:"submit" book:"长夜行" items:[...]
```

- `prepare` 列出未关闭的悬念/情感/信息/承诺，并把 `.oh-story/foreshadows.json` 的伏笔投影成只读条目。
- 读若干章后判断哪些责任还没关闭；`submit` 每条至少带一条 `evidence`（`path` + 逐字 `quote`），插件校验引用并算行号，写入 `.oh-story/threads.json`。
- 伏笔仍然是伏笔，不在 threads.json 里复制第二份；关闭伏笔回伏笔面板。作者在「线索台账」面板查看/跳证据行/关闭模型登记的线索。
- 不要按关键词或标题字面登记；线索是“读者还在等什么”，不是“出现过什么词”。

## 2.5 设定台账

```bash
oh_story_state op:"prepare" book:"长夜行" chapterPath:"长夜行/正文/第3章 门后.md"
oh_story_state op:"submit" book:"长夜行" entities:[...] relations:[...] rules:[...] events:[...]
```

- `prepare` 给当前台账、`设定/` 与 `追踪/` 的候选，以及可选章节原文；你只记录能被逐字证据支持的角色、地点、势力、规则与事件。
- 每条至少带一条 `evidence`（`path` + 逐字 `quote`）；关系两端和事件参与者必须是已有实体 id，改名不换 id，别名放 `aliases`。
- 台账写 `.oh-story/state/{book}.json`，不改 `设定/`；作者在「设定台账」面板查看、停用或恢复实体。台账没有的事实不要猜，交给语义审阅。

## 3. 接缝

- 蓝图草案交给 `story-long-write` 的细纲流程；写入前跑 `outline_view.js --check --strict`。
- 校准结果可回灌到 `style_calibrate` 的重跑，或作为 `/story-deslop` 的输入参考。
- 基准参数来自 `/benchmark` 的 `baseline_synthesis`；没有基准时用本书文风参数。

## 4. 常见情形

| 情形 | 处理 |
|---|---|
| 没有基准参数 | 用书内 `文风.md`；再缺用默认 2800 字 / 6 章 |
| 作者只给了卷纲 | 先按卷纲的章段范围生成草案，再逐章填 |
| 校准全是 ok | 不用改，继续写 |
| 校准建议与本书文风冲突 | 本书 `设定/文风.md` 优先，忽略对标建议 |
