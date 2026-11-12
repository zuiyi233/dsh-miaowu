# dsh-miaowu 全局提示词（AGENTS.md）

> 本文件是本仓库（`E:\dsh-miaowu`）内所有 Agent 协作的最高项目指令。
> 优先级：用户实时指令 > 本文件 > 仓库文档/规格（`docs/`、`README` 等）。

## 0. 遇到问题先查手册（强制）

动手排查 DSH 宿主、插件、会话、工具链问题之前，**先查本地手册**，不要凭经验猜：

- 手册位置：`参考项目/dsh-handbook-main/`
- 速查入口（按顺序看）：
  1. `参考项目/dsh-handbook-main/llms.txt` —— 全书索引，先定位章节；
  2. `参考项目/dsh-handbook-main/docs/faq.md` —— 39+ 真实问答，`unknown tool ""` 等已有根因；
  3. `参考项目/dsh-handbook-main/docs/cheatsheet.md` —— 一页速查卡；
  4. 按需读对应章节：安装 `02-quickstart.md`、profile/插件机制 `03-profiles.md`、插件开发 `04-plugin-dev.md`、工具与上下文 `08-tools-context.md`、已知缺陷 `12-limitations.md`、安全沙箱 `13-security.md`、复杂实案 `10-complex-cases.md`。
- 手册是在线文档站 + PDF 的本地克隆（`Electricitysheep/dsh-handbook`，当前 `81dbd99`），比官方文档多一层“从零上手 + 社区实测坑位”。
- 只有手册里没有、或手册方案已验证无效时，才进入宿主源码（`C:/Users/Administrator/AppData/Roaming/npm/node_modules/@deepseek-ai/dsh/`）实证排查，并在结论里注明“手册未覆盖”。

## 1. 项目定位（一句话）

`dsh-miaowu` 是 `oh-story-dsh`（`upstream = https://github.com/zenstory-ai/oh-story-dsh.git`）的授权 fork，
`origin = https://github.com/zuiyi233/dsh-miaowu.git` 为准，上游只作历史来源。
插件注册名 `dsh-miaowu`，npm 包 `@dsh-miaowu/dsh`。`oh-story` 前缀的路由/工具/目录是**保留的功能引用**，不要误当品牌名改掉。

### 发布与 tag

- 版本号看 `packages/dsh-plugin/package.json`（根 `package.json` 要一致），当前源码 0.1.25。npm 包 `@dsh-miaowu/dsh` **尚未发布**（registry 返回 404），GitHub Release 目前只有 `v0.1.16` 预构建包，0.1.17 – 0.1.25 只能源码构建。CHANGELOG 的 [0.1.20] – [0.1.24] 五节是上游版本记录（撞号约定只改题了撞车的 [上游 0.1.19]），fork 版本号从 0.1.25 起避开。
- fork 的发布 Tag 一律 `miaowu-vX.Y.Z`，**不要复用上游 `v*` Tag**。`scripts/release.mjs` 只接受这个前缀，并会拒绝缺少 fork 入口（`packages/dsh-plugin/src/services/index.ts` 与 `createDshMiaowuSkillProvider`）或源提交不在 `main` 上（源提交必须是 `main` 的祖先，通常就是 `main` 顶端）的发布。
- 打 Tag 前先跑 `node scripts/release.mjs check --tag miaowu-vX.Y.Z`（同时核对根/包版本一致、`CHANGELOG.md` 有该版本的带日期标题），再按 `docs/RELEASING.md` 执行；未经用户明确授权不要 push Tag 或发布。上游发布后的同步先跑 `pnpm sync:upstream --dry-run --json`，`--apply` 要求干净工作树与四套上游 checkout，工厂本身不提交/推送/打 tag/发布。

## 2. 插件边界（红线）

