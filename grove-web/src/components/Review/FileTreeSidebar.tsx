import { useEscapeScope } from "../../keyboard/useEscapeScope";
import { useState, useRef, useEffect, useMemo, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Virtuoso } from 'react-virtuoso';
import type { DiffFile } from '../../api/review';
import type { DirEntry } from '../../api/tasks';
import { FolderOpen, Folder, Search, MessageSquare, FilePlus, FolderPlus, Copy, FileText, Eye, EyeOff, Settings, X, Plus, Info, SquareArrowOutUpRight, FolderSearch } from 'lucide-react';
import { ancestorDirs, buildTree, flattenTree, type DirNode, type FileNode, type TreeRow } from './fileTree';
import { ExternalFileDragHandle, VSCodeIcon, type TaskFileDragLocation } from '../ui';

interface FileCommentCount {
  total: number;
  unresolved: number;
}

interface FileTreeSidebarProps {
  /** Shown above the filter box (Orbit: the reviewed-progress summary). */
  summary?: ReactNode;
  files: DiffFile[];
  selectedFile: string | null;
  onSelectFile: (path: string) => void;
  searchQuery?: string;
  onSearchChange?: (query: string) => void;
  fileCommentCounts?: Map<string, FileCommentCount>;
  collapsed?: boolean;
  getFileViewedStatus?: (path: string) => 'none' | 'viewed' | 'updated';
  onCreateVirtualPath?: (path: string) => void;
  viewMode?: 'diff' | 'full';
  onExpandDir?: (dirPath: string) => Promise<DirEntry[]>;
  onLoadFileDiff?: (filePath: string, fromRef?: string, toRef?: string) => Promise<void>;
  /** Absolute worktree path — used to compute "Copy Full Path" */
  taskPath?: string | null;
  projectId?: string | null;
  taskId?: string | null;
  /** Open a worktree-relative path with the OS default app (server host) */
  onOpenInApp?: (path: string) => void;
  /** Reveal a worktree-relative path in the host file manager. */
  onRevealInFileManager?: (path: string) => void;
  autoViewedRules?: string[];
  onUpdateAutoViewedRules?: (rules: string[]) => void;
  /** "Hide viewed files" toggle — controlled by the parent (DiffReviewPage) so
   *  its jump-to-first-unviewed logic stays in sync with this filter. */
  hideViewed?: boolean;
  onToggleHideViewed?: () => void;
}

