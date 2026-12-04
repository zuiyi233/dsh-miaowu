// 从 creative-workbench.tsx 原样迁移的分栏叶子:文件树面板与编辑器面板
// (签名、注释、逻辑逐字保持,仅调整 import 来源并把组件局部变量改为 props;
// groups/selectedGroup/selectedLabel 等只在叶子内使用的派生值随之迁入)。
import { useMemo, type ReactNode, type RefObject } from "react";
import { buildFileTree } from "./file-tree.js";
import { preferredWorkbenchFile, workbenchLabel, workbenchModeForPath, type FileMutationActivity } from "./file-activity.js";
import type { WorkbenchMode } from "./file-activity.js";
import { GROUP_ORDER, groupForPath, type WorkspacePayload, type WorkbenchMemory, type WorkspaceFile } from "./workbench-state.js";
import { endpoint, handleTabKey } from "./workbench-ui.js";
import type { DramaEpisodeProduction } from "./drama-production.js";
import { WorkbenchModeTabs } from "./workbench-mode-tabs.js";
import { adjacentStoryChapters } from "./file-activity.js";
import { JsonlPreview } from "./jsonl-preview.js";
import { MarkdownPreview } from "./markdown-preview.js";
import { FileTreeNodes, FileViewerHost } from "./workbench-file-tree.js";
import type { FileViewerDescriptor } from "./features/registry.js";
import type { WorkbenchPreference } from "./workbench-presence.js";
import { DRAMA_PRODUCTION_FLOAT_ID, type FileBuffer } from "./workbench-state.js";
import type { FloatGeometry } from "./layout/free-window.js";

export interface WorkbenchTreeLeafProps {
  readonly workbenchModes: readonly WorkbenchMode[];
  readonly dirtyPaths: ReadonlySet<string>;
  readonly missingPaths: ReadonlySet<string>;
  readonly storyFilesOpen: boolean;
  readonly onToggleStoryFiles: () => void;
  readonly workbench: WorkbenchMode;
  readonly workspace: WorkspacePayload | undefined;
  readonly workspaceKind: WorkbenchMode | undefined;
  readonly error: string | undefined;
  readonly dramaFilesOpen: boolean;
  readonly featureList: readonly { readonly id: string; readonly label: string; readonly icon: string }[];
  readonly featurePane: string | undefined;
  readonly setFeaturePane: (pane: string | undefined) => void;
  readonly reload: () => void;
  readonly applyWorkbenchPreference: (preference: WorkbenchPreference) => void;
  readonly selectWorkbench: (next: WorkbenchMode) => void;
  readonly navRef: RefObject<HTMLElement>;
  readonly expanded: Record<string, boolean>;
  readonly selected: string | undefined;
  readonly activityPath: string | undefined;
  readonly toggleGroup: (key: string, open: boolean) => void;
  readonly openDramaDocument: (path: string) => void;
}