- DSH 拥有模型、provider、preset、权限、roots、runs、sessions。**本插件只做领域贡献**：skills、roles、tools（`oh_story_*` 具名注册）、hooks（`tools/pre-execute`、`tools/post-execute` 写法守卫）、`/oh-story/*` 工作台路由、客户端 workbench。
- **绝不碰**：会话持久化（`sessionPersistence` / `borrowSession` / `session-query`）、`workspace.json` 注册表结构、`~/.dsh` 下任何宿主状态文件的写入（读可以，改必须用户明确点头且先备份）。
- 扩展走注册表缝：Host 侧 `src/services/registry.ts` 的 `registerWorkspaceExtension`，客户端 `src/client/features/registry.ts` 的 `registerWorkbenchFeature` / `registerFileViewer`。诊断与驾驶舱模块也走同一条缝（`/oh-story/diagnostics`、`/oh-story/state/*`、`/oh-story/continuity*`），不要改 `workspace-route.ts` / `index.tsx` 主体。二者默认只读；修复、状态迁移与驾驶舱快照必须显式 `confirm: true`，迁移先备份、可回滚，快照只写 `.oh-story/backup/`。

## 3. 已知宿主坑（不要重复踩）

0. **空名工具 bug（`unknown tool ""`）——当前状态：未确认修复，先复现再动手**：病根是 `dsh-llm-deepseek` 流式解析对 `block.name`/`block.callId` 覆盖赋值（手册 `docs/faq.md` 的 `unknown tool ""` 条，根因讨论 #725）。本机全局宿主在 2026-10-20 为 `0.2.1-alpha.5`，2026-10-24 已升到 `0.2.1-rc.3`（与仓库默认宿主一致）；2026-09-05 打的那个补丁和同目录备份 `index.js.bak-emptyname-fix` 都已随升级消失。**不要假设它已修好**：先在当前宿主上按手册复现确认，再决定是否重打补丁；补丁改的是 `C:/Users/Administrator/AppData/Roaming/npm/node_modules/@deepseek-ai/dsh/` 下的全局 npm 文件，不在仓库内（`git status` 看不到），`npm i -g @deepseek-ai/dsh` 升级会再次覆盖，重打前必须备份。

1. **空名工具 bug 的历史证据（2026-09 隔离结论）**：宿主内置 `read`/`write` 发给模型时函数名丢空 → `Error: unknown tool ""` → 400。当时做了三级隔离（完整 profile / 摘本插件 / 双插件全摘只剩官方底座）均复现，结论是与本插件无关；当时在 `0.2.1-alpha.4` 与 `0.2.1-rc.1` 复现，该结论不覆盖当时的全局 `0.2.1-alpha.5`，重新验证前不要当成现行结论引用。手册 `docs/faq.md` 有同族根因（SSE 流式覆盖赋值，`translate.ts` 累加 + 严格类型校验），修宿主源码前先对一下手册方案。
2. **畸形 tool 消息污染会话**：空名失败回合的 `tool/result`（`callId: ""`）会被持久化，重载时网关校验 `message must have tool source` 失败 → “历史加载失败”。纯文本会话不受影响。用户真实会话若报此错，先摘畸形消息再谈修复。
3. **`workspace.json` 是双表结构**：`tables.workspaces` 明细 + `global.workspaceIds` 顺序表。删工作区必须两处一起删，否则 `dsh web` 启动报 `registry order references missing workspace` 直接起不来。改前必备份。
4. **真实 profile 是生产环境**：`~/.dsh/profiles/web` + 全局 `0.2.1-rc.3` CLI（仓库默认宿主 `0.2.1-rc.3`）。对真实 profile 跑探针/冒烟必污染 `~/.dsh/sessions` 与 `workspace.json`，跑完必须清理（删探针会话目录 + 移除索引条目 + 清 `%TEMP%` 残留），或一开始就用隔离 `DSH_HOME` 跑。
5. **空目录没有 UI 是设计**：`hasCreativeProject` 为假且无报错时工作台返回 null，连按钮都不画。冷启动走对话（`story-setup` DSH 版只建小说目录）或手动建 `正文/`，不要当成“插件没加载”。
6. **Windows 命令行坑**：MSYS tar 遇 `D:/` 盘符当远程主机（加 `--force-local` 或纯 Node）；curl URL 被路径转换（`MSYS_NO_PATHCONV=1`）；`kill $PID` 只杀 wrapper，按 `netstat -ano` 找 LISTENING 真 PID 再 `taskkill //F //T`。