export function FileTreeSidebar({
  files,
  selectedFile,
  onSelectFile,
  searchQuery = '',
  onSearchChange,
  fileCommentCounts,
  collapsed = false,
  getFileViewedStatus,
  onCreateVirtualPath,
  viewMode = 'diff',
  onExpandDir,
  onLoadFileDiff,
  taskPath,
  projectId,
  taskId,
  onOpenInApp,
  onRevealInFileManager,
  autoViewedRules,
  onUpdateAutoViewedRules,
  hideViewed = false,
  onToggleHideViewed,
  summary,
}: FileTreeSidebarProps) {
  const [searchFocused, setSearchFocused] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);
  useEscapeScope(searchFocused, () => { onSearchChange?.(""); searchRef.current?.blur(); });
  // Context menu state
  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
    targetPath: string;
    isDirectory: boolean;
  } | null>(null);

  const [showRulesModal, setShowRulesModal] = useState(false);

  // Inline input state for creating virtual files
  const [creatingVirtual, setCreatingVirtual] = useState<{
    type: 'file' | 'directory';
    parentPath: string;
    depth: number;
  } | null>(null);

  // Folders the user (or the selection) opened or closed. Any other folder is
  // open, except in lazy dir mode (onExpandDir provided), where it starts closed.
  const [expandedDirs, setExpandedDirs] = useState<ReadonlyMap<string, boolean>>(
    () => new Map(ancestorDirs(selectedFile).map((dir) => [dir, true])),
  );
  const expandedByDefault = !onExpandDir;

  // Selecting a file opens the folders above it, once: closing one afterwards sticks.
  const [revealedFile, setRevealedFile] = useState(selectedFile);
  if (revealedFile !== selectedFile) {
    setRevealedFile(selectedFile);
    const closed = ancestorDirs(selectedFile).filter((dir) => expandedDirs.get(dir) !== true);
    if (closed.length > 0) {
      setExpandedDirs(new Map([...expandedDirs, ...closed.map((dir) => [dir, true] as const)]));
    }
  }

  // Filter files by search query and viewed status
  const tree = useMemo(() => {
    const query = searchQuery.toLowerCase();
    return buildTree(files.filter((f) => {
      if (query && !f.new_path.toLowerCase().includes(query)) return false;
      // Always show the selected file so the user doesn't lose context
      if (hideViewed && getFileViewedStatus && f.new_path !== selectedFile) {
        return getFileViewedStatus(f.new_path) !== 'viewed';
      }
      return true;
    }));
  }, [files, searchQuery, hideViewed, getFileViewedStatus, selectedFile]);

  // In lazy dir mode, load the folders above a newly selected file.
  const loadedForRef = useRef(selectedFile);
  useEffect(() => {
    if (loadedForRef.current === selectedFile) return;
    loadedForRef.current = selectedFile;
    if (!onExpandDir) return;
    const above = new Set(ancestorDirs(selectedFile));
    const nextDir = (nodes: typeof tree) =>
      nodes.find((node): node is DirNode => 'children' in node && above.has(node.path));
    let dir = nextDir(tree);
    while (dir) {
      onExpandDir(dir.path).catch(console.error);
      dir = nextDir(dir.children);
    }
  }, [selectedFile, onExpandDir, tree]);

  const rows = useMemo(
    () => flattenTree(tree, (path) => expandedDirs.get(path) ?? expandedByDefault, creatingVirtual),
    [tree, expandedDirs, expandedByDefault, creatingVirtual],
  );
  const [listEl, setListEl] = useState<HTMLDivElement | null>(null);

  const handleToggleDir = (path: string, expanded: boolean) => {
    if (!expanded && onExpandDir) {
      // After the dir expands, preload diffs for the newly-revealed files
      onExpandDir(path).then((entries) => {
        if (!onLoadFileDiff) return;
        for (const entry of entries) {
          if (!entry.is_dir) onLoadFileDiff(entry.path).catch(console.error);
        }
      }).catch(console.error);
    }
    setExpandedDirs((prev) => new Map(prev).set(path, !expanded));
  };

  // Close context menu on click outside
  const handleCloseContextMenu = () => {
    setContextMenu(null);
  };

  const handleContextMenu = (e: React.MouseEvent, path: string, isDirectory: boolean) => {
    e.preventDefault();
    e.stopPropagation();
    setContextMenu({
      x: e.clientX,
      y: e.clientY,
      targetPath: path,
      isDirectory,
    });
  };

  const copyToClipboard = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
    } catch (err) {
      console.error('Copy failed:', err);
    }
  };

  const handleCopyRelativePath = () => {
    if (!contextMenu) return;
    void copyToClipboard(contextMenu.targetPath);
    setContextMenu(null);
  };

  const handleCopyFullPath = () => {
    if (!contextMenu) return;
    const rel = contextMenu.targetPath;
    const full = taskPath
      ? `${taskPath.replace(/\/$/, '')}/${rel}`
      : rel;
    void copyToClipboard(full);
    setContextMenu(null);
  };

  const handleOpenInApp = () => {
    if (!contextMenu) return;
    onOpenInApp?.(contextMenu.targetPath);
    setContextMenu(null);
  };

  const handleRevealInFileManager = () => {
    if (!contextMenu) return;
    onRevealInFileManager?.(contextMenu.targetPath);
    setContextMenu(null);
  };

  const revealLabel =
    typeof navigator !== 'undefined' && /mac/i.test(navigator.userAgent)
      ? 'Show in Finder'
      : 'Show in File Manager';

  const handleCreateVirtual = (type: 'file' | 'directory') => {
    if (!contextMenu) return;
    const parentPath = contextMenu.isDirectory ? contextMenu.targetPath : contextMenu.targetPath.split('/').slice(0, -1).join('/');
    const depth = parentPath ? parentPath.split('/').length : 0;

    setCreatingVirtual({
      type,
      parentPath,
      depth: depth + 1,
    });
    setContextMenu(null);
  };

  const handleSubmitVirtualPath = (name: string) => {
    if (!creatingVirtual || !onCreateVirtualPath) return;
    const fullPath = creatingVirtual.parentPath ? `${creatingVirtual.parentPath}/${name}` : name;
    onCreateVirtualPath(fullPath);
    setCreatingVirtual(null);
  };

  const handleCancelVirtualPath = () => {
    setCreatingVirtual(null);
  };

  const dragLocation = viewMode === 'full' && projectId && taskId ? { projectId, taskId } : undefined;
  const renderRow = (row: TreeRow) => {
    if (row.kind === 'input') {
      return (
        // flow-root keeps the input's margins inside the box Virtuoso measures
        <div style={{ display: 'flow-root' }}>
          <VirtualPathInput
            type={row.type}
            depth={row.depth}
            onSubmit={handleSubmitVirtualPath}
            onCancel={handleCancelVirtualPath}
          />
        </div>
      );
    }
    if (row.kind === 'dir') {
      return (
        <DirRow
          node={row.node}
          depth={row.depth}
          expanded={row.expanded}
          viewMode={viewMode}
          isContextTarget={contextMenu?.targetPath === row.node.path}
          onToggle={handleToggleDir}
          onContextMenu={handleContextMenu}
        />
      );
    }
    const path = row.node.path;
    return (
      <FileRow
        node={row.node}
        depth={row.depth}
        isActive={selectedFile === path}
        viewMode={viewMode}
        commentInfo={fileCommentCounts?.get(path)}
        viewedStatus={getFileViewedStatus?.(path) ?? 'none'}
        isContextTarget={contextMenu?.targetPath === path}
        onSelectFile={onSelectFile}
        onContextMenu={handleContextMenu}
        dragLocation={dragLocation}
      />
    );
  };

  return (
    <div className={`diff-sidebar ${collapsed ? 'collapsed' : ''}`} onClick={handleCloseContextMenu}>
      {summary}
      {/* Search box */}
      {onSearchChange && (
        <div className="diff-sidebar-search">
          <Search style={{ width: 13, height: 13, color: 'var(--color-text-muted)', flexShrink: 0 }} />
          <input
            ref={searchRef}
            onFocus={() => setSearchFocused(true)}
            onBlur={() => setSearchFocused(false)}
            className="diff-sidebar-search-input"
            type="text"
            placeholder="Filter files..."
            value={searchQuery}
            onChange={(e) => onSearchChange(e.target.value)}
          />
          {getFileViewedStatus && (
            <div style={{ display: 'flex', gap: 4, flexShrink: 0 }}>
              <button
                className={`diff-sidebar-hide-viewed-btn ${hideViewed ? 'active' : ''}`}
                onClick={() => onToggleHideViewed?.()}
                title={hideViewed ? "Show viewed files" : "Hide viewed files"}
              >
                {hideViewed ? (
                  <EyeOff style={{ width: 14, height: 14 }} />
                ) : (
                  <Eye style={{ width: 14, height: 14 }} />
                )}
              </button>
              {projectId && onUpdateAutoViewedRules && (
                <button
                  className="diff-sidebar-hide-viewed-btn"
                  onClick={() => setShowRulesModal(true)}
                  title="Configure Auto-Viewed Rules"
                >
                  <Settings style={{ width: 14, height: 14 }} />
                </button>
              )}
            </div>
          )}
        </div>
      )}

      {showRulesModal && createPortal(
        <AutoViewedRulesModal
          rules={autoViewedRules || []}
          onChange={(nextRules) => {
            if (onUpdateAutoViewedRules) {
              onUpdateAutoViewedRules(nextRules);
              localStorage.setItem(`grove:project:${projectId}:autoViewedRules`, JSON.stringify(nextRules));
            }
          }}
          onClose={() => setShowRulesModal(false)}
        />,
        document.body
      )}

      <div className="diff-sidebar-list" ref={setListEl}>
        {listEl && (
          <Virtuoso
            customScrollParent={listEl}
            data={rows}
            computeItemKey={(_, row) => rowKey(row)}
            increaseViewportBy={300}
            itemContent={(_, row) => renderRow(row)}
          />
        )}
      </div>

      {/* Context Menu (portaled to body to escape transformed ancestors) */}
      {contextMenu && createPortal(
        <>
          <div
            className="file-tree-context-menu-backdrop"
            onClick={handleCloseContextMenu}
            onContextMenu={(e) => { e.preventDefault(); handleCloseContextMenu(); }}
          />
          <div
            className="file-tree-context-menu"
            style={{
              left: contextMenu.x,
              top: contextMenu.y,
            }}
            onClick={(e) => e.stopPropagation()}
          >
            {onOpenInApp && (
              <>
                <button onClick={handleOpenInApp}>
                  <SquareArrowOutUpRight style={{ width: 14, height: 14 }} />
                  Open
                </button>
                {onRevealInFileManager && (
                  <button onClick={handleRevealInFileManager}>
                    <FolderSearch style={{ width: 14, height: 14 }} />
                    {revealLabel}
                  </button>
                )}
                <div className="file-tree-context-menu-separator" />
              </>
            )}
            <button onClick={handleCopyRelativePath}>
              <Copy style={{ width: 14, height: 14 }} />
              Copy Relative Path
            </button>
            <button onClick={handleCopyFullPath} disabled={!taskPath}>
              <FileText style={{ width: 14, height: 14 }} />
              Copy Full Path
            </button>
            {viewMode === 'full' && onCreateVirtualPath && (
              <>
                <div className="file-tree-context-menu-separator" />
                <button onClick={() => handleCreateVirtual('file')}>
                  <FilePlus style={{ width: 14, height: 14 }} />
                  Create Virtual File
                </button>
              </>
            )}
          </div>
        </>,
        document.body,
      )}
    </div>
  );
}

