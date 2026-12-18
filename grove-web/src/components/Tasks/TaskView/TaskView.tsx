import { useState, useRef, useEffect, useLayoutEffect, useCallback, useMemo, forwardRef, useImperativeHandle } from "react";
import type { IJsonModel } from "flexlayout-react";
import {
  GitCommit,
  GitMerge,
  RefreshCw,
  GitBranchPlus,
  Archive,
  RotateCcw,
  Trash2,
} from "lucide-react";
import { FlexLayoutContainer, type FlexLayoutContainerHandle } from "../PanelSystem";
import { IDELayoutContainer } from "../IDELayout";
import type { OrbitPhoneAction } from "../IDELayout/OrbitPhonePanels";
import type { IDELayoutHandle, LayoutMode, AuxPanelType, InfoTabType } from "../IDELayout";
import { AUX_PANEL_TYPES, INFO_PANEL_TYPES } from "../IDELayout";
import type { Task } from "../../../data/types";
import { TaskGitActionsContext, type TaskGitActions } from "./taskGitActions";
import type { PanelType } from "../PanelSystem/types";
import { freeLayoutMinSize, readSavedFlexLayout } from "../PanelSystem/orbitFit";
import { sendInputToTerminal, pasteToTerminal } from "../TaskDetail/terminalCache";
import { taskTerminalKey } from "../TaskDetail/terminalEndpoint";
import { activateTask } from "../../../api";
import { patchConfig } from "../../../api/config";
import { useConfig } from "../../../context";
import { useIsMobile } from "../../../hooks";
import { useCommand, useKeyboardScope, useContextKey } from "../../../keyboard";
import { usePluginPanelCommands } from "../../Plugins/pluginPanelCommands";
import { Button, type PanelMenuItem } from "../../../orbit/ui";
import { ShareButton } from "../../Share/SharePopover";

interface OverflowItem {
  id: string;
  label: string;
  icon: typeof GitCommit;
  onClick: () => void;
  shortcut?: string;
  variant?: "default" | "warning" | "danger";
  disabled?: boolean;
  separator?: boolean;
}

interface TaskViewProps {
  /**
   * Whether this TaskView is the currently *visible* surface. When the
   * user navigates away from Tasks (sidebar to AI / Dashboard / …) the
   * parent stays mounted to preserve workspace state, but the
   * workspace keyboard scope and command handlers must not still
   * compete with the page they actually see. Default true for
   * backwards compatibility.
   */
  isActive?: boolean;
  projectId: string;
  task: Task;
  fullscreen?: boolean;
  onFullscreenChange?: (fullscreen: boolean) => void;
  /** Git-dependent actions — pass `undefined` to hide the corresponding button. */
  onCommit?: () => void;
  onRebase?: () => void;
  onSync?: () => void;
  onMerge?: () => void;
  onArchive?: () => void;
  onClean?: () => void;
  onReset?: () => void;
}

export interface TaskViewHandle {
  addPanel: (type: PanelType) => void;
  /** Select an existing tab of this type, or create one if none exists. */
  ensurePanel: (type: PanelType) => void;
  selectTabByIndex: (index: number) => "handled" | "no_tabs" | "out_of_range";
  selectAdjacentTab: (delta: number) => boolean;
  closeActiveTab: () => void;
  /** Send text input to the task's terminal (via cached terminal WebSocket). */
  sendTerminalInput: (text: string) => boolean;
}