/** 分栏左叶:品牌栏 + 模式页签 + 分组文件树(上游 #104 的 drama 折叠行为在此保持)。 */
export function WorkbenchTreeLeaf({
  workbenchModes,
  dirtyPaths,
  missingPaths,
  storyFilesOpen,
  onToggleStoryFiles,
  workbench,
  workspace,
  workspaceKind,
  error,
  dramaFilesOpen,
  featureList,
  featurePane,
  setFeaturePane,
  reload,
  applyWorkbenchPreference,
  selectWorkbench,
  navRef,
  expanded,
  selected,
  activityPath,
  toggleGroup,
  openDramaDocument
}: WorkbenchTreeLeafProps) {
  const selectedGroup = selected === undefined ? undefined : groupForPath(selected);
  const groups = useMemo(() => {
    const value = new Map<string, WorkspaceFile[]>();
    const all = [...(workspace?.files ?? [])].filter((file) => workbenchModeForPath(file.path, workspace?.bookDirectories) === workbench);
    if (activityPath !== undefined && !all.some((file) => file.path === activityPath)) all.push({ path: activityPath, bytes: 0, version: "", kind: "text" });
    all.sort((left, right) => left.path.localeCompare(right.path, "zh-Hans-CN"));
    for (const file of all) {
      const directory = groupForPath(file.path);
      const files = value.get(directory) ?? [];
      files.push(file);
      value.set(directory, files);
    }
    const order = GROUP_ORDER[workbench];
    return [...value.entries()].sort(([left], [right]) => {
      const leftIndex = order.indexOf(left);
      const rightIndex = order.indexOf(right);
      return (leftIndex < 0 ? order.length : leftIndex) - (rightIndex < 0 ? order.length : rightIndex)
        || left.localeCompare(right, "zh-Hans-CN");
    });
  }, [activityPath, workbench, workspace]);
  return (
    <aside className="oh-story-tree" data-oh-leaf="tree" aria-hidden={workbench === "drama" && !dramaFilesOpen || undefined}>
      <div className="oh-story-brand">
        <span className="oh-story-brand-cluster"><strong>✦ <span>Oh Story</span></strong>{workspaceKind !== undefined && <span className="oh-story-kind">{workspaceKind === "story" ? "小说" : "短剧"}</span>}</span>
        <span className="oh-story-brand-actions">
          {workbench === "story" && <button
            type="button"
            className="oh-story-files-toggle"
            aria-label={storyFilesOpen ? "收起小说目录" : "展开小说目录"}
            aria-expanded={storyFilesOpen}
            onClick={onToggleStoryFiles}
          >目录</button>}
          {featureList.map((feature) => <button
            key={feature.id}
            type="button"
            title={feature.label}
            aria-label={feature.label}
            aria-pressed={featurePane === feature.id}
            onClick={() => { setFeaturePane(featurePane === feature.id ? undefined : feature.id); }}
          >{feature.icon}</button>)}
          {/* drama 工作台的 ↻/× 由上游 #104 的短剧工具栏提供，树内不再重复。 */}
          <button hidden={workbench === "drama"} onClick={reload} title="刷新" aria-label="刷新项目文件">↻</button>
          <button hidden={workbench === "drama"} onClick={() => { applyWorkbenchPreference("closed"); }} title="收起创作工作台" aria-label="收起创作工作台">×</button>
        </span>
      </div>
      {workspace !== undefined && workbench !== "drama" && <WorkbenchModeTabs className="oh-story-mode-tabs" current={workbench} modes={workbenchModes} onSelect={selectWorkbench} />}
      {error !== undefined && <div className="oh-story-error">{error}</div>}
      {workspace?.metadataErrors.map((message) => <div className="oh-story-warning" key={message}>{message}</div>)}
      <nav ref={navRef} aria-label={workbench === "story" ? "小说项目文件" : "短剧项目文件"}>
        {groups.map(([directory, files]) => {
          const groupOpen = selectedGroup === directory || expanded[directory] === true;
          return <details className="oh-story-file-group" key={directory} open={groupOpen} onToggle={(event) => { toggleGroup(directory, event.currentTarget.open); }}>
            <summary>{directory}<span>{files.length}</span></summary>
            <FileTreeNodes
              nodes={buildFileTree(files, directory)}
              depth={1}
              expanded={expanded}
              selected={selected}
              activityPath={activityPath}
              dirtyPaths={dirtyPaths}
              missingPaths={missingPaths}
              onToggle={toggleGroup}
              onSelect={openDramaDocument}
            />
          </details>;
        })}
      </nav>
    </aside>
  );
}

