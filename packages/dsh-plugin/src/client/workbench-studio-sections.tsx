// 从 creative-workbench.tsx 原样迁移的 game/video Studio 挂载段
// (签名、注释、逻辑逐字保持,仅调整 import 来源并把组件局部变量改为 props)。
import { handleTabKey } from "./workbench-ui.js";
import { GAME_FLOAT_ID, VIDEO_FLOAT_ID, type WorkspacePayload, type WorkbenchMemory } from "./workbench-state.js";
import { GameStudio, FloatMirror } from "./game-studio.js";
import { VideoStudio } from "./video-studio.js";
import { FreeWindow, type FloatGeometry } from "./layout/free-window.js";
import type { GameDocumentEditor } from "./game-documents.js";
import type { GameCanvasState } from "./game-workspace-types.js";
import type { WorkbenchMode } from "./file-activity.js";
import type { WorkbenchPreference } from "./workbench-presence.js";

export interface WorkbenchStudioSectionsProps {
  readonly workbench: WorkbenchMode;
  readonly workbenchModes: readonly WorkbenchMode[];
  readonly onWorkbenchSettings: () => void;
  readonly onRefresh: () => void;
  readonly workspace: WorkspacePayload | undefined;
  readonly error: string | undefined;
  readonly compactTabsId: string;
  readonly compactStudioId: string;
  readonly compactVideoStudioId: string;
  readonly compactChatId: string;
  readonly sessionId: string;
  readonly floats: Record<string, FloatGeometry>;
  readonly toggleStudioFloat: (panelId: string) => void;
  readonly setFloat: (panelId: string, geometry: FloatGeometry | undefined) => void;
  readonly selectWorkbench: (next: WorkbenchMode) => void;
  readonly applyWorkbenchPreference: (preference: WorkbenchPreference) => void;
  readonly revealPath: (path: string) => void;
  readonly gameStudioMounted: boolean;
  readonly videoStudioMounted: boolean;
  readonly gamePane: "studio" | "chat";
  readonly videoPane: "studio" | "chat";
  readonly setGamePane: (pane: "studio" | "chat") => void;
  readonly setVideoPane: (pane: "studio" | "chat") => void;
  readonly setGameChatOpen: (open: boolean) => void;
  readonly setVideoChatOpen: (open: boolean) => void;
  readonly selected: string | undefined;
  readonly gameBuilding: boolean;
  readonly gameTab: WorkbenchMemory["gameTab"];
  readonly setGameTab: (tab: WorkbenchMemory["gameTab"]) => void;
  readonly gameProjectId: string | undefined;
  readonly setGameProjectId: (projectId: string | undefined) => void;
  readonly gameCanvasByProject: Record<string, GameCanvasState>;
  readonly gameChatOpen: boolean;
  readonly setGameChatVisible: (visible: boolean) => void;
  readonly continueGameInChat: (prompt: string) => void;
  readonly gameEditor: GameDocumentEditor;
  readonly onGameCanvasChange: (projectId: string, value: GameCanvasState) => void;
  readonly videoBuilding: boolean;
  readonly videoTab: WorkbenchMemory["videoTab"];
  readonly setVideoTab: (tab: WorkbenchMemory["videoTab"]) => void;
  readonly videoProjectId: string | undefined;
  readonly setVideoProjectId: (projectId: string | undefined) => void;
  readonly videoCanvasByProject: Record<string, GameCanvasState>;
  readonly videoChatOpen: boolean;
  readonly setVideoChatVisible: (visible: boolean) => void;
  readonly continueVideoInChat: (prompt: string) => void;
  readonly onVideoCanvasChange: (projectId: string, value: GameCanvasState) => void;
}