// Inline input for creating virtual files/directories
function VirtualPathInput({
  type,
  depth,
  onSubmit,
  onCancel,
}: {
  type: 'file' | 'directory';
  depth: number;
  onSubmit: (name: string) => void;
  onCancel: () => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => { inputRef.current?.focus(); }, []);
  const Icon = type === 'file' ? FilePlus : FolderPlus;

  return (
    <div
      className="diff-sidebar-item virtual-input"
      style={{ paddingLeft: depth * 12 + 12 }}
    >
      <Icon style={{ width: 14, height: 14, color: 'var(--color-warning)', flexShrink: 0 }} />
      <input
        ref={inputRef}
        type="text"
        className="virtual-path-input"
        placeholder={`${type === 'file' ? 'filename' : 'dirname'}...`}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            const value = (e.target as HTMLInputElement).value.trim();
            if (value) onSubmit(value);
          } else if (e.key === 'Escape') {
            onCancel();
          }
        }}
        onBlur={onCancel}
        onClick={(e) => e.stopPropagation()}
      />
    </div>
  );
}

function rowKey(row: TreeRow): string {
  return row.kind === 'input' ? 'input' : `${row.kind}:${row.node.path}`;
}

type RowContextMenu = (e: React.MouseEvent, path: string, isDirectory: boolean) => void;