export interface WorkbenchEditorLeafProps {
  readonly workbench: WorkbenchMode;
  readonly workspace: WorkspacePayload | undefined;
  readonly sessionId: string;
  readonly dramaCanvasActive: boolean;
  readonly productionPanel: ReactNode;
  readonly editorMode: WorkbenchMemory["editorMode"];
  readonly selectEditorMode: (next: WorkbenchMemory["editorMode"]) => void;
  readonly visibleEditorModes: readonly WorkbenchMemory["editorMode"][];
  readonly previewable: boolean;
  readonly markdown: boolean;
  readonly structured: boolean;
  readonly productionAvailable: boolean;
  readonly episodeProduction: DramaEpisodeProduction | undefined;
  readonly setEditorMode: (mode: WorkbenchMemory["editorMode"]) => void;
  readonly selectedViewer: FileViewerDescriptor | undefined;
  readonly selected: string | undefined;
  readonly selectedMedia: boolean;
  readonly selectedFile: WorkspaceFile | undefined;
  readonly buffer: FileBuffer | undefined;
  readonly activity: FileMutationActivity | undefined;
  readonly activityPath: string | undefined;
  readonly conflict: FileBuffer["conflict"];
  readonly floats: Record<string, FloatGeometry>;
  readonly setFloat: (panelId: string, geometry: FloatGeometry | undefined) => void;
  readonly toggleStudioFloat: (panelId: string) => void;
  readonly savePath: (path: string) => Promise<void>;
  readonly resolveConflict: (keepLocal: boolean) => void;
  readonly continueDramaInChat: (targetId?: string) => void;
  readonly textareaRef: RefObject<HTMLTextAreaElement>;
  readonly rememberEditorPosition: () => void;
  readonly setBuffers: (update: WorkbenchMemory["buffers"] | ((current: WorkbenchMemory["buffers"]) => WorkbenchMemory["buffers"])) => void;
  readonly setSelected: (update: string | undefined | ((current: string | undefined) => string | undefined)) => void;
  readonly revealPath: (path: string) => void;
  readonly storySidebarCollapsed: boolean;
  readonly onToggleStorySidebar: () => void;
}