/** game/video Studio 的窄屏页签、占位、挂载与浮窗镜像(上游 #104 结构)。 */
export function WorkbenchStudioSections({
  workbench,
  workbenchModes,
  onWorkbenchSettings,
  onRefresh,
  workspace,
  error,
  compactTabsId,
  compactStudioId,
  compactVideoStudioId,
  compactChatId,
  sessionId,
  floats,
  toggleStudioFloat,
  setFloat,
  selectWorkbench,
  applyWorkbenchPreference,
  revealPath,
  gameStudioMounted,
  videoStudioMounted,
  gamePane,
  videoPane,
  setGamePane,
  setVideoPane,
  setGameChatOpen,
  setVideoChatOpen,
  selected,
  gameBuilding,
  gameTab,
  setGameTab,
  gameProjectId,
  setGameProjectId,
  gameCanvasByProject,
  gameChatOpen,
  setGameChatVisible,
  continueGameInChat,
  gameEditor,
  onGameCanvasChange,
  videoBuilding,
  videoTab,
  setVideoTab,
  videoProjectId,
  setVideoProjectId,
  videoCanvasByProject,
  videoChatOpen,
  setVideoChatVisible,
  continueVideoInChat,
  onVideoCanvasChange
}: WorkbenchStudioSectionsProps) {
  return <>
    {(workbench === "game" || workbench === "video") && <div className="oh-game-mobile-switcher" role="tablist" aria-label={workbench === "game" ? "窄屏游戏工作台" : "窄屏视频工作台"}>
      {(["studio", "chat"] as const).map((pane) => <button
        type="button"
        role="tab"
        key={pane}
        id={`${compactTabsId}-${pane}-tab`}
        aria-controls={pane === "chat" ? compactChatId : workbench === "game" ? compactStudioId : compactVideoStudioId}
        aria-selected={(workbench === "game" ? gamePane : videoPane) === pane}
        tabIndex={(workbench === "game" ? gamePane : videoPane) === pane ? 0 : -1}
        onKeyDown={(event) => { handleTabKey(event, ["studio", "chat"] as const, workbench === "game" ? gamePane : videoPane, (pane) => { if (workbench === "game") { setGamePane(pane); if (pane === "chat") setGameChatOpen(true); } else { setVideoPane(pane); if (pane === "chat") setVideoChatOpen(true); } }); }}
        onClick={() => { if (workbench === "game") { setGamePane(pane); if (pane === "chat") setGameChatOpen(true); } else { setVideoPane(pane); if (pane === "chat") setVideoChatOpen(true); } }}
      >{pane === "studio" ? "制作" : "对话"}</button>)}
    </div>}
    {workbench === "game" && workspace === undefined && <main id={compactStudioId} className="oh-game-studio" role="tabpanel" aria-labelledby={`${compactTabsId}-studio-tab`}><div className="oh-game-design-empty">{error ?? "正在连接游戏工作台…"}</div></main>}
    {workspace !== undefined && gameStudioMounted && <GameStudio
          sessionId={sessionId}
          workspace={workspace}
          building={gameBuilding}
          selected={selected}
          gameTab={gameTab}
          gameProjectId={gameProjectId}
          hidden={workbench !== "game"}
          onGameTab={setGameTab}
          onGameProject={setGameProjectId}
          paneId={compactStudioId}
          labelledBy={`${compactTabsId}-studio-tab`}
          onWorkbench={selectWorkbench}
          workbenchModes={workbenchModes}
          onWorkbenchSettings={onWorkbenchSettings}
          onRefresh={onRefresh}
          workspaceError={error}
          onCollapse={() => { applyWorkbenchPreference("closed"); }}
          onSelect={revealPath}
          floatActive={floats[GAME_FLOAT_ID] !== undefined}
          onFloatToggle={() => { toggleStudioFloat(GAME_FLOAT_ID); }}
          editor={gameEditor}
          canvasByProject={gameCanvasByProject}
          onCanvasChange={onGameCanvasChange}
          chatOpen={gameChatOpen}
          onChatOpen={setGameChatVisible}
          onContinueInChat={continueGameInChat}
        />}
    {floats[GAME_FLOAT_ID] !== undefined && workspace !== undefined && gameStudioMounted && workbench === "game" && (() => {
      const geometry = floats[GAME_FLOAT_ID];
      if (geometry === undefined) return null;
      return <FreeWindow
        panelId={GAME_FLOAT_ID}
        title="游戏 Studio（浮窗）"
        geometry={geometry}
        onMove={(panelId, next) => { setFloat(panelId, next); }}
        onDock={(panelId) => { setFloat(panelId, undefined); }}
      >
        <FloatMirror title={(workspace.games.find((item) => item.id === gameProjectId) ?? workspace.games[0])?.title ?? "游戏"} hint="预览在工作台原位运行；浮窗只做状态镜像。" />
      </FreeWindow>;
    })()}
    {workbench === "video" && workspace === undefined && <main id={compactVideoStudioId} className="oh-video-studio" role="tabpanel" aria-labelledby={`${compactTabsId}-studio-tab`}><div className="oh-video-preview-empty">{error ?? "正在连接视频工作台…"}</div></main>}
    {workbench === "video" && workspace !== undefined && videoStudioMounted && <button
      className="oh-video-float-entry"
      type="button"
      aria-label={floats[VIDEO_FLOAT_ID] === undefined ? "将视频 Studio 拖出为浮窗" : "将视频 Studio 放回工作台"}
      aria-pressed={floats[VIDEO_FLOAT_ID] !== undefined}
      onClick={() => { toggleStudioFloat(VIDEO_FLOAT_ID); }}
    >⧉</button>}
    {workspace !== undefined && videoStudioMounted && <VideoStudio
          sessionId={sessionId}
          projects={workspace.videos}
          files={workspace.files}
          running={videoBuilding}
          projectId={videoProjectId}
          tab={videoTab}
          hidden={workbench !== "video"}
          paneId={compactVideoStudioId}
          labelledBy={`${compactTabsId}-studio-tab`}
          onProject={setVideoProjectId}
          onTab={setVideoTab}
          onWorkbench={selectWorkbench}
          workbenchModes={workbenchModes}
          onWorkbenchSettings={onWorkbenchSettings}
          onCollapse={() => { applyWorkbenchPreference("closed"); }}
          editor={gameEditor}
          chatOpen={videoChatOpen}
          onChatOpen={setVideoChatVisible}
          onContinueInChat={continueVideoInChat}
          canvasByProject={videoCanvasByProject}
          onCanvasChange={onVideoCanvasChange}
        />}
    {floats[VIDEO_FLOAT_ID] !== undefined && workspace !== undefined && videoStudioMounted && workbench === "video" && (() => {
      const geometry = floats[VIDEO_FLOAT_ID];
      if (geometry === undefined) return null;
      return <FreeWindow
        panelId={VIDEO_FLOAT_ID}
        title="视频 Studio（浮窗）"
        geometry={geometry}
        onMove={(panelId, next) => { setFloat(panelId, next); }}
        onDock={(panelId) => { setFloat(panelId, undefined); }}
      >
        <FloatMirror title={(workspace.videos.find((item) => item.id === videoProjectId) ?? workspace.videos[0])?.title ?? "视频"} hint="播放器在工作台原位运行；浮窗只做状态镜像。" />
      </FreeWindow>;
    })()}
  </>;
}