function DirRow({ node, depth, expanded, viewMode, isContextTarget, onToggle, onContextMenu }: {
  node: DirNode;
  depth: number;
  expanded: boolean;
  viewMode: 'diff' | 'full';
  isContextTarget: boolean;
  onToggle: (path: string, expanded: boolean) => void;
  onContextMenu: RowContextMenu;
}) {
  return (
    <button
      className={`diff-sidebar-item ${isContextTarget ? 'context-target' : ''}`}
      style={{ paddingLeft: depth * 12 + 12 }}
      onClick={() => onToggle(node.path, expanded)}
      onContextMenu={(e) => onContextMenu(e, node.path, true)}
    >
      {viewMode === 'full' ? (
        <VSCodeIcon filename={node.name.split('/').pop() || node.name} isFolder isOpen={expanded} size={14} />
      ) : expanded ? (
        <FolderOpen style={{ width: 14, height: 14, color: 'var(--color-text-muted)', flexShrink: 0 }} />
      ) : (
        <Folder style={{ width: 14, height: 14, color: 'var(--color-text-muted)', flexShrink: 0 }} />
      )}
      <span style={{ opacity: 0.85, fontWeight: 500 }}>{node.name}</span>
    </button>
  );
}

function FileRow({ node, depth, isActive, viewMode, commentInfo, viewedStatus, isContextTarget, onSelectFile, onContextMenu, dragLocation }: {
  node: FileNode;
  depth: number;
  isActive: boolean;
  viewMode: 'diff' | 'full';
  commentInfo?: FileCommentCount;
  viewedStatus: 'none' | 'viewed' | 'updated';
  isContextTarget: boolean;
  onSelectFile: (path: string) => void;
  onContextMenu: RowContextMenu;
  dragLocation?: Omit<TaskFileDragLocation, 'path'>;
}) {
  const file = node.file;

  return (
    <button
      className={`diff-sidebar-item group ${isActive ? 'active' : ''} ${file.is_virtual ? 'virtual' : ''} ${isContextTarget ? 'context-target' : ''}`}
      style={{ paddingLeft: depth * 12 + 12 }}
      onClick={() => onSelectFile(file.new_path)}
      onContextMenu={(e) => onContextMenu(e, file.new_path, false)}
      title={file.is_virtual ? 'Planned file (not yet created)' : file.change_type === 'renamed' ? `${file.old_path} → ${file.new_path}` : undefined}
      draggable
      onDragStart={(e) => {
        e.dataTransfer.effectAllowed = 'copy';
        e.dataTransfer.setData('application/x-grove-file-path', file.new_path);
        e.dataTransfer.setData('text/plain', file.new_path);
      }}
    >
      {viewMode === 'full' ? (
        <VSCodeIcon filename={node.name} size={14} />
      ) : (
        <StatusIcon changeType={file.change_type} isVirtual={file.is_virtual} isUntracked={file.is_untracked} />
      )}
      <span
        className={`truncate ${viewedStatus === 'viewed' ? 'diff-sidebar-file-viewed' : ''}`}
        style={file.is_virtual ? { opacity: 0.7, fontStyle: 'italic' } : undefined}
      >
        {node.name}
      </span>
      {viewedStatus === 'viewed' && (
        <span className="diff-sidebar-viewed-badge">Viewed</span>
      )}
      {viewedStatus === 'updated' && (
        <span className="diff-sidebar-updated-badge">Updated</span>
      )}
      <span className="diff-sidebar-item-right">
        {dragLocation && !file.is_virtual && file.change_type !== 'deleted' && (
          <ExternalFileDragHandle location={{ ...dragLocation, path: file.new_path }} />
        )}
        {commentInfo && commentInfo.unresolved > 0 && (
          <span className="diff-sidebar-comment-badge">
            <MessageSquare style={{ width: 10, height: 10 }} />
            {commentInfo.unresolved}
          </span>
        )}
        <span className="diff-sidebar-item-stats">
          {file.is_binary ? (
            <span style={{ fontSize: 9, color: 'var(--color-text-muted)', fontStyle: 'italic' }}>Binary</span>
          ) : (
            <>
              {file.additions > 0 && <span className="stat-add">+{file.additions}</span>}
              {file.deletions > 0 && <span className="stat-del">-{file.deletions}</span>}
            </>
          )}
        </span>
      </span>
    </button>
  );
}