/** 正文词数:CJK 按字计,拉丁按词计,和足迹条上的字数口径一致。 */
function countCreativeWords(text: string): number {
  const cjk = text.match(/[一-鿿㐀-䶿]/gu)?.length ?? 0;
  const latin = text.replace(/[一-鿿㐀-䶿]/gu, " ").match(/[A-Za-z0-9]+(?:['’-][A-Za-z0-9]+)*/gu)?.length ?? 0;
  return cjk + latin;
}

/** 分栏右叶:编辑器(源码/预览/媒体/生产视图)与冲突、保存等头部操作(原样迁移)。 */
export function WorkbenchEditorLeaf({
  workbench,
  workspace,
  sessionId,
  dramaCanvasActive,
  productionPanel,
  editorMode,
  selectEditorMode,
  visibleEditorModes,
  previewable,
  markdown,
  structured,
  productionAvailable,
  episodeProduction,
  setEditorMode,
  selectedViewer,
  selected,
  selectedMedia,
  selectedFile,
  buffer,
  activity,
  activityPath,
  conflict,
  floats,
  setFloat,
  toggleStudioFloat,
  savePath,
  resolveConflict,
  continueDramaInChat,
  textareaRef,
  rememberEditorPosition,
  setBuffers,
  setSelected,
  revealPath,
  storySidebarCollapsed,
  onToggleStorySidebar
}: WorkbenchEditorLeafProps) {
  const selectedLabel = selected ?? `在当前 DSH workspace 中选择${workbenchLabel(workbench)}文件`;
  const selectedBasename = selected?.split("/").at(-1) ?? selectedLabel;
  const dirty = buffer?.source === "human" && buffer.content !== buffer.saved;
  const saving = buffer?.saving === true;
  const fileError = buffer?.error;
  const selectedDirname = selected !== undefined && selected.includes("/") ? selected.slice(0, selected.lastIndexOf("/") + 1) : undefined;
  const chapterNav = workbench === "story" ? adjacentStoryChapters(workspace?.files ?? [], selected) : {};
  const hasChapterNav = workbench === "story" && (chapterNav.prev !== undefined || chapterNav.next !== undefined);
  const storyWordCount = workbench === "story" && markdown && buffer !== undefined ? countCreativeWords(buffer.content) : undefined;
  return (
    <main className="oh-story-editor" data-oh-leaf="editor" data-drama-canvas={dramaCanvasActive || undefined}>
      <header hidden={dramaCanvasActive}>
        {workbench === "story" && <button
          type="button"
          className="oh-story-sidebar-toggle"
          title={storySidebarCollapsed ? "展开文件目录" : "收起文件目录"}
          aria-label={storySidebarCollapsed ? "展开文件目录" : "收起文件目录"}
          aria-expanded={!storySidebarCollapsed}
          onClick={onToggleStorySidebar}
        >{storySidebarCollapsed ? "☰" : "◧"}</button>}
        <span className="oh-story-editor-path" title={selected}>
          <span>{selectedDirname !== undefined && <em className="oh-story-editor-breadcrumb">{selectedDirname}</em>}{selectedBasename}</span>
          <strong>{selectedBasename}</strong>
        </span>
        <div className="oh-story-editor-actions">
          {hasChapterNav && <div className="oh-story-chapter-steps" role="group" aria-label="快捷切换章节">
            <button type="button" className="oh-story-chapter-step" disabled={chapterNav.prev === undefined} title={chapterNav.prev === undefined ? "已是第一章" : `上一章：${chapterNav.prev}`} onClick={() => { if (chapterNav.prev !== undefined) revealPath(chapterNav.prev); }}>← 上一章</button>
            <button type="button" className="oh-story-chapter-step" disabled={chapterNav.next === undefined} title={chapterNav.next === undefined ? "已是最新章" : `下一章：${chapterNav.next}`} onClick={() => { if (chapterNav.next !== undefined) revealPath(chapterNav.next); }}>下一章 →</button>
          </div>}
          {storyWordCount !== undefined && <span className="oh-story-word-count" aria-label={`正文 ${String(storyWordCount)} 字`}>{storyWordCount.toLocaleString("zh-Hans-CN")} 字</span>}
          {(previewable || productionAvailable || selectedViewer !== undefined) && !selectedMedia && <div className="oh-story-editor-tabs" role="tablist" aria-label={productionAvailable ? "短剧文档查看方式" : markdown ? "Markdown 查看方式" : "JSONL 查看方式"}>
            {visibleEditorModes.map((mode) => <button
              type="button"
              role="tab"
              key={mode}
              tabIndex={editorMode === mode ? 0 : -1}
              aria-selected={editorMode === mode}
              onKeyDown={(event) => { handleTabKey(event, visibleEditorModes, editorMode, selectEditorMode); }}
              onClick={() => { selectEditorMode(mode); }}
            >{mode === "preview" ? "预览" : mode === "source" ? "源码" : mode === "production" ? "生产" : selectedViewer === undefined ? "视图" : selectedViewer.label}</button>)}
          </div>}
          {(dirty || saving) && selected !== undefined && <button className="oh-story-save" type="button" disabled={saving || buffer?.missing === true} onClick={() => { void savePath(selected); }}>
            {saving ? "保存中…" : "保存"}
          </button>}
          {editorMode === "production" && productionPanel !== undefined && <button
            className="oh-story-save"
            type="button"
            title={floats[DRAMA_PRODUCTION_FLOAT_ID] === undefined ? "将生产视图拖出为浮窗" : "将生产视图放回工作台"}
            aria-label={floats[DRAMA_PRODUCTION_FLOAT_ID] === undefined ? "将生产视图拖出为浮窗" : "将生产视图放回工作台"}
            aria-pressed={floats[DRAMA_PRODUCTION_FLOAT_ID] !== undefined}
            onClick={() => { toggleStudioFloat(DRAMA_PRODUCTION_FLOAT_ID); }}
          >⧉</button>}
        </div>
      </header>
      {activity !== undefined && activityPath !== undefined && activityPath === selected && <div className="oh-story-stream" data-stage={activity.stage} role="status" aria-live="polite">● {activity.stage === "running" ? "Agent 正在应用修改" : "Agent 正在生成文件内容"}</div>}
      {conflict !== undefined && <div className="oh-story-conflict" role="alert">
        <span>{conflict.message}</span>
        {conflict.theirs !== undefined && conflict.theirsVersion !== undefined && selected !== undefined && <div>
          <button type="button" onClick={() => { resolveConflict(false); }}>载入磁盘版本</button>
          <button type="button" onClick={() => { resolveConflict(true); }}>保留本地草稿</button>
        </div>}
      </div>}
      {fileError !== undefined && <div className="oh-story-error">{fileError}</div>}
      {dramaCanvasActive
        ? productionPanel ?? <div className="oh-drama-empty-workspace"><strong>从第一集开始，让故事慢慢生长</strong><p>说说你想讲的故事，或把已有剧本交给 AI。人物、场景和镜头会在这里展开。</p><button type="button" onClick={() => { continueDramaInChat(); }}>和 AI 讨论第一集</button></div>
        : selected === undefined
        ? <div className="oh-story-editor-empty">{workbench === "story"
            ? <>当前 workspace 还没有小说文件。可在右侧 Chat 中运行 <code>/story-setup</code>。</>
            : <>当前 workspace 还没有短剧项目。可在右侧 Chat 中运行 <code>/short-drama</code>。</>}</div>
        : selectedMedia && selectedFile !== undefined
          ? <div className="oh-story-media-document">{selectedFile.mimeType?.startsWith("image/") === true
              ? <img src={endpoint("media", sessionId, selectedFile.path)} alt={selectedFile.path} />
              : selectedFile.mimeType?.startsWith("audio/") === true
                ? <audio src={endpoint("media", sessionId, selectedFile.path)} controls />
                : <video src={endpoint("media", sessionId, selectedFile.path)} controls preload="metadata" />}</div>
        : buffer === undefined
          ? <div className="oh-story-editor-empty">正在加载 {selected}…</div>
        : buffer.missing === true
          ? <div className="oh-story-editor-empty">文件已从 workspace 移除，本地草稿仍保留。请先复制需要的内容，再放弃草稿。<button type="button" onClick={() => {
            setBuffers((current) => {
              const next = { ...current };
              delete next[selected];
              return next;
            });
            setSelected(workspace === undefined ? undefined : preferredWorkbenchFile(workspace.files, workbench, workspace.bookDirectories));
          }}>放弃本地草稿</button></div>
        : editorMode === "production" && productionAvailable && episodeProduction !== undefined
          ? floats[DRAMA_PRODUCTION_FLOAT_ID] === undefined
            ? productionPanel
            : <div className="oh-story-editor-empty">生产视图在浮窗中。<button type="button" onClick={() => { setFloat(DRAMA_PRODUCTION_FLOAT_ID, undefined); }}>放回工作台</button></div>
        : editorMode === "view" && selectedViewer !== undefined && selected !== undefined
          ? <FileViewerHost viewer={selectedViewer} sessionId={sessionId} path={selected} content={buffer.content} onClose={() => { setEditorMode("preview"); }} />
        : previewable && editorMode === "preview"
          ? markdown
            ? <MarkdownPreview content={buffer.content} label={selected} />
            : <JsonlPreview content={buffer.content} label={selected} />
          : <textarea
            ref={textareaRef}
            value={buffer.content}
            data-format={structured ? "structured" : "prose"}
            onBlur={rememberEditorPosition}
            onScroll={rememberEditorPosition}
            onSelect={rememberEditorPosition}
            onChange={(event) => {
              const content = event.target.value;
              setBuffers((current) => ({
                ...current,
                [selected]: {
                  content,
                  saved: current[selected]?.saved ?? "",
                  source: "human",
                  version: current[selected]?.version ?? "",
                  conflict: current[selected]?.conflict,
                  saving: current[selected]?.saving
                }
              }));
            }}
            spellCheck={!structured}
            aria-label={selected}
          />}
    </main>
  );
}