7. **本机 profile 没有自己独立的宿主 cohort（2026-10-24 实测，推翻手册推论）**：`~/.dsh/profiles/node_modules/@deepseek-ai/` 下 223 个条目**全部是符号链接**，指向 `C:/Users/Administrator/AppData/Roaming/npm/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/*`（npm 不把这批卫星提升到顶层）；profile 自己的 `pnpm-lock.yaml` 里根本没有 `@deepseek-ai/dsh`。所以 **`npm i -g` 升宿主就是升生产运行时**，不必也不应去 profile 里 `pnpm install` 重解析。手册 `faq.md` 说的「全局 + profile 两份 cohort 导致 `dsh-tools` 模块级 Symbol 分裂」是**另一种安装布局**，别默认套到本机。

8. **`dsh-better-sidebar` 在本机根本挂不上，且不是我们造成的**：它 `inject: ["webServer","sessions","webRuntime","tools"]`，而 `webRuntime` 这个服务名在 rc.3 与 alpha.5 两套 cohort 里**都是 0 命中**（对照项 `trustedHosts` 两边各 16 命中，证明不是搜索姿势问题）。`dsh web` 启动只会报一行 `1 entry did not activate` 指向它。它的 peer 是 `^0.2.1-alpha.1`，**确实接受 rc.3**，所以是宿主缺服务、不是依赖解析失败——别为了它去降宿主版本。

10. **插件 `writeText` 必须显式传会话沙箱策略（2026-11-13 真机实测）**：`realm.fs.writeText(target, content, expected?, signal?, sandboxPolicy?)` 的第 5 参在真机宿主按「缺省即拒」处理——省略或传 `undefined` 一律 403「当前 DSH 权限不允许修改该文件」（对已存在目录内的文件写也拒）；隔离冒烟宿主（native-dsh-smoke）后端宽松，缺省可写，**完全掩盖此类 bug**。正确写法（与 workspace-route/audiobook 同模式）：`realm.fs.writeText(target, content, undefined, undefined, realm.sandboxPolicy.resolve({ session: realm.agent.session }))`。连带教训：写路径上的 `.catch(() => undefined)` 会把 403 伪装成成功（foreshadows 导入曾"假成功"）——吞错必须显式 `console.error` 留痕。2026-11-13 已全插件清扫（f050097）：analysis/foreshadows/backup/search/history/tasks/bookshelf/state-migrations。

9. **`koffi` 在本机是装不出的**：npm 分发的 tarball 不含预编译产物（两个 registry 的 `dist.integrity` 一致，排除镜像被改），其 install 脚本 `cnoke --prebuild` 在本机**静默空跑**（退出 0 但不产出 `build/`，缺 MSVC `cl.exe`）。后果：`dsh-fs-local` 的 `win32()` 里 `await import("koffi")` 才炸，启动不受影响（懒加载），但 Windows ACL 沙箱、原生目录选择器、`dsh-win32-process`、JSONL 会话持久化 worker 被真正用到时可能失败。另外 `npm i -g` 默认会用 `allow-scripts` 拦安装脚本，只需放行 `@deepseek-ai/dsh-subprocess-local,koffi,node-pty`（与冒烟脚本的 allowBuilds 对齐），`@google/genai` 与 `protobufjs` 保持拦截。

## 4. 验证要求

- 改码后按 `pnpm verify`（lint + typecheck + parity + boundary + 单测 + build）走；桌面/插件改完只跑 test 不算完，必须重建 + 受控冒烟。
- 无法验证 / 部分验证 / 验证失败必须明说；无真实证据不得声称“已成功”；不为“能跑”加静默降级、mock 兜底或吞错。
- 收尾必须说清：做了什么、验证了什么、限制/失败点/剩余风险是什么。

## 5. 参考项目与手册更新

- `参考项目/` 目录被 `.gitignore` 忽略，是本地对照素材，不进仓库：`DSH-better-sidebar-main`、`narralume-main`、`oh-story-dsh-main`、`scriverse-main`、`dsh-handbook-main` + 若干调研文档。
- 手册更新（`origin` 即上游本人，可直接取更新）：
  ```bash
  cd "E:/dsh-miaowu/参考项目/dsh-handbook-main"
  git fetch origin
  git log --oneline -3
  # 有落后时：git pull --ff-only
  ```
- 主仓库上游同步：`git fetch upstream && git merge upstream/main`（文档冲突用“我们的名 + 上游内容”约定）。