function StatusIcon({ changeType, isVirtual, isUntracked }: { changeType: string; isVirtual?: boolean; isUntracked?: boolean }) {
  const color =
    changeType === 'added'
      ? 'var(--color-success)'
      : changeType === 'deleted'
        ? 'var(--color-error)'
        : changeType === 'renamed'
          ? 'var(--color-warning)'
          : 'var(--color-info)';
  const letter = isUntracked ? 'U' : changeType === 'added' ? 'A' : changeType === 'deleted' ? 'D' : changeType === 'renamed' ? 'R' : 'M';

  return (
    <span
      style={{
        color: isVirtual ? 'var(--color-warning)' : color,
        fontWeight: 600,
        fontSize: 10,
        width: 14,
        textAlign: 'center',
        flexShrink: 0,
        opacity: isVirtual ? 0.7 : 1,
      }}
      title={isVirtual ? 'Planned file (not yet created)' : undefined}
    >
      {letter}
    </span>
  );
}

function AutoViewedRulesModal({
  rules,
  onChange,
  onClose,
}: {
  rules: string[];
  onChange: (rules: string[]) => void;
  onClose: () => void;
}) {
  const [newRule, setNewRule] = useState('');

  const handleAddRule = (rule: string) => {
    const trimmed = rule.trim();
    if (!trimmed) return;
    if (rules.includes(trimmed)) return;
    const next = [...rules, trimmed];
    onChange(next);
    setNewRule('');
  };

  const handleRemoveRule = (index: number) => {
    const next = rules.filter((_, i) => i !== index);
    onChange(next);
  };

  return (
    <div
      style={{
        position: 'fixed',
        top: 0,
        left: 0,
        right: 0,
        bottom: 0,
        background: 'rgba(0, 0, 0, 0.6)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        zIndex: 2000,
        backdropFilter: 'blur(4px)',
      }}
      onClick={onClose}
    >
      <div
        style={{
          background: 'var(--color-bg)',
          borderRadius: 12,
          width: '90%',
          maxWidth: 540,
          maxHeight: '85vh',
          display: 'flex',
          flexDirection: 'column',
          boxShadow: '0 12px 48px rgba(0, 0, 0, 0.4)',
          border: '1px solid var(--color-border)',
          overflow: 'hidden',
          animation: 'modalFadeIn 0.2s cubic-bezier(0.16, 1, 0.3, 1)',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '16px 20px',
            borderBottom: '1px solid var(--color-border)',
            flexShrink: 0,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <Settings style={{ width: 18, height: 18, color: 'var(--color-highlight)' }} />
            <span style={{ fontWeight: 600, fontSize: 15, color: 'var(--color-text)' }}>
              Auto-Viewed Rules (Project-Level)
            </span>
          </div>
          <button
            onClick={onClose}
            style={{
              background: 'transparent',
              border: 'none',
              cursor: 'pointer',
              color: 'var(--color-text-muted)',
              display: 'flex',
              padding: 4,
              borderRadius: 4,
            }}
            className="hover-bg"
          >
            <X style={{ width: 16, height: 16 }} />
          </button>
        </div>

        {/* Content */}
        <div
          style={{
            padding: 20,
            overflowY: 'auto',
            display: 'flex',
            flexDirection: 'column',
            gap: 16,
          }}
        >
          <div
            style={{
              display: 'flex',
              gap: 8,
              padding: '10px 12px',
              background: 'color-mix(in srgb, var(--color-highlight) 8%, var(--color-bg-secondary))',
              borderRadius: 8,
              border: '1px solid color-mix(in srgb, var(--color-highlight) 15%, var(--color-border))',
            }}
          >
            <Info style={{ width: 16, height: 16, color: 'var(--color-highlight)', flexShrink: 0, marginTop: 1 }} />
            <span style={{ fontSize: 11.5, color: 'var(--color-text-secondary)', lineHeight: '1.4' }}>
              Files matching these glob patterns will be automatically marked as <strong>Viewed</strong>. Negate a pattern using <code>!</code> (e.g. <code>!pnpm-lock.yaml</code>) to prevent auto-viewing.
            </span>
          </div>

          {/* Rules List */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <span style={{ fontSize: 11, fontWeight: 600, color: 'var(--color-text-muted)', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
              Active Rules
            </span>
            <div
              style={{
                border: '1px solid var(--color-border)',
                borderRadius: 8,
                background: 'var(--color-bg-secondary)',
                minHeight: 80,
                maxHeight: 180,
                overflowY: 'auto',
                padding: '8px 12px',
                display: 'flex',
                flexWrap: 'wrap',
                gap: 6,
                alignContent: 'flex-start',
              }}
            >
              {rules.length === 0 ? (
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', width: '100%', height: 60, color: 'var(--color-text-muted)', fontSize: 12, fontStyle: 'italic' }}>
                  No rules configured.
                </div>
              ) : (
                rules.map((rule, idx) => (
                  <div
                    key={idx}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 4,
                      background: rule.startsWith('!')
                        ? 'color-mix(in srgb, var(--color-warning) 15%, var(--color-bg))'
                        : 'color-mix(in srgb, var(--color-success) 15%, var(--color-bg))',
                      color: rule.startsWith('!') ? 'var(--color-warning)' : 'var(--color-success)',
                      border: `1px solid ${rule.startsWith('!') ? 'var(--color-warning)' : 'var(--color-success)'}`,
                      borderRadius: 6,
                      padding: '2px 8px',
                      fontSize: 12,
                      fontFamily: 'monospace',
                      fontWeight: 500,
                    }}
                  >
                    <span>{rule}</span>
                    <button
                      onClick={() => handleRemoveRule(idx)}
                      style={{
                        background: 'transparent',
                        border: 'none',
                        cursor: 'pointer',
                        color: 'inherit',
                        padding: 0,
                        display: 'flex',
                        alignItems: 'center',
                      }}
                    >
                      <X style={{ width: 12, height: 12 }} />
                    </button>
                  </div>
                ))
              )}
            </div>
          </div>

          {/* Add Rule Input */}
          <div style={{ display: 'flex', gap: 8 }}>
            <input
              type="text"
              placeholder="e.g. **/*.lock or !important.lock"
              value={newRule}
              onChange={(e) => setNewRule(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  handleAddRule(newRule);
                }
              }}
              style={{
                flex: 1,
                background: 'var(--color-bg)',
                border: '1px solid var(--color-border)',
                borderRadius: 6,
                padding: '6px 12px',
                fontSize: 13,
                color: 'var(--color-text)',
                outline: 'none',
              }}
            />
            <button
              onClick={() => handleAddRule(newRule)}
              style={{
                background: 'var(--color-highlight)',
                color: '#fff',
                border: 'none',
                borderRadius: 6,
                padding: '6px 14px',
                fontSize: 13,
                fontWeight: 500,
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                gap: 4,
              }}
            >
              <Plus style={{ width: 14, height: 14 }} />
              Add
            </button>
          </div>
        </div>

        {/* Footer */}
        <div
          style={{
            padding: '12px 20px',
            borderTop: '1px solid var(--color-border)',
            display: 'flex',
            justifyContent: 'flex-end',
            background: 'var(--color-bg-secondary)',
            flexShrink: 0,
          }}
        >
          <button
            onClick={onClose}
            style={{
              background: 'var(--color-highlight)',
              color: '#fff',
              border: 'none',
              borderRadius: 6,
              padding: '6px 18px',
              fontSize: 13,
              fontWeight: 500,
              cursor: 'pointer',
            }}
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