export const TaskView = forwardRef<TaskViewHandle, TaskViewProps>((props, ref) => {
  const {
    projectId,
    task,
    fullscreen: externalFullscreen,
    onFullscreenChange,
    onCommit,
    onRebase,
    onSync,
    onMerge,
    onArchive,
    onClean,
    onReset,
    isActive = true,
  } = props;
  const layoutRef = useRef<FlexLayoutContainerHandle>(null);
  const ideLayoutRef = useRef<IDELayoutHandle>(null);
  const { config, refresh: refreshConfig } = useConfig();
  const { isMobile } = useIsMobile();
  const coarseTouch = typeof window.matchMedia === "function" && window.matchMedia("(hover: none) and (pointer: coarse)").matches;
  // TaskView is reached on phones too; App keeps tablets on the desktop layout.
  const wantsFlex = config?.web?.workspace_layout === "flex";
  // Where the workspace is smaller than the free layout's minimum
  // (orbitFit.ts), the docked layout stands in until it fits again. The free
  // layout itself is kept as it was.
  const [layoutArea, setLayoutArea] = useState<HTMLDivElement | null>(null);
  const [areaSize, setAreaSize] = useState<{ w: number; h: number } | null>(null);
  useLayoutEffect(() => {
    if (!layoutArea) return;
    const measure = () => {
      const r = layoutArea.getBoundingClientRect();
      const next = { w: Math.round(r.width), h: Math.round(r.height) };
      setAreaSize((prev) => (prev && prev.w === next.w && prev.h === next.h ? prev : next));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(layoutArea);
    return () => ro.disconnect();
  }, [layoutArea]);
  const flexKey = `${projectId}/${task.id}`;
  const [flexFit, setFlexFit] = useState(() => ({ key: flexKey, min: freeLayoutMinSize(readSavedFlexLayout(projectId, task.id)) }));
  const flexMin = flexFit.key === flexKey ? flexFit.min : freeLayoutMinSize(readSavedFlexLayout(projectId, task.id));
  const handleFlexLayoutChange = useCallback((json: IJsonModel) => {
    const min = freeLayoutMinSize(json);
    setFlexFit((prev) => (prev.key === flexKey && prev.min.w === min.w && prev.min.h === min.h ? prev : { key: flexKey, min }));
  }, [flexKey]);
  const flexFits = !areaSize || areaSize.w === 0 || (areaSize.w >= flexMin.w && areaSize.h >= flexMin.h);
  const freeFallback = !isMobile && wantsFlex && !flexFits;
  // Docking panels has no room on a phone: it shows one panel at a time.
  const layoutMode: LayoutMode = (wantsFlex && !isMobile && !freeFallback ? "flex" : "ide") as LayoutMode;
  const fullscreen = externalFullscreen ?? false;
  const toggleFullscreen = () => onFullscreenChange?.(!fullscreen);

  // Shared panel routing: delegates to the correct layout backend
  const routePanelCommand = useCallback((type: PanelType, flexAction: "add" | "ensure") => {
    if (layoutMode === "ide") {
      if ((AUX_PANEL_TYPES as readonly string[]).includes(type)) {
        ideLayoutRef.current?.focusAuxPanel(type as AuxPanelType);
      } else if ((INFO_PANEL_TYPES as readonly string[]).includes(type)) {
        ideLayoutRef.current?.focusInfoPanel(type as InfoTabType);
      } else if (type === "chat") {
        // "ensure" (e.g. selecting a Session) only reveals Chat; "add" keeps the toggle.
        if (flexAction === "ensure") ideLayoutRef.current?.showChat();
        else ideLayoutRef.current?.focusChat();
      }
    } else {
      const ref = layoutRef.current;
      if (flexAction === "add") ref?.addPanel(type);
      else ref?.ensurePanel(type);
    }
  }, [layoutMode]);

  // Register keymap commands for installed plugin panels (configurable in
  // Settings; pressing the binding opens the plugin's panel). Auto add/remove
  // on install/uninstall and on unmount.
  usePluginPanelCommands(projectId, task.id);

  // Notify backend the user has entered this task workspace so the file
  // watcher attaches lazily. Fire-and-forget; idempotent on the backend.
  useEffect(() => {
    void activateTask(projectId, task.id).catch(() => {});
  }, [projectId, task.id]);

  const handleAddPanel = useCallback((type: PanelType) => routePanelCommand(type, "add"), [routePanelCommand]);
  const handleEnsurePanel = useCallback((type: PanelType) => routePanelCommand(type, "ensure"), [routePanelCommand]);

  const handleSendTerminalInput = useCallback((text: string): boolean => {
    const prefix = `${taskTerminalKey(projectId, task.id)}|`;
    return sendInputToTerminal(prefix, text);
  }, [projectId, task.id]);

  // Handle "Run in Terminal" events from ACP Chat markdown code blocks.
  // Flow: always create a NEW Terminal tab → switch to Terminal panel → paste
  // command via bracketed paste (shell treats it as a paste, so multi-line
  // content sits on the prompt without auto-executing; user still presses
  // Enter to run).
  useEffect(() => {
    const handler = (e: Event) => {
      const detail = (e as CustomEvent<{ command: string }>).detail;
      if (!detail?.command) return;

      if (layoutMode === "ide") {
        const newTabId = ideLayoutRef.current?.addTerminalTab();
        if (!newTabId) return;
        const cacheKey = `${taskTerminalKey(projectId, task.id)}|${newTabId}`;
        void pasteToTerminal(cacheKey, detail.command);
      } else {
        // Flex layout: add a fresh terminal panel; paste via task prefix —
        // the newest-mounted terminal becomes "active" and wins the match.
        layoutRef.current?.addPanel("terminal");
        const prefix = `${taskTerminalKey(projectId, task.id)}|`;
        void pasteToTerminal(prefix, detail.command);
      }
    };
    window.addEventListener("grove:terminal-inject", handler);
    return () => window.removeEventListener("grove:terminal-inject", handler);
  }, [layoutMode, projectId, task.id]);

  useImperativeHandle(ref, () => ({
    addPanel: handleAddPanel,
    ensurePanel: handleEnsurePanel,
    selectTabByIndex: (index: number) => {
      if (layoutMode === "ide") {
        return ideLayoutRef.current?.selectTabByIndex(index) ?? "no_tabs";
      }
      return layoutRef.current?.selectTabByIndex(index) ?? "no_tabs";
    },
    selectAdjacentTab: (delta: number) => {
      if (layoutMode === "ide") {
        return ideLayoutRef.current?.selectAdjacentTab(delta) ?? false;
      }
      return layoutRef.current?.selectAdjacentTab(delta) ?? false;
    },
    closeActiveTab: () => {
      if (layoutMode === "ide") {
        ideLayoutRef.current?.closeActiveTab();
      } else {
        layoutRef.current?.closeActiveTab();
      }
    },
    sendTerminalInput: handleSendTerminalInput,
  }), [handleAddPanel, handleEnsurePanel, handleSendTerminalInput, layoutMode]);

  // Overflow menu items
  const isArchived = task.status === "archived";
  const isLocal = task.isLocal === true;
  const canOperate = !isArchived && !isLocal;
  // Same enablement as the toolbar's Commit / Merge buttons below.
  const gitActions = useMemo<TaskGitActions>(() => ({
    onCommit, onMerge, commitDisabled: isArchived, mergeDisabled: !canOperate,
  }), [onCommit, onMerge, isArchived, canOperate]);

  // Panel + git op shortcuts — registered once per active TaskView so every
  // page that hosts one (TasksPage, BlitzPage, WorkPage) gets consistent
  // behavior. Previously each page registered its own copy with subtly
  // different `enabled` conditions, which is how WorkPage ended up with no
  // shortcuts at all. Gated by `!isArchived` since opening panels on an
  // archived task still makes sense, but git ops don't.
  const panelShortcutsEnabled = !isArchived && isActive;
  useKeyboardScope("workspace", isActive);

  // Maintain the catalog's expected context keys. The catalog declares
  // defaultWhen clauses like "selectedTask && !archived" everywhere;
  // without these being set, the KeyboardManager treats them as false
  // and the bindings never fire. TaskView is the canonical owner of
  // "we're inside a task workspace" state.
  useContextKey("taskSelected", true, isActive);
  useContextKey("inWorkspace", true, isActive);
  useContextKey("archived", isArchived, isActive);
  useContextKey("canOperate", canOperate, isActive);
  // panelOpen gates Mod+w (panel.closeActive). The IDE layout always boots
  // with the chat column visible (chatVisible defaults to true in
  // IDELayoutContainer's persisted state) and the flex layout always
  // renders at least one panel, so within TaskView there is always
  // *something* closeable. Setting this whenever TaskView is mounted
  // matches the catalog intent ("close the currently focused panel tab").
  // Fine-grained tracking of aux/info/chat visibility would require
  // hoisting IDELayoutContainer state; not worth it for one command.
  useContextKey("panelOpen", true, isActive);

  const panelEnabled = useCallback(() => panelShortcutsEnabled, [panelShortcutsEnabled]);
  const commitEnabled = useCallback(() => canOperate && !!onCommit, [canOperate, onCommit]);
  const syncEnabled = useCallback(() => canOperate && !!onSync, [canOperate, onSync]);
  const mergeEnabled = useCallback(() => canOperate && !!onMerge, [canOperate, onMerge]);
  const rebaseEnabled = useCallback(() => canOperate && !!onRebase, [canOperate, onRebase]);

  useCommand("panel.terminal.open", () => handleAddPanel("terminal"), { enabled: panelEnabled }, [handleAddPanel, panelEnabled]);
  useCommand("panel.editor.open", () => handleAddPanel("editor"), { enabled: panelEnabled }, [handleAddPanel, panelEnabled]);
  useCommand("panel.review.open", () => handleAddPanel("review"), { enabled: panelEnabled }, [handleAddPanel, panelEnabled]);
  useCommand("panel.graph.open", () => handleAddPanel("graph"), { enabled: panelEnabled }, [handleAddPanel, panelEnabled]);
  useCommand("panel.chat.open", () => handleAddPanel("chat"), { enabled: panelEnabled }, [handleAddPanel, panelEnabled]);
  useCommand(
    "panel.artifacts.open",
    () => handleAddPanel("artifacts"),
    { enabled: panelEnabled },
    [handleAddPanel, panelEnabled],
  );
  // Info-panel tabs (stats/git/notes/comments). routePanelCommand maps these
  // to focusInfoPanel(tab) in IDE mode and addPanel(type) in Flex mode, since
  // PanelType covers both. Same enabled gate as the other panel openers.
  useCommand("panel.stats.open", () => handleAddPanel("stats"), { enabled: panelEnabled }, [handleAddPanel, panelEnabled]);
  useCommand("panel.git.open", () => handleAddPanel("git"), { enabled: panelEnabled }, [handleAddPanel, panelEnabled]);
  useCommand("panel.notes.open", () => handleAddPanel("notes"), { enabled: panelEnabled }, [handleAddPanel, panelEnabled]);
  useCommand("panel.comments.open", () => handleAddPanel("comments"), { enabled: panelEnabled }, [handleAddPanel, panelEnabled]);
  // Git ops — only bound if the parent actually wired a handler (Studio
  // has no commit/merge/etc; Work may omit them on non-git projects).
  useCommand("git.commit", () => onCommit?.(), { enabled: commitEnabled }, [onCommit, commitEnabled]);
  useCommand("git.sync", () => onSync?.(), { enabled: syncEnabled }, [onSync, syncEnabled]);
  useCommand("git.merge", () => onMerge?.(), { enabled: mergeEnabled }, [onMerge, mergeEnabled]);
  useCommand("git.rebase", () => onRebase?.(), { enabled: rebaseEnabled }, [onRebase, rebaseEnabled]);

  // Panel / workspace toggles. Info panel toggle only meaningful in IDE
  // layout where the Info column actually exists; in Flex mode the same
  // info content lives as panel tabs (panel.review.open, etc) so the
  // catalog item maps to focusInfoPanel("stats") as a sensible default.
  useCommand(
    "panel.info.toggle",
    () => {
      if (layoutMode === "ide") {
        ideLayoutRef.current?.focusInfoPanel("stats");
      }
    },
    { enabled: panelEnabled },
    [layoutMode, panelEnabled],
  );

  // Workspace fullscreen toggle — same effect as the toolbar button.
  // mode.fullscreen.toggle (Mode category) and workspace.fullscreen.toggle
  // (Workspace category) are catalog aliases pointing at the same action.
  const activeWorkspaceCommand = useCallback(() => isActive, [isActive]);
  useCommand("workspace.fullscreen.toggle", toggleFullscreen, { enabled: activeWorkspaceCommand }, [toggleFullscreen, activeWorkspaceCommand]);
  useCommand("mode.fullscreen.toggle", toggleFullscreen, { enabled: activeWorkspaceCommand }, [toggleFullscreen, activeWorkspaceCommand]);

  // Workspace layout toggle — flip workspace_layout config between flex/ide
  // and refresh; refreshConfig reloads from backend so every TaskView
  // re-renders into the new layoutMode. Fire-and-forget; errors logged.
  const toggleLayoutMode = useCallback(() => {
    const next = layoutMode === "ide" ? "flex" : "ide";
    void patchConfig({ web: { workspace_layout: next } })
      .then(() => refreshConfig())
      .catch((err) => console.error("[TaskView] toggle layout failed:", err));
  }, [layoutMode, refreshConfig]);
  // While the docked layout stands in for a free layout that doesn't fit, there is no layout to switch to.
  const layoutToggleEnabled = useCallback(() => isActive && !freeFallback, [isActive, freeFallback]);
  useCommand("workspace.layout.toggle", toggleLayoutMode, { enabled: layoutToggleEnabled }, [toggleLayoutMode, layoutToggleEnabled]);
  useCommand("workspace.ideLayout.toggle", toggleLayoutMode, { enabled: layoutToggleEnabled }, [toggleLayoutMode, layoutToggleEnabled]);
  useCommand("mode.ide.layout.toggle", toggleLayoutMode, { enabled: layoutToggleEnabled }, [toggleLayoutMode, layoutToggleEnabled]);

  const overflowItems = useMemo<OverflowItem[]>(() => [
    ...(!isLocal && onRebase ? [{
      id: "rebase", label: "Rebase", icon: GitBranchPlus, onClick: onRebase,
      shortcut: "b", disabled: !canOperate,
    }] : []),
    ...(!isLocal && onArchive ? [{
      id: "archive", label: "Archive", icon: Archive, onClick: onArchive,
      variant: "warning" as const, disabled: isArchived, separator: true,
    }] : []),
    ...(onReset ? [{
      id: "reset", label: "Reset", icon: RotateCcw, onClick: onReset,
      variant: "warning" as const, disabled: isArchived,
      separator: isLocal,
    }] : []),
    ...(onClean ? [{
      id: "clean", label: "Clean", icon: Trash2, onClick: onClean,
      variant: "danger" as const,
    }] : []),
  ], [isLocal, onRebase, onArchive, onReset, onClean, canOperate, isArchived]);

  // On a phone every workspace action is listed in one sheet.
  const phoneActions = useMemo<OrbitPhoneAction[]>(() => [
    ...(onCommit ? [{ id: "commit", label: "Commit", icon: GitCommit, onClick: onCommit, disabled: isArchived }] : []),
    ...(onMerge ? [{ id: "merge", label: "Merge", icon: GitMerge, onClick: onMerge, disabled: !canOperate }] : []),
    ...(!isLocal && onSync ? [{ id: "sync", label: "Sync", icon: RefreshCw, onClick: onSync, disabled: !canOperate }] : []),
    ...overflowItems,
  ], [onCommit, onMerge, onSync, isLocal, isArchived, canOperate, overflowItems]);

  // Compact ghost actions after the panel toggles; the rest go to the
  // toolbar's ⋯ (with the workspace's own layout rows).
  const orbitOverflow = useMemo<PanelMenuItem[]>(() => overflowItems.map((item) => ({
    id: item.id,
    label: item.label,
    icon: item.icon,
    onSelect: item.onClick,
    disabled: item.disabled,
    danger: item.variant === "danger",
    shortcut: item.shortcut,
  })), [overflowItems]);
  // On touch the header needs its width for the title and the tools, so Commit
  // and Merge join the ⋯ menu, as they do in the phone sheet.
  const orbitTouchMenu = useMemo<PanelMenuItem[]>(() => phoneActions.map((item) => ({
    id: item.id,
    label: item.label,
    icon: item.icon,
    onSelect: item.onClick,
    disabled: item.disabled,
    danger: item.variant === "danger",
  })), [phoneActions]);
  const orbitWorkspaceActions = useMemo(() => (
    <>
      <ShareButton projectId={projectId} taskId={task.id} />
      {onCommit && (
        <Button variant="ghost" size="sm" onClick={onCommit} disabled={isArchived} title="Commit (c)">
          <GitCommit aria-hidden="true" />Commit
        </Button>
      )}
      {onMerge && (
        <Button variant="ghost" size="sm" onClick={onMerge} disabled={!canOperate} title="Merge (m)">
          <GitMerge aria-hidden="true" />Merge
        </Button>
      )}
      {!isLocal && onSync && (
        <Button variant="ghost" size="sm" iconOnly onClick={onSync} disabled={!canOperate} title="Sync (s)" aria-label="Sync">
          <RefreshCw aria-hidden="true" />
        </Button>
      )}
    </>
  ), [onCommit, onMerge, onSync, canOperate, isLocal, isArchived, projectId, task.id]);

  return (
    <TaskGitActionsContext.Provider value={gitActions}>
    <div className={`flex-1 flex flex-col h-full overflow-hidden ${fullscreen ? 'fixed inset-0 z-50 bg-[var(--color-bg)]' : ''}`}>
      {/* Layout area — fills remaining space */}
      <div ref={setLayoutArea} className="flex-1 min-h-0 relative">
        {layoutMode === "ide" ? (
          <IDELayoutContainer
            key={`${projectId}-${task.id}`}
            ref={ideLayoutRef}
            task={task}
            projectId={projectId}
            toolbarTrailing={coarseTouch ? undefined : orbitWorkspaceActions}
            phoneActions={phoneActions}
            isActive={isActive}
            toolbarMenu={coarseTouch ? orbitTouchMenu : orbitOverflow}
          />
        ) : (
          <FlexLayoutContainer
            key={`${projectId}-${task.id}`}
            ref={layoutRef}
            task={task}
            projectId={projectId}
            isActive={isActive}
            fullscreen={fullscreen}
            onToggleFullscreen={toggleFullscreen}
            toolbarTrailing={coarseTouch ? undefined : orbitWorkspaceActions}
            toolbarMenu={coarseTouch ? orbitTouchMenu : orbitOverflow}
            onLayoutChange={handleFlexLayoutChange}
          />
        )}
      </div>
    </div>
    </TaskGitActionsContext.Provider>
  );
});

TaskView.displayName = "TaskView";
