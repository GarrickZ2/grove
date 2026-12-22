import { useState, useMemo, useCallback, useEffect, useLayoutEffect, useRef } from "react";
import { motion, AnimatePresence, useIsPresent } from "framer-motion";
import { GitBranch } from "lucide-react";
import { hasNewSession } from "../Orbit/newSessionDrafts";
import { TaskView, type TaskViewHandle } from "./TaskView";
import { NewTaskDialog } from "./NewTaskDialog";
import { TaskOperationDialogs } from "./TaskOperationDialogs";
import { useProject, useCommandPalette } from "../../context";
import { useReportDebugId } from "../../perf/debugIdsStore";
import {
  useTaskPageState,
  usePostMergeArchive,
  useTaskOperations,
  buildCommands,
  useChatDeepLink,
} from "../../hooks";
import { useCommand, useDefineCommand, useKeyboardScope, contextKeyService } from "../../keyboard";
import {
  createTask as apiCreateTask,
  initGitRepo,
} from "../../api";
import { convertTaskResponse } from "../../utils/taskConvert";
import { writeTaskPageLocation } from "../../utils/navigationState";
import type { PendingArchiveConfirm } from "../../utils/archiveHelpers";
import type { PanelType } from "./PanelSystem/types";
import { justSwitched } from "../../context/workspaceSnapshots";

interface TasksPageProps {
  /** Initial task ID to select (from navigation) */
  initialTaskId?: string;
  /** Initial chat ID to focus inside the selected task (from navigation —
   *  e.g. tray popover Open with a specific chat). Dispatched via
   *  `useChatDeepLink`, consumed by TaskChat's `useInitialChatLoad`. */
  initialChatId?: string;
  /** Initial view mode to use (from navigation; "review" opens the Review panel) */
  initialViewMode?: string;
  restoringNavigation?: boolean;
  /** Callback when navigation data has been consumed */
  onNavigationConsumed?: () => void;
  /** When true, opens the New Task dialog on mount */
  initialOpenNewTask?: boolean;
  /** Whether the page is the currently visible surface. App.tsx keeps
   *  TasksPage mounted across nav switches (display:none) to preserve
   *  workspace state, so we forward visibility down to TaskView so it
   *  can drop the `workspace` keyboard scope while the user is on
   *  another page. Defaults to true for backwards compatibility. */
  pageVisible?: boolean;
}

/** A TaskView fading out after a task switch is no longer active, so it hands
 *  the shared Orbit toolbar slot to the incoming one instead of stacking. */
function PresentTaskView({ isActive, ...props }: React.ComponentProps<typeof TaskView>) {
  const isPresent = useIsPresent();
  return <TaskView {...props} isActive={isActive && isPresent} />;
}

