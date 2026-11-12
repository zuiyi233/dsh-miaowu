// 从 creative-workbench.tsx 原样迁移的文件树/文件查看器宿主组件
// (签名、注释、逻辑逐字保持,仅调整 import 来源)。
import type { CSSProperties } from "react";
import type { FileTreeNode } from "./file-tree.js";
import type { FileViewerDescriptor } from "./features/registry.js";

export function FileTreeNodes({
  nodes,
  depth,
  expanded,
  selected,
  activityPath,
  onToggle,
  onSelect
}: {
  readonly nodes: readonly FileTreeNode[];
  readonly depth: number;
  readonly expanded: Readonly<Record<string, boolean>>;
  readonly selected: string | undefined;
  readonly activityPath: string | undefined;
  readonly onToggle: (path: string, open: boolean) => void;
  readonly onSelect: (path: string) => void;
}) {
  return <>{nodes.map((node) => {
    if (node.kind === "file") return <button
      type="button"
      key={node.path}
      style={{ "--oh-story-indent": `${String(depth * 14)}px` } as CSSProperties}
      title={node.path}
      aria-label={node.path}
      data-file-path={node.path}
      data-agent-target={node.path === activityPath || undefined}
      aria-current={node.path === selected ? "page" : undefined}
      onClick={() => { onSelect(node.path); }}
    >{node.name}</button>;
    const open = selected?.startsWith(`${node.path}/`) === true || expanded[node.path] === true;
    return <details className="oh-story-file-folder" key={node.path} open={open} onToggle={(event) => { onToggle(node.path, event.currentTarget.open); }}>
      <summary style={{ "--oh-story-indent": `${String(depth * 14)}px` } as CSSProperties} title={node.path}>{node.name}<span>{node.fileCount}</span></summary>
      <FileTreeNodes
        nodes={node.children}
        depth={depth + 1}
        expanded={expanded}
        selected={selected}
        activityPath={activityPath}
        onToggle={onToggle}
        onSelect={onSelect}
      />
    </details>;
  })}</>;
}

export function FileViewerHost({ viewer, sessionId, path, content, onClose }: {
  readonly viewer: FileViewerDescriptor;
  readonly sessionId: string;
  readonly path: string;
  readonly content: string;
  readonly onClose: () => void;
}) {
  const Viewer = viewer.component;
  return <Viewer sessionId={sessionId} path={path} content={content} onClose={onClose} />;
}