export function TasksPage({ initialTaskId, initialChatId, initialViewMode, restoringNavigation = false, onNavigationConsumed, initialOpenNewTask, pageVisible = true }: TasksPageProps) {
  const { selectedProject, refreshSelectedProject } = useProject();
  const [back] = useState(justSwitched);
  const prevProjectIdRef = useRef<string | undefined>(selectedProject?.id);
  const isStudio = selectedProject?.projectType === "studio";

  const [showNewTaskDialog, setShowNewTaskDialog] = useState(initialOpenNewTask ?? false);
  useEffect(() => {
    if (initialOpenNewTask) {
      Promise.resolve().then(() => {
        setShowNewTaskDialog(true);
        onNavigationConsumed?.();
      });
    }
  }, [initialOpenNewTask, onNavigationConsumed]);
  const [isCreating, setIsCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [isFullscreen, setIsFullscreen] = useState(false);
  // Mirror fullscreen state onto <body> so the sidebar (lives in App.tsx,
  // out of TasksPage's tree) can be hidden via CSS. Otherwise toggling
  // "fullscreen" only hides the TaskView header — the sidebar stays and
  // squeezes the workspace, which is what users see as a UI break.
  useEffect(() => {
    document.body.classList.toggle("grove-workspace-fullscreen", isFullscreen);
    return () => {
      document.body.classList.remove("grove-workspace-fullscreen");
    };
  }, [isFullscreen]);
  const taskViewRef = useRef<TaskViewHandle>(null);

  // Archive confirmation state (shared between hooks)
  const [pendingArchiveConfirm, setPendingArchiveConfirm] = useState<PendingArchiveConfirm | null>(null);

  // Page state hook. A selected task is always open in its workspace.
  const [pageState, pageHandlers] = useTaskPageState();
  useReportDebugId("taskId", pageState.selectedTask?.id ?? null);

  // Post-merge archive hook
  const [postMergeState, postMergeHandlers] = usePostMergeArchive({
    projectId: selectedProject?.id ?? null,
    onRefresh: refreshSelectedProject,
    onShowMessage: pageHandlers.showMessage,
    onCleanup: () => {
      pageHandlers.setSelectedTask(null);
    },
    setPendingArchiveConfirm,
  });

  // Task operations hook
  const [opsState, opsHandlers] = useTaskOperations({
    projectId: selectedProject?.id ?? null,
    selectedTask: pageState.selectedTask,
    onRefresh: refreshSelectedProject,
    onShowMessage: pageHandlers.showMessage,
    onTaskArchived: () => {
      pageHandlers.setSelectedTask(null);
    },
    onTaskMerged: (taskId, taskName) => {
      postMergeHandlers.triggerPostMergeArchive(taskId, taskName);
    },
    setPendingArchiveConfirm,
  });

  // Active tasks for the current project. Backend already excludes Local
  // Task from the tasks array; Local Task has its own dedicated WorkPage route.
  const activeTasks = useMemo(
    () => (selectedProject?.tasks || []).filter((t) => t.status !== "archived"),
    [selectedProject],
  );

  // Handle initial task selection from navigation
  useEffect(() => {
    if (!selectedProject || selectedProject.taskCount !== undefined) return;
    if (!initialTaskId && !restoringNavigation) return;
    const task = activeTasks.find((t) => t.id === initialTaskId);
    if (!task && !restoringNavigation) return;

    // Apply selection and consume navigation together after the effect.
    // Cancel stale requests if the target changes before the callback runs.
    let cancelled = false;
    Promise.resolve().then(() => {
      if (cancelled) return;
      if (task) {
        pageHandlers.setSelectedTask(task);
        if (initialChatId || hasNewSession(selectedProject.id, task.id)) pageHandlers.setPendingPanel("chat");
        // Sent here to review the Task's changes (a Buddy's finished delegation).
        if (initialViewMode === "review") pageHandlers.setPendingPanel("review");
      }
      onNavigationConsumed?.();
    });
    return () => { cancelled = true; };
  }, [selectedProject, initialTaskId, initialChatId, initialViewMode, restoringNavigation, activeTasks, onNavigationConsumed, pageHandlers]);

  useEffect(() => {
    if (!pageVisible || !selectedProject || selectedProject.taskCount !== undefined || initialTaskId || restoringNavigation) return;
    if (pageState.selectedTask && !activeTasks.some(task => task.id === pageState.selectedTask?.id)) return;
    writeTaskPageLocation({
      projectId: selectedProject.id,
      taskId: pageState.selectedTask?.id ?? null,
    });
  }, [pageVisible, selectedProject, initialTaskId, restoringNavigation, activeTasks, pageState.selectedTask]);

  // Navigate to the specific chat session if provided (deep-link — tray,
  // notifications, the Dynamic Island live-activity alert, ...). Separate
  // from the task-selection effect above since it only needs to re-fire
  // when the chat id itself changes, not on every task-selection dep.
  useChatDeepLink({
    chatId: initialChatId,
    projectId: selectedProject?.id,
    taskId: initialTaskId,
  });

  // Reset workspace state when project changes (sidebar switch or notification navigation).
  // initialTaskId only suppresses the reset on the FIRST render where prevProjectIdRef
  // is still undefined (initial mount with a notification-target task) — otherwise a
  // stale initialTaskId that never matches activeTasks would freeze the workspace open
  // across all subsequent project switches.
  useEffect(() => {
    if (prevProjectIdRef.current !== selectedProject?.id) {
      const isInitialMount = prevProjectIdRef.current === undefined;
      prevProjectIdRef.current = selectedProject?.id;
      if (!isInitialMount || !initialTaskId) {
        pageHandlers.setSelectedTask(null);
      }
    }
  }, [selectedProject?.id, initialTaskId]); // eslint-disable-line react-hooks/exhaustive-deps

  // Sync selectedTask with latest project data after refresh
  useEffect(() => {
    if (!pageState.selectedTask || !selectedProject) return;
    const updated = selectedProject.localTask?.id === pageState.selectedTask.id
      ? selectedProject.localTask
      : (selectedProject.tasks || []).find((t) => t.id === pageState.selectedTask!.id);

    if (updated) {
      const isDifferent =
        updated.name !== pageState.selectedTask.name ||
        updated.branch !== pageState.selectedTask.branch ||
        updated.target !== pageState.selectedTask.target ||
        updated.status !== pageState.selectedTask.status ||
        updated.multiplexer !== pageState.selectedTask.multiplexer ||
        updated.createdBy !== pageState.selectedTask.createdBy ||
        updated.isLocal !== pageState.selectedTask.isLocal ||
        updated.createdAt.getTime() !== pageState.selectedTask.createdAt.getTime() ||
        updated.updatedAt.getTime() !== pageState.selectedTask.updatedAt.getTime();

      if (isDifferent) {
        pageHandlers.setSelectedTask(updated);
      }
    }
  }, [selectedProject, pageState.selectedTask, pageHandlers]);

  // Open a panel in the workspace (via pendingPanel so it also works while
  // the workspace is still mounting).
  const handleOpenPanel = useCallback((type: PanelType) => {
    pageHandlers.setPendingPanel(type);
  }, [pageHandlers]);

  // Process pendingPanel once the workspace is mounted
  useEffect(() => {
    if (pageState.inWorkspace && pageState.pendingPanel && taskViewRef.current) {
      if (pageState.pendingPanel === "chat") taskViewRef.current.ensurePanel("chat");
      else taskViewRef.current.addPanel(pageState.pendingPanel);
      pageHandlers.setPendingPanel(null);
    }
  }, [pageState.inWorkspace, pageState.pendingPanel, pageHandlers]);

  // Handle new task creation 
  const handleCreateTask = useCallback(
    async (name: string, targetBranch: string, notes: string) => {
      if (!selectedProject) return;
      setIsCreating(true);
      setCreateError(null);
      const notesArg = notes ? notes : undefined;
      let taskResponse: Awaited<ReturnType<typeof apiCreateTask>> | null = null;
      let createErr: unknown = null;
      try {
        // Create task and get the response
        taskResponse = await apiCreateTask(selectedProject.id, name, targetBranch, notesArg);
      } catch (err: unknown) {
        createErr = err;
      }
      if (createErr !== null) {
        console.error("Failed to create task:", createErr);
        if (createErr && typeof createErr === "object" && "message" in createErr) {
          const apiErr = createErr as { message: string };
          const msg = apiErr.message ? apiErr.message : "Failed to create task";
          setCreateError(msg);
        } else {
          setCreateError("Failed to create task");
        }
        setIsCreating(false);
        return;
      }
      if (taskResponse) {
        setShowNewTaskDialog(false);
        // Select the new task, which opens its Workspace (default panel chosen by FlexLayoutContainer)
        const newTask = convertTaskResponse(taskResponse);
        pageHandlers.setSelectedTask(newTask);
        // Async refresh, don't block UI
        refreshSelectedProject();
      }
      setIsCreating(false);
    },
    [selectedProject, refreshSelectedProject, pageHandlers]
  );

  const hasTask = !!pageState.selectedTask;
  const canOperate = hasTask && pageState.selectedTask!.status !== "archived";

  // --- Keyboard scopes & commands ---
  // `tasks` scope is active only while no task is open (the empty state);
  // TaskView pushes its own `workspace` scope when a task is selected.
  //
  // Gate on pageVisible too: TasksPage stays mounted (display:none) when the
  // user is on another route — e.g. the "work" route's Local Task workspace.
  // Without this gate the hidden TasksPage keeps `tasks` on the scope stack,
  // so WorkPage's `workspace` scope ends up stacked on a stale `tasks` scope.
  useKeyboardScope("tasks", pageVisible && !pageState.inWorkspace);

  // Context keys for when-expression evaluation. TaskView also sets these
  // while mounted, but its cleanup runs after TasksPage's render. We set
  // synchronously in render so the value is immediately available, and
  // re-apply in useLayoutEffect (sync, before paint) to override any
  // stale cleanup from a just-unmounted TaskView.
  //
  // CRITICAL: only write while THIS page is visible. TasksPage stays mounted
  // (display:none) when the user is on another route — e.g. the "work" route's
  // Local Task workspace, which renders its OWN TaskView and sets these keys
  // true. Writing here unconditionally would clobber that workspace's true
  // values with our empty pageState (inWorkspace=false, selectedTask=null),
  // making its panel shortcuts (Mod+Alt+T/R/E…) silently no-op because their
  // `taskSelected && !archived` when-clause evaluates false. When hidden we
  // stay out of the way and let the active page own these keys.
  const _taskSelectedKey = contextKeyService.createKey<boolean>("taskSelected", false);
  const _inWorkspaceKey = contextKeyService.createKey<boolean>("inWorkspace", false);
  if (pageVisible) {
    _taskSelectedKey.set(!!pageState.selectedTask);
    _inWorkspaceKey.set(pageState.inWorkspace);
  }
  useLayoutEffect(() => {
    if (!pageVisible) return;
    _taskSelectedKey.set(!!pageState.selectedTask);
    _inWorkspaceKey.set(pageState.inWorkspace);
  });

  const enabledTask = useCallback(() => hasTask, [hasTask]);
  useCommand("task.new", () => setShowNewTaskDialog(true), []);

  // Task lifecycle commands (catalog: workspace scope) — handlers come from
  // useTaskOperations. Gated by whether the operation makes sense for the
  // currently selected task. `task.duplicate` is not implemented (no API);
  // skipped here so it remains in the catalog as "not implemented" rather
  // than silently no-op.
  const enabledArchive = useCallback(() => canOperate, [canOperate]);
  const enabledReset = useCallback(
    () => canOperate && !isStudio,
    [canOperate, isStudio],
  );
  const enabledClean = useCallback(
    () => hasTask,
    [hasTask],
  );
  useCommand("task.rename", opsHandlers.handleRename, { enabled: enabledTask }, [opsHandlers, enabledTask]);
  useCommand("task.archive", () => { void opsHandlers.handleArchive(); }, { enabled: enabledArchive }, [opsHandlers, enabledArchive]);
  useCommand("task.reset", opsHandlers.handleReset, { enabled: enabledReset }, [opsHandlers, enabledReset]);
  useCommand("task.clean", opsHandlers.handleClean, { enabled: enabledClean }, [opsHandlers, enabledClean]);

  // --- Workspace tab switching (Cmd+1-9 / Cmd+Shift+[ ] / Cmd+W).
  // These live in the `workspace` scope (pushed by TaskView) so they only
  // fire while the user is inside a task workspace.
  const inWorkspace = pageState.inWorkspace;
  const isTauri = useMemo(() => !!((window as Window & { __TAURI__?: unknown }).__TAURI__), []);

  const makeTabSelectHandler = useCallback(
    (idx: number) => () => { taskViewRef.current?.selectTabByIndex(idx); },
    [],
  );
  useDefineCommand({
    id: "workspace.tab.select1",
    name: "Select Workspace Tab 1",
    category: "Workspace Tabs",
    defaultBindings: [{ key: "Mod+1" }],
    scope: "workspace",
    hidden: true,
    passThroughTextInput: true,
    handler: makeTabSelectHandler(0),
    enabled: () => inWorkspace,
  }, [inWorkspace, makeTabSelectHandler]);
  useDefineCommand({
    id: "workspace.tab.select2",
    name: "Select Workspace Tab 2",
    category: "Workspace Tabs",
    defaultBindings: [{ key: "Mod+2" }],
    scope: "workspace",
    hidden: true,
    passThroughTextInput: true,
    handler: makeTabSelectHandler(1),
    enabled: () => inWorkspace,
  }, [inWorkspace, makeTabSelectHandler]);
  useDefineCommand({
    id: "workspace.tab.select3",
    name: "Select Workspace Tab 3",
    category: "Workspace Tabs",
    defaultBindings: [{ key: "Mod+3" }],
    scope: "workspace",
    hidden: true,
    passThroughTextInput: true,
    handler: makeTabSelectHandler(2),
    enabled: () => inWorkspace,
  }, [inWorkspace, makeTabSelectHandler]);
  useDefineCommand({
    id: "workspace.tab.select4",
    name: "Select Workspace Tab 4",
    category: "Workspace Tabs",
    defaultBindings: [{ key: "Mod+4" }],
    scope: "workspace",
    hidden: true,
    passThroughTextInput: true,
    handler: makeTabSelectHandler(3),
    enabled: () => inWorkspace,
  }, [inWorkspace, makeTabSelectHandler]);
  useDefineCommand({
    id: "workspace.tab.select5",
    name: "Select Workspace Tab 5",
    category: "Workspace Tabs",
    defaultBindings: [{ key: "Mod+5" }],
    scope: "workspace",
    hidden: true,
    passThroughTextInput: true,
    handler: makeTabSelectHandler(4),
    enabled: () => inWorkspace,
  }, [inWorkspace, makeTabSelectHandler]);
  useDefineCommand({
    id: "workspace.tab.select6",
    name: "Select Workspace Tab 6",
    category: "Workspace Tabs",
    defaultBindings: [{ key: "Mod+6" }],
    scope: "workspace",
    hidden: true,
    passThroughTextInput: true,
    handler: makeTabSelectHandler(5),
    enabled: () => inWorkspace,
  }, [inWorkspace, makeTabSelectHandler]);
  useDefineCommand({
    id: "workspace.tab.select7",
    name: "Select Workspace Tab 7",
    category: "Workspace Tabs",
    defaultBindings: [{ key: "Mod+7" }],
    scope: "workspace",
    hidden: true,
    passThroughTextInput: true,
    handler: makeTabSelectHandler(6),
    enabled: () => inWorkspace,
  }, [inWorkspace, makeTabSelectHandler]);
  useDefineCommand({
    id: "workspace.tab.select8",
    name: "Select Workspace Tab 8",
    category: "Workspace Tabs",
    defaultBindings: [{ key: "Mod+8" }],
    scope: "workspace",
    hidden: true,
    passThroughTextInput: true,
    handler: makeTabSelectHandler(7),
    enabled: () => inWorkspace,
  }, [inWorkspace, makeTabSelectHandler]);
  useDefineCommand({
    id: "workspace.tab.select9",
    name: "Select Workspace Tab 9",
    category: "Workspace Tabs",
    defaultBindings: [{ key: "Mod+9" }],
    scope: "workspace",
    hidden: true,
    passThroughTextInput: true,
    handler: makeTabSelectHandler(8),
    enabled: () => inWorkspace,
  }, [inWorkspace, makeTabSelectHandler]);

  useDefineCommand({
    id: "workspace.tab.next",
    name: "Next Workspace Tab",
    category: "Workspace Tabs",
    defaultBindings: [{ key: "Mod+Shift+]" }],
    scope: "workspace",
    hidden: true,
    handler: () => { taskViewRef.current?.selectAdjacentTab(1); },
    enabled: () => inWorkspace,
  }, [inWorkspace]);
  useDefineCommand({
    id: "workspace.tab.previous",
    name: "Previous Workspace Tab",
    category: "Workspace Tabs",
    defaultBindings: [{ key: "Mod+Shift+[" }],
    scope: "workspace",
    hidden: true,
    handler: () => { taskViewRef.current?.selectAdjacentTab(-1); },
    enabled: () => inWorkspace,
  }, [inWorkspace]);

  // Close active tab: Cmd+W (Tauri) or Alt+W (web).
  useCommand(
    "panel.closeActive",
    () => taskViewRef.current?.closeActiveTab(),
    { enabled: () => inWorkspace },
    [inWorkspace],
  );
  // Browser builds (non-Tauri) historically supported Alt+W as a fallback
  // because Cmd+W is owned by the browser tab close.
  useDefineCommand({
    id: "workspace.tab.closeAlt",
    name: "Close Active Tab (Alt+W)",
    category: "Workspace Tabs",
    defaultBindings: [{ key: "Alt+w" }],
    scope: "workspace",
    hidden: true,
    handler: () => taskViewRef.current?.closeActiveTab(),
    enabled: () => inWorkspace && !isTauri,
  }, [inWorkspace, isTauri]);

  // Register page-level commands for Cmd+K command palette
  const {
    registerPageCommands,
    unregisterPageCommands,
    setInWorkspace: setContextInWorkspace,
    setPageContext,
  } = useCommandPalette();

  // Sync inWorkspace to context so App can disable Cmd+1-4 sidebar switching.
  // pageVisible-gated: TasksPage stays mounted (display:none) on other routes —
  // including the keep-alive WorkPage's Local Task workspace — and the visible
  // page owns the shared context; writing while hidden would clobber it.
  useEffect(() => {
    if (!pageVisible) return;
    setContextInWorkspace(pageState.inWorkspace);
    setPageContext(pageState.inWorkspace ? "workspace" : "tasks");
    return () => {
      setContextInWorkspace(false);
      setPageContext("default");
    };
  }, [pageVisible, pageState.inWorkspace, setContextInWorkspace, setPageContext]);
  const pageOptionsRef = useRef<Parameters<typeof buildCommands>[0]>(null!);
  // Build the latest options object during render (no setState/ref-write
  // side effect), then commit it into the ref in an effect.
  const pageOptions: Parameters<typeof buildCommands>[0] = {
    taskActions: {
      selectedTask: pageState.selectedTask,
      inWorkspace: pageState.inWorkspace,
      opsHandlers,
      onOpenPanel: (panel) => handleOpenPanel(panel as PanelType),
      onRefresh: refreshSelectedProject,
      onNewTask: () => setShowNewTaskDialog(true),
      isStudio,
    },
  };
  useEffect(() => {
    pageOptionsRef.current = pageOptions;
  });

  useEffect(() => {
    // registerPageCommands is a single shared slot. With WorkPage now also
    // keep-alive (always mounted once visited), whichever page becomes
    // visible must take the slot back — hence the pageVisible gate + dep.
    if (!pageVisible) return;
    registerPageCommands(() => buildCommands(pageOptionsRef.current));
    return () => unregisterPageCommands();
  }, [pageVisible, registerPageCommands, unregisterPageCommands]);

  // If no project selected
  if (!selectedProject) {
    return (
      <div className="flex items-center justify-center h-full">
        <p className="text-[var(--color-text-muted)]">
          Select a project to view tasks
        </p>
      </div>
    );
  }

  // Non-git project: Tasks require git worktrees, show init prompt (skip for Studio).
  if (!selectedProject.isGitRepo && !isStudio) {
    return <NonGitTasksEmptyState projectId={selectedProject.id} onRefresh={refreshSelectedProject} />;
  }

  // Right after a switch to another Project the selection is still the old
  // Project's Task until the reset below runs: never open it under the new one.
  const shownTask = pageState.selectedTask && activeTasks.some((task) => task.id === pageState.selectedTask?.id)
    ? pageState.selectedTask
    : null;

  return (
    <motion.div
      initial={back ? false : { opacity: 0, y: 20 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.3 }}
      className="h-full flex flex-col"
    >
      {/* Main Content */}
      <div className="flex-1 relative overflow-hidden">
        {!pageState.selectedTask && !showNewTaskDialog && (
          <div className="h-full flex items-center justify-center text-sm text-[var(--color-text-muted)]">
            Select a session from the sidebar to start working
          </div>
        )}
        {/* Keep one TaskView mounted while only its responsive layout changes. */}
        <AnimatePresence mode="popLayout">
          {shownTask && (
            <motion.div
              key={shownTask.id}
              initial={justSwitched() ? false : { opacity: 0, scale: 0.97 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.97 }}
              transition={{ duration: 0.35, ease: [0.25, 1, 0.5, 1] }}
              className="absolute inset-0 flex gap-1"
            >
              <PresentTaskView
                ref={taskViewRef}
                isActive={pageVisible}
                projectId={selectedProject.id}
                task={shownTask}
                fullscreen={isFullscreen}
                onFullscreenChange={setIsFullscreen}
                onCommit={isStudio ? undefined : opsHandlers.handleCommit}
                onRebase={isStudio ? undefined : opsHandlers.handleRebase}
                onSync={isStudio ? undefined : opsHandlers.handleSync}
                onMerge={isStudio ? undefined : opsHandlers.handleMerge}
                onArchive={opsHandlers.handleArchive}
                onClean={opsHandlers.handleClean}
                onReset={isStudio ? undefined : opsHandlers.handleReset}
              />
            </motion.div>
          )}
        </AnimatePresence>
      </div>

      {/* Operation Message Toast */}
      <AnimatePresence>
        {pageState.operationMessage && (
          <motion.div
            initial={{ opacity: 0, y: -20 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -20 }}
            className="fixed top-4 left-1/2 -translate-x-1/2 z-50 px-4 py-2 rounded-lg bg-[var(--color-bg-secondary)] border border-[var(--color-border)] shadow-lg"
          >
            <span className="text-sm text-[var(--color-text)]">{pageState.operationMessage}</span>
          </motion.div>
        )}
      </AnimatePresence>

      {/* New Task Dialog */}
      <NewTaskDialog
        key={showNewTaskDialog ? "open" : "closed"}
        isOpen={showNewTaskDialog}
        onClose={() => {
          setShowNewTaskDialog(false);
          setCreateError(null);
        }}
        onCreate={handleCreateTask}
        isLoading={isCreating}
        externalError={createError}
      />

      {/* Shared operation dialogs (Commit / Merge / Clean / Reset / Rebase / Archive / PostMerge / DirtyBranch) */}
      <TaskOperationDialogs
        task={pageState.selectedTask}
        opsState={opsState}
        opsHandlers={opsHandlers}
        postMergeState={postMergeState}
        postMergeHandlers={postMergeHandlers}
        pendingArchiveConfirm={pendingArchiveConfirm}
      />

    </motion.div>
  );
}

/**
 * Empty state shown on the Tasks page when the project is not a Git repository.
 * Tasks require git worktrees, so the page prompts the user to initialize git.
 */
function NonGitTasksEmptyState({
  projectId,
  onRefresh,
}: {
  projectId: string;
  onRefresh: () => Promise<void>;
}) {
  const [isInitializing, setIsInitializing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleInit = async () => {
    setIsInitializing(true);
    setError(null);
    let initErr: unknown = null;
    try {
      await initGitRepo(projectId);
      await onRefresh();
    } catch (err: unknown) {
      initErr = err;
    }
    if (initErr !== null) {
      if (initErr && typeof initErr === "object" && "message" in initErr) {
        const m = (initErr as { message: string }).message;
        setError(m ? m : "Failed to initialize Git");
      } else {
        setError("Failed to initialize Git");
      }
    }
    setIsInitializing(false);
  };

  return (
    <div className="flex items-center justify-center h-full px-6">
      <div className="max-w-md w-full text-center">
        <div className="mx-auto mb-6 w-16 h-16 rounded-full bg-[var(--color-bg-secondary)] flex items-center justify-center border border-[var(--color-border)]">
          <GitBranch className="w-8 h-8 text-[var(--color-text-muted)]" />
        </div>
        <h2 className="text-xl font-semibold text-[var(--color-text)] mb-2">
          Tasks require Git
        </h2>
        <p className="text-sm text-[var(--color-text-muted)] mb-6">
          Tasks run in isolated Git worktrees, which need a Git repository in this project.
          Initialize Git to unlock task creation, review and merge workflows.
        </p>
        <button
          onClick={handleInit}
          disabled={isInitializing}
          className="inline-flex items-center gap-2 px-4 py-2 rounded-md bg-[var(--color-highlight)] text-white text-sm font-medium hover:opacity-90 transition-opacity disabled:opacity-50 disabled:cursor-not-allowed"
        >
          <GitBranch className="w-4 h-4" />
          {isInitializing ? "Initializing..." : "Initialize Git Repository"}
        </button>
        {error && (
          <p className="mt-4 text-xs text-[var(--color-error)]">{error}</p>
        )}
      </div>
    </div>
  );
}
