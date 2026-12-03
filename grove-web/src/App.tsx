import { BuddyOverlay } from "./components/Buddy/BuddyOverlay";
import { BUDDY_NAVIGATE_EVENT } from "./components/Buddy/buddyNavigation";
import { useBuddyOpen } from "./hooks/useBuddyOpen";
import { BuddyLaunchContext } from "./components/Buddy/buddyLaunchContext";
import { invokeQuiet, isTauriShell as inTauriShell } from "./utils/tauriShell";
import { IosLiveActivity } from "./ios/IosLiveActivity";
import { isIosClient } from "./utils/platform";
import { useState, useContext, useEffect, useLayoutEffect, useCallback, useRef, useSyncExternalStore, type CSSProperties } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { listen } from "@tauri-apps/api/event";
import { invoke } from "@tauri-apps/api/core";
import type { ShortcutHandler } from "@tauri-apps/plugin-global-shortcut";
import { Sidebar } from "./components/Layout/Sidebar";
import { PluginFrame } from "./components/Plugins/PluginFrame";
import { PluginIcon } from "./components/Plugins/PluginIcon";
import { OrbitPluginPage } from "./components/Plugins/OrbitPluginPage";
import { findPluginPage, pluginPageEntries, pluginPageTitle } from "./components/Plugins/pluginPages";
import { performPluginNavigation, PLUGIN_NAVIGATE_EVENT, type PluginNavigateDetail } from "./components/Plugins/pluginNavigation";
import { listActivePlugins, PLUGINS_CHANGED_EVENT, type Plugin } from "./api/plugins";
import { MobileHeader } from "./components/Layout/MobileHeader";
import { MobileDrawer } from "./components/Layout/MobileDrawer";
import { NotificationPopover } from "./components/Layout/NotificationPopover";
import { OrbitSidebar } from "./components/Layout/OrbitSidebar";
import { TransferDock } from "./transfers/TransferDock";
import { GroveSplash } from "./components/Layout/GroveSplash";
import { OrbitPhoneHeader, ORBIT_PHONE_SHOW_CHAT_EVENT } from "./components/Layout/OrbitPhoneHeader";
import { useOrbitDrawerSwipe } from "./components/Layout/useOrbitDrawerSwipe";
import { useOrbitSidebarSwipe } from "./components/Layout/useOrbitSidebarSwipe";
import { ORBIT_FOLD_MENU_EVENT, useBookFold, useLaptopFold } from "./hooks/useBookFold";
import { OrbitNewChat } from "./components/Orbit/OrbitNewChat";
import { beginNewSession, endNewSession, newSessionShown, useNewSession } from "./components/Orbit/newSessionDrafts";
import { LOCAL_TASK_ID, resolveLocalTask } from "./utils/localTask";
import { OrbitSettingsPage } from "./orbit/settings/OrbitSettingsPage";
import { OrbitDashboardPage } from "./orbit/dashboard/OrbitDashboardPage";
import { OrbitStatisticsPage } from "./orbit/statistics/OrbitStatisticsPage";
import { OrbitMemoryPage } from "./orbit/memory/OrbitMemoryPage";
import { OrbitExtensionsPage } from "./orbit/extensions/OrbitExtensionsPage";
import { OrbitAutomationPage } from "./orbit/automation/OrbitAutomationPage";
import { ConnectDialog, SettingsPage } from "./components/Config";
import { DashboardPage } from "./components/Dashboard";
import { BlitzPage } from "./components/Blitz";
import { TasksPage } from "./components/Tasks/TasksPage";
import { ResourcePage } from "./components/Studio";
import { OrbitStudioPage } from "./orbit/studio/OrbitStudioPage";
import { OrbitProjectsPage } from "./orbit/projects/OrbitProjectsPage";
import { WorkPage } from "./components/Work";
import { ProjectsPage } from "./components/Projects";
import { MissingProjectState } from "./components/Projects/MissingProjectState";
import { AddProjectDialog } from "./components/Projects/AddProjectDialog";
import { WelcomePage } from "./components/Welcome";
import type { WelcomeAction } from "./components/Welcome/WelcomePage";
import type { CodingTab } from "./components/Projects/AddProjectDialog";
import { InterfaceChoiceDialog } from "./components/Orbit/InterfaceChoiceDialog";
import { StandaloneReviewPage } from "./components/Review";
import { PublicSharePage } from "./components/Share/PublicSharePage";
import { SharedTaskPage } from "./components/Share/SharedTaskPage";
import { ShareOpener } from "./components/Share/ShareOpener";
import { HelpOverlay } from "./components/Tasks/HelpOverlay";
import { SkillsPage } from "./components/Skills";
import { AIPage, GlobalAgentVoiceRuntime, GlobalAudioRecorder } from "./components/AI";
import { AutomationPage } from "./components/Automation/AutomationPage";
import { MemoryPage } from "./components/Memory";
import { ProjectStatsPage } from "./components/Stats/ProjectStatsPage";
import { UpdateBanner } from "./components/ui/UpdateBanner";
import { CommandPalette } from "./components/ui/CommandPalette";
import { ProjectCommandPalette } from "./components/ui/ProjectCommandPalette";
import { TaskCommandPalette } from "./components/ui/TaskCommandPalette";
import { ThemeProvider, BannerProvider, ProjectProvider, TerminalThemeProvider, NotificationProvider, ConfigProvider, CommandPaletteProvider, PreviewCommentProvider, useProject, useCommandPalette, useTheme, useConfig } from "./context";
import { ConfirmDialog } from "./components/Dialogs";
import { useReportDebugId } from "./perf/debugIdsStore";
import { McpAuthorizePage } from './orbit/firstrun/McpAuthorizePage';
import { AuthGate } from "./components/AuthGate";
import { OptionalPerfProfiler } from "./perf/profilerShim";
import type { Task } from "./data/types";
import { getConfig, patchConfig, openIDE, openTerminal } from "./api";
import { getMachineApiBase, subscribeMachineApiBase } from "./api/client";
import { listMarketplace } from "./api/marketplace";
import { setMarketplaceIcons } from "./utils/agentIcon";
import { useIsMobile, buildCommands, useAddLibraryHashHandler } from "./hooks";
import { TabletAsDesktopContext } from "./hooks/useIsMobile";
import { useDuoRail, useDuoTopStrip } from "./hooks/useDuoRail";
import { OrbitDuoRail } from "./components/Layout/OrbitDuoRail";
import { OrbitTentView } from "./components/Layout/OrbitTentView";
import type { UseCommandsOptions } from "./hooks/useCommands";
import { REPO_NAV_IDS, STUDIO_NAV_IDS } from "./data/nav";
import { readLastProjectView, writeLastProjectView } from "./utils/lastProjectView";
import { readNavigationState, restoredTaskNavigation, writeNavigationState } from "./utils/navigationState";
import { isStandaloneDisplay } from "./utils/standalone";
import { updateView } from "./utils/viewReporter";
import { fuzzyFindByName } from "./utils/fuzzySearch";
import { useCommand, useContextKey, commandRegistry } from "./keyboard";
import { ActionCommandPalette } from "./components/Palette/ActionCommandPalette";
import { OrbitInterfaceProvider } from "./orbit/ui/OrbitInterfaceProvider";
import { OrbitFirstRun } from "./orbit/firstrun/OrbitFirstRun";

export type TasksMode = "zen" | "blitz";

const isTauriShellForTrafficLights = !isIosClient && typeof window !== "undefined" && (
  "__TAURI__" in window ||
  "__TAURI_INTERNALS__" in window
);

const isMacForTrafficLights = typeof navigator !== "undefined" && (
  /Mac|iPhone|iPad|iPod/i.test(navigator.userAgent || "") ||
  /Mac|iPhone|iPad/i.test(navigator.platform || "")
);

// Island mode floats the sidebar away from the top-left corner, so the IDE
// toolbar becomes the top-left-most thing on screen and shares the traffic
// lights' row instead of sitting below them like every other page does.
// Matches the pattern used elsewhere (e.g. Tasks page): give main extra top
// clearance in island mode instead of squeezing the toolbar sideways.
const shouldAvoidTrafficLightsInIsland = isTauriShellForTrafficLights && isMacForTrafficLights;

// Register a process-global hotkey that survives a webview reload (Cmd+R).
// The native registration lives on the Rust side and lingers after a reload
// while its JS callback dies, so the next mount's register() throws "already
// registered" and the fresh callback never binds (the shortcut goes dead). We
// catch that, clear the stale binding, and retry once. Returns a cleanup that
// unregisters on unmount; a no-op outside Tauri or when the shortcut is empty.
function registerGlobalShortcut(
  displayShortcut: string,
  handler: ShortcutHandler,
  label: string,
): () => void {
  const isTauri = !!((window as Window & {
    __TAURI__?: unknown;
    __TAURI_INTERNALS__?: unknown;
  }).__TAURI__ || (window as Window & { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__);
  if (isIosClient || !isTauri || !displayShortcut) return () => {};

  const tauriShortcut = displayShortcut
    .split("+")
    .map((part) => part === "Cmd" ? "CommandOrControl" : part === "Ctrl" ? "Control" : part)
    .join("+");
  let registered = false;
  let disposed = false;
  const unregisterShortcut = () => {
    import("@tauri-apps/plugin-global-shortcut")
      .then(({ unregister }) => unregister(tauriShortcut))
      .catch((err) => console.error(`Failed to unregister ${label} shortcut:`, err));
  };

  import("@tauri-apps/plugin-global-shortcut")
    .then(async ({ register, unregister }) => {
      if (disposed) return false;
      try {
        await register(tauriShortcut, handler);
      } catch {
        // Stale registration from a prior reload blocks us — drop it and retry
        // once so the live callback actually binds.
        try {
          await unregister(tauriShortcut);
        } catch {
          // Nothing stale to clear — fall through to the retry.
        }
        await register(tauriShortcut, handler);
      }
      return true;
    })
    .then((didRegister) => {
      if (!didRegister) return;
      if (disposed) {
        unregisterShortcut();
        return;
      }
      registered = true;
    })
    .catch((err) => {
      if (!disposed) console.error(`Failed to register ${label} shortcut:`, err);
    });

  return () => {
    disposed = true;
    if (!registered) return;
    unregisterShortcut();
  };
}

const ORBIT_PAGE_TITLES: Record<string, string> = {
  dashboard: "Dashboard", resource: "Studio", memory: "Memory", skills: "Extensions",
  automation: "Automation", ai: "AI", statistics: "Statistics", settings: "Settings", projects: "Projects",
};

// Main sidebar nav items for Cmd+1-8 and Option+Cmd+Up/Down cycling.
// "settings" and "projects" are excluded as they are utility pages, not part of the main nav cycle.
function AppContent({ pageVisible = true }: { pageVisible?: boolean }) {
  "use no memo";
  // AppContent uses two dynamic `import()` calls for code-splitting heavy
  // panels. React Compiler 1.0 can't lower dynamic imports, so we opt
  // this root component out. Affected children are still memoized normally.

  // Handle libraries.excalidraw.com "Add to Excalidraw" callback once at
  // load: if the URL hash carries `addLibrary=`, fetch the library, ask the
  // user to confirm via ConfirmDialog (rendered below), then install and
  // broadcast to peer tabs. Runs on any landing page — the callback tab
  // can't be guaranteed to land on a sketch view.
  const buddies = useContext(BuddyLaunchContext);
  const addLibrary = useAddLibraryHashHandler();

  const [restoredNavigation] = useState(readNavigationState);
  const [activeItem, setActiveItem] = useState(restoredNavigation?.page ?? "dashboard");
  const [connectOpen, setConnectOpen] = useState(false);
  const { isMobile: viewportMobile, isTablet } = useIsMobile();
  const { config: globalConfig } = useConfig();
  const orbit = globalConfig?.web.interface === "orbit";
  // Orbit folds the AI page into Settings → Voice & AI; Workbench keeps the page.
  const openAISettings = useCallback(() => {
    if (!orbit) {
      setActiveItem("ai");
      return;
    }
    const tab = window.sessionStorage.getItem("grove:ai-settings-tab");
    window.sessionStorage.removeItem("grove:ai-settings-tab");
    const page = tab === "agent_voice" ? "call" : tab === "providers" ? "providers" : "voice";
    setActiveItem("settings");
    // OrbitSettingsPage opens the page named by #settings-<id>.
    setTimeout(() => {
      window.location.hash = `#settings-${page}`;
    }, 50);
  }, [orbit]);
  // Orbit keeps its desktop layout on tablets; only phones get the mobile one.
  const isMobile = viewportMobile && !(orbit && isTablet);
  const orbitPhone = orbit && isMobile;
  const laptopFold = useLaptopFold();
  const laptopFolded = !!laptopFold && orbit && !isMobile;
  // iPhone Duo in the iOS app: Grove's controls move onto the column beside the screen.
  const duoRail = useDuoRail() && orbit && !laptopFolded;
  // iPhone Duo's inner screen upright: its column is a strip across the top;
  // the phone header moves up into it instead of starting below it.
  const duoTopStrip = useDuoTopStrip() && orbitPhone;
  useEffect(() => {
    document.documentElement.classList.toggle("grove-duo-top", duoTopStrip);
    return () => document.documentElement.classList.remove("grove-duo-top");
  }, [duoTopStrip]);
  // Both shells pad by the side safe-area insets, which keeps content out of a
  // sideways iPhone's Dynamic Island and iPhone Duo's column; the page's own
  // background still fills them.
  const foldGrabY = useRef(0);
  const [preferredTasksMode, setTasksMode] = useState<TasksMode>(restoredNavigation?.tasksMode ?? "zen");
  const tasksMode: TasksMode = isMobile || orbit ? "zen" : preferredTasksMode;
  // Ref mirror of tasksMode for use inside stable callbacks (e.g. the
  // tray:navigate listener) that capture the initial closure and would
  // otherwise see a stale mode. Sync via effect — refs cannot be
  // mutated during render.
  const tasksModeRef = useRef(tasksMode);
  useEffect(() => {
    tasksModeRef.current = tasksMode;
  }, [tasksMode]);
  const [tasksExitSignal, setTasksExitSignal] = useState(0);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => {
    try {
      return window.localStorage.getItem("grove:sidebar.mode") === "collapsed";
    } catch {
      return false;
    }
  });
  // Three-state sidebar mode: full → collapsed → island (Dynamic Island).
  // Kept in addition to `sidebarCollapsed` for the legacy Mod+B toggle path —
  // `effectiveSidebarMode` derives a single SSoT below.
  const [sidebarIsland, setSidebarIsland] = useState(() => {
    try {
      return window.localStorage.getItem("grove:sidebar.mode") === "island";
    } catch {
      return false;
    }
  });
  // Persist the user's sidebar choice across app restarts and window resizes.
  useEffect(() => {
    try {
      window.localStorage.setItem(
        "grove:sidebar.mode",
        sidebarIsland ? "island" : (sidebarCollapsed ? "collapsed" : "expanded")
      );
    } catch {
      /* ignore */
    }
  }, [sidebarIsland, sidebarCollapsed]);
  // Approximate native macOS "scroll bars: when scrolling" behavior. Listen
  // for any scroll event in capture phase and flip a body class so the
  // .blitz-area scrollbar thumb appears for ~900ms after the last scroll,
  // then fades away. CSS-only :hover proved unreliable (webkit pseudo-
  // elements don't always honor ancestor hover state for scrollbar
  // visibility), so this is the standard escape hatch.
  useEffect(() => {
    let hideTimer: ReturnType<typeof setTimeout> | undefined;
    const onScroll = () => {
      document.body.classList.add("grove-scrolling");
      if (hideTimer) clearTimeout(hideTimer);
      hideTimer = setTimeout(() => {
        document.body.classList.remove("grove-scrolling");
      }, 900);
    };
    document.addEventListener("scroll", onScroll, true);
    return () => {
      document.removeEventListener("scroll", onScroll, true);
      if (hideTimer) clearTimeout(hideTimer);
      document.body.classList.remove("grove-scrolling");
    };
  }, []);

  // Drag fallback for externally loaded Tauri webviews. Only handle the
  // first press: Tauri owns double-click maximization, which runs on mouseup
  // on macOS. Starting another native drag on the second press consumes it.
  useEffect(() => {
    let win: { startDragging: () => Promise<void> } | null = null;
    let cancelled = false;
    import("@tauri-apps/api/window")
      .then((mod) => {
        if (cancelled) return;
        win = mod.getCurrentWindow();
      })
      .catch(() => {
        // Not in Tauri runtime — leave win null, handler becomes a no-op
      });

    const handler = (e: MouseEvent) => {
      if (!win || e.button !== 0 || e.detail !== 1 || e.defaultPrevented) return;
      const target = e.target;
      if (!(target instanceof Element)) return;
      // Native dragging can consume the mouse-up needed for a button click,
      // especially on Windows. Keep interactive descendants out of dragging.
      if (target.closest(
        'button, a[href], input, textarea, select, [role="button"], [role="link"], [contenteditable]:not([contenteditable="false"])',
      )) return;
      if (!target.closest('[data-window-drag-strip]')) return;
      void win.startDragging().catch(() => {});
    };
    document.addEventListener("mousedown", handler);
    return () => {
      cancelled = true;
      document.removeEventListener("mousedown", handler);
    };
  }, []);

  // Desktop sidebar mode follows the user's choice at every window width.
  const effectiveSidebarMode: "expanded" | "collapsed" | "island" = sidebarIsland
    ? "island"
    : (sidebarCollapsed ? "collapsed" : "expanded");
  const setSidebarMode = useCallback((next: "expanded" | "collapsed" | "island") => {
    setSidebarIsland(next === "island");
    setSidebarCollapsed(next === "collapsed");
  }, []);
  // A book fold gives each screen to the workspace; flattening brings the sidebar back.
  const folded = (!!useBookFold() && orbit && !isMobile) || laptopFolded;
  const sidebarBeforeFoldRef = useRef<typeof effectiveSidebarMode | null>(null);
  useEffect(() => {
    if (folded && !sidebarBeforeFoldRef.current) {
      sidebarBeforeFoldRef.current = effectiveSidebarMode;
      setSidebarMode("collapsed");
    } else if (!folded && sidebarBeforeFoldRef.current) {
      setSidebarMode(sidebarBeforeFoldRef.current);
      sidebarBeforeFoldRef.current = null;
    }
  }, [folded, effectiveSidebarMode, setSidebarMode]);
  useEffect(() => {
    const open = () => setSidebarMode("expanded");
    window.addEventListener(ORBIT_FOLD_MENU_EVENT, open);
    return () => window.removeEventListener(ORBIT_FOLD_MENU_EVENT, open);
  }, [setSidebarMode]);
  const setSidebarCollapsedBySwipe = useCallback((next: boolean) => setSidebarMode(next ? "collapsed" : "expanded"), [setSidebarMode]);
  useOrbitSidebarSwipe({ enabled: orbit && !isMobile, collapsed: effectiveSidebarMode === "collapsed", onCollapsedChange: setSidebarCollapsedBySwipe });
  const [hasExitedWelcome, setHasExitedWelcome] = useState(restoredNavigation?.hasExitedWelcome ?? false);
  const [navigationData, setNavigationData] = useState(() => restoredTaskNavigation(restoredNavigation));

  // Installed plugins that contribute a top-level sidebar page.
  // the sidebar renders a nav entry per plugin (id `plugin:<id>`) and
  // renderContent renders the plugin full-page when one is active.
  const [sidebarPlugins, setSidebarPlugins] = useState<Plugin[]>([]);
  useEffect(() => {
    let cancelled = false;
    const load = () => {
      listActivePlugins()
        .then((ps) => {
          if (cancelled) return;
          const nextSidebarPlugins = ps.filter((p) => p.contributes?.sidebar);
          setSidebarPlugins(nextSidebarPlugins);
          setActiveItem((current) => {
            if (!current.startsWith("plugin:")) return current;
            const pluginId = current.slice("plugin:".length);
            return nextSidebarPlugins.some((plugin) => plugin.id === pluginId) ? current : "skills";
          });
        })
        .catch(() => {
          if (!cancelled) setSidebarPlugins([]);
        });
    };
    load();
    window.addEventListener(PLUGINS_CHANGED_EVENT, load);
    return () => {
      cancelled = true;
      window.removeEventListener(PLUGINS_CHANGED_EVENT, load);
    };
  }, []);
  const { selectedProject, currentProjectId, isLoading, selectProject, projects, addProject, createNewProject, cloneProject, refreshProjects, refreshSelectedProject } = useProject();
  useReportDebugId("projectId", selectedProject?.id ?? null);
  const [showAddProject, setShowAddProject] = useState(false);
  const [addProjectInitialMode, setAddProjectInitialMode] = useState<"coding" | "studio">("coding");
  const [addProjectInitialTab, setAddProjectInitialTab] = useState<CodingTab>("existing");
  const [isAddingProject, setIsAddingProject] = useState(false);
  const [addProjectError, setAddProjectError] = useState<string | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  // Lets what sits outside the page (iPhone Duo's column) dim with the drawer.
  useEffect(() => {
    document.documentElement.classList.toggle("grove-drawer-open", drawerOpen);
    return () => document.documentElement.classList.remove("grove-drawer-open");
  }, [drawerOpen]);
  const orbitDrawerRef = useRef<HTMLDivElement>(null);
  const orbitStageRef = useRef<HTMLDivElement>(null);
  const orbitScrimRef = useRef<HTMLButtonElement>(null);
  useOrbitDrawerSwipe({ enabled: orbitPhone, open: drawerOpen, onOpenChange: setDrawerOpen, drawerRef: orbitDrawerRef, pageRef: orbitStageRef, scrimRef: orbitScrimRef });
  const [mobileNotifOpen, setMobileNotifOpen] = useState(false);
  const [showHelp, setShowHelp] = useState(false);
  const {
    open: openCommandPalette,
    toggle: toggleCommandPalette,
    openProjectPalette, openTaskPalette,
    toggleProjectPalette, toggleTaskPalette,
    closeProjectPalette, closeTaskPalette,
    projectPaletteOpen, taskPaletteOpen,
    registerGlobalCommands,
    inWorkspace,
  } = useCommandPalette();
  const { theme, mode: themeMode, setAppearance } = useTheme();
  const navItems: readonly string[] = selectedProject?.projectType === "studio" ? STUDIO_NAV_IDS : REPO_NAV_IDS;

  // Navigate sidebar by absolute index or relative delta (based on current active item)
  const navigateSidebar = useCallback((indexOrDelta: number, relative?: boolean) => {
    if (relative) {
      const currentIndex = navItems.indexOf(activeItem);
      const baseIndex = currentIndex >= 0 ? currentIndex : 0;
      const nextIndex = (baseIndex + indexOrDelta + navItems.length) % navItems.length;
      setActiveItem(navItems[nextIndex]);
    } else {
      const nextItem = navItems[indexOrDelta];
      if (nextItem) setActiveItem(nextItem);
    }
  }, [activeItem, navItems]);

  // Global context keys — feed catalog `when` expressions for nav.* /
  // project.* / mode.* etc. Last-write-wins; we own these four at the
  // App level.
  useContextKey("projectSelected", !!selectedProject);
  useContextKey("studioProject", selectedProject?.projectType === "studio");
  useContextKey("inZenMode", tasksMode === "zen");
  useContextKey("inBlitzMode", tasksMode === "blitz");

  // Allow any page's "help" button (e.g. Blitz toolbar) to open the same
  // overlay by dispatching a custom event instead of duplicating state.
  useEffect(() => {
    const open = () => setShowHelp(true);
    window.addEventListener("grove:open-help", open);
    return () => window.removeEventListener("grove:open-help", open);
  }, []);

  useEffect(() => {
    window.addEventListener("grove:open-ai-settings", openAISettings);
    return () => window.removeEventListener("grove:open-ai-settings", openAISettings);
  }, [openAISettings]);

  // Plugin bridge `host.navigate`: PluginFrame validates the request (own page
  // only, known settings sections) and hands it here; we answer synchronously.
  useEffect(() => {
    const onPluginNavigate = (event: Event) => {
      performPluginNavigation((event as CustomEvent<PluginNavigateDetail>).detail, {
        pagePlugins: sidebarPlugins,
        orbit,
        setActiveItem,
        // OrbitSettingsPage opens the page named by #settings-<id>.
        openSettingsSection: (section) => {
          setTimeout(() => {
            window.location.hash = `#settings-${section}`;
          }, 50);
        },
      });
    };
    window.addEventListener(PLUGIN_NAVIGATE_EVENT, onPluginNavigate);
    return () => window.removeEventListener(PLUGIN_NAVIGATE_EVENT, onPluginNavigate);
  }, [sidebarPlugins, orbit]);

  // Mobile virtual-keyboard tracker: exposes the keyboard height as a global
  // CSS variable (--grove-kb-inset). Bottom-anchored UI uses
  // `bottom: var(--grove-kb-inset, 0)` to lift above the keyboard on iOS.
  //
  // window.resize fires when the layout viewport changes — orientation
  // flip, iPad split-view resize, breakpoint crossing. On Android Chrome
  // (and older iOS) it ALSO fires when the keyboard opens, in undefined
  // order relative to vv.resize. Recompute from `vv` directly on every
  // event rather than blanking the var; this keeps the inset correct
  // when the keyboard is genuinely up at resize time, while still
  // letting orientation changes update the value.
  useEffect(() => {
    // The laptop fold has the desktop layout, but its keyboard still rises over the lower screen.
    if ((!isMobile && !laptopFolded) || typeof window === "undefined" || !window.visualViewport) return;
    const vv = window.visualViewport;
    const root = document.documentElement;
    let focusOutFrame: number | null = null;
    const virtualKeyboard = (
      window.navigator as Navigator & {
        virtualKeyboard?: {
          overlaysContent: boolean;
          boundingRect: DOMRectReadOnly;
          addEventListener: (type: "geometrychange", listener: () => void) => void;
          removeEventListener: (type: "geometrychange", listener: () => void) => void;
        };
      }
    ).virtualKeyboard;
    const previousKeyboardOverlay = virtualKeyboard?.overlaysContent;
    if (virtualKeyboard) virtualKeyboard.overlaysContent = true;

    // Keep the application frame stable while the software keyboard is open.
    // Browser chrome and orientation changes may update this value only after
    // the keyboard has fully left the visual viewport.
    let stableAppHeight = window.innerHeight;
    root.style.setProperty("--grove-app-height", `${stableAppHeight}px`);
    // A keyboard never changes the width, so a new width means the phone turned
    // or folded, and a shorter viewport is real rather than a keyboard. Without
    // this the app stays at its portrait height and the Composer ends up
    // below the landscape screen.
    let stableWidth = window.innerWidth;
    const recompute = () => {
      // The keyboard can only be up if a text field is focused. In a
      // standalone PWA (viewport-fit=cover) `innerHeight - vv.height` is a
      // non-zero *static* difference even with the keyboard closed — counting
      // that as a keyboard inset leaves bottom-anchored UI (the chat composer)
      // floating well above the bottom, with a large empty gap. Gate on focus
      // so a closed keyboard always yields 0.
      const ae = document.activeElement as HTMLElement | null;
      const editing =
        !!ae && (ae.tagName === "INPUT" || ae.tagName === "TEXTAREA" || ae.isContentEditable);
      if (window.innerWidth !== stableWidth) {
        stableWidth = window.innerWidth;
        stableAppHeight = window.innerHeight;
        root.style.setProperty("--grove-app-height", `${stableAppHeight}px`);
      }
      // iOS Safari may shrink both innerHeight and visualViewport.height to
      // the same value, making their difference zero while the keyboard is
      // visibly open. Compare against the pre-keyboard application height
      // instead; that remains stable for the whole editing session.
      // iOS pans the whole page up to reveal a focused field, which pushes the
      // header and the conversation off the screen. The page stays put
      // instead: the pan (offsetTop) is undone by moving the body back down,
      // and the Composer sits on the keyboard's real height. Only the
      // Composer moves, and what's above it can still be read and scrolled.
      const viewportKeyboardHeight = stableAppHeight - vv.height;
      const overlayKeyboardHeight = virtualKeyboard?.boundingRect.height ?? 0;
      // The iOS app measures the keyboard itself and keeps the page from panning.
      const nativeKeyboard = (window as Window & { __GROVE_KEYBOARD__?: number }).__GROVE_KEYBOARD__;
      const keyboardHeight = typeof nativeKeyboard === "number" ? nativeKeyboard : Math.max(viewportKeyboardHeight, overlayKeyboardHeight);
      const keyboardOpen = editing && keyboardHeight > 50;

      root.classList.toggle("grove-keyboard-open", keyboardOpen);
      root.style.setProperty("--grove-kb-inset", `${keyboardOpen ? keyboardHeight : 0}px`);
      if (keyboardOpen && window.scrollY !== 0) window.scrollTo(0, 0);
      root.style.setProperty("--grove-vv-offset", `${keyboardOpen && typeof nativeKeyboard !== "number" ? Math.max(0, Math.round(vv.offsetTop)) : 0}px`);

      // focusout precedes the keyboard closing animation on iOS. Do not adopt
      // that transient short viewport as the new application height.
      if (!editing && keyboardHeight <= 50) {
        stableAppHeight = window.innerHeight;
        root.style.setProperty("--grove-app-height", `${stableAppHeight}px`);
        // iOS scrolls the page to keep a focused field above the keyboard and
        // doesn't always scroll it back, leaving the header off-screen.
        if (window.scrollY !== 0) window.scrollTo(0, 0);
      }
    };
    vv.addEventListener("resize", recompute);
    vv.addEventListener("scroll", recompute);
    virtualKeyboard?.addEventListener("geometrychange", recompute);
    window.addEventListener("resize", recompute);
    window.addEventListener("grove:keyboard", recompute);
    // Recompute on focus changes so the inset drops to 0 the moment the
    // composer blurs (keyboard dismissed), even if no viewport event fires.
    // focusout fires before activeElement settles in Safari, so defer that
    // read by one frame instead of preserving the stale editing inset.
    const recomputeAfterFocusOut = () => {
      if (focusOutFrame !== null) cancelAnimationFrame(focusOutFrame);
      focusOutFrame = requestAnimationFrame(() => {
        focusOutFrame = null;
        recompute();
      });
    };
    window.addEventListener("focusin", recompute);
    window.addEventListener("focusout", recomputeAfterFocusOut);
    recompute();
    return () => {
      vv.removeEventListener("resize", recompute);
      vv.removeEventListener("scroll", recompute);
      virtualKeyboard?.removeEventListener("geometrychange", recompute);
      window.removeEventListener("resize", recompute);
      window.removeEventListener("grove:keyboard", recompute);
      window.removeEventListener("focusin", recompute);
      window.removeEventListener("focusout", recomputeAfterFocusOut);
      if (focusOutFrame !== null) cancelAnimationFrame(focusOutFrame);
      if (virtualKeyboard && previousKeyboardOverlay !== undefined) {
        virtualKeyboard.overlaysContent = previousKeyboardOverlay;
      }
      root.classList.remove("grove-keyboard-open");
      root.style.removeProperty("--grove-kb-inset");
      root.style.removeProperty("--grove-vv-offset");
      root.style.removeProperty("--grove-app-height");
    };
  }, [isMobile, laptopFolded]);

  // Tag the document when running as an installed/standalone PWA so the app
  // shell can use `100vh` instead of `100dvh`. On iOS standalone (viewport-fit
  // =cover) `100dvh` resolves to the screen height MINUS the top safe-area
  // inset, leaving an unfilled strip at the physical bottom; `100vh` is the
  // true full screen there. Browser tabs keep `100dvh` (where `100vh` would
  // overshoot behind the URL bar). Covers both the standard media query and
  // iOS's legacy `navigator.standalone`.
  useEffect(() => {
    document.documentElement.classList.toggle("grove-standalone", isStandaloneDisplay());
  }, []);

  useEffect(() => {
    return registerGlobalShortcut(
      globalConfig?.web?.show_hide_window_shortcut || "",
      (event) => {
        if (event.state === "Pressed") {
          invoke("toggle_main_window_visibility").catch((err) => {
            console.error("Failed to toggle Grove window:", err);
          });
        }
      },
      "window",
    );
  }, [globalConfig?.web?.show_hide_window_shortcut]);

  // Menubar popover global shortcut — parallel to the main window one.
  // Conflict guard: if the same combo is bound to the main window we
  // skip registration (Tauri's global-shortcut plugin would error
  // anyway; this just keeps the log noise actionable).
  useEffect(() => {
    const shortcut = globalConfig?.notifications?.menubar_shortcut || "";
    const mainShortcut = globalConfig?.web?.show_hide_window_shortcut || "";
    if (shortcut && shortcut === mainShortcut) {
      console.warn(
        "[shortcut] menubar_shortcut conflicts with show_hide_window_shortcut — skipping registration",
      );
      return;
    }
    return registerGlobalShortcut(
      shortcut,
      (event) => {
        if (event.state === "Pressed") {
          invoke("toggle_tray_popover_visibility").catch((err) => {
            console.error("Failed to toggle Grove menubar:", err);
          });
        }
      },
      "menubar",
    );
  }, [
    globalConfig?.notifications?.menubar_shortcut,
    globalConfig?.web?.show_hide_window_shortcut,
  ]);

  const handleSwitchToZen = useCallback(() => {
    setTasksMode("zen");
    refreshProjects();
    refreshSelectedProject();
  }, [refreshProjects, refreshSelectedProject]);

  const navigateToProjectDashboard = useCallback(() => {
    setActiveItem("dashboard");
    setNavigationData(null);
  }, []);

  // Restore the last view the user was on for a given project. Falls back to
  // "dashboard" if nothing is recorded. We don't validate the saved view
  // against the project's nav set — renderContent handles unknown views by
  // falling through to its "coming soon" placeholder, but in practice the
  // sidebar won't navigate to a view that isn't in the current nav set.
  const navigateToProjectLastView = useCallback(
    (projectId: string) => {
      const saved = readLastProjectView(projectId);
      if (saved && saved !== "connect") {
        setActiveItem(saved);
        setNavigationData(null);
      } else {
        navigateToProjectDashboard();
      }
    },
    [navigateToProjectDashboard],
  );

  // Persist the current top-level view per project. Sub-state (selected
  // taskId / chatId / sketch tab) is restored by per-(project,task)
  // mechanisms like readLastActiveTab; this only covers the sidebar-level
  // page the user is on.
  useEffect(() => {
    if (!selectedProject) return;
    writeLastProjectView(selectedProject.id, activeItem);
  }, [selectedProject, activeItem]);

  useEffect(() => {
    updateView({ page: activeItem, projectId: selectedProject?.id ?? null });
  }, [activeItem, selectedProject?.id]);

  useEffect(() => {
    if (isLoading || (projects.length > 0 && !selectedProject)) return;
    writeNavigationState({ page: activeItem, projectId: selectedProject?.id ?? null, tasksMode, hasExitedWelcome });
  }, [isLoading, projects.length, selectedProject, activeItem, tasksMode, hasExitedWelcome]);

  // Initialize agent configuration on app startup
  useEffect(() => {
    const initializeAgentConfig = async () => {
      try {
        // Load current config + marketplace snapshot (single source of truth
        // for "what's launchable on this machine").
        const [cfg, marketplace] = await Promise.all([
          getConfig(),
          listMarketplace(),
        ]);

        // Refresh the global icon CDN map (bundled brand > CDN > Sparkle).
        setMarketplaceIcons(
          marketplace.agents.map((a) => ({ id: a.id, icon_url: a.icon_url })),
        );

        const launchable = marketplace.agents.filter(
          (a) =>
            (a.install_state === "grove-installed" ||
              a.install_state === "auto-detected") &&
            !(a.installed?.hidden ?? false),
        );
        const launchableIds = new Set(launchable.map((a) => a.id));

        // Post-v2.6 migration, config.toml's agent_command values are
        // already canonical, so a direct set lookup is enough.
        const matches = (saved: string, set: Set<string>): boolean => set.has(saved);

        let needsUpdate = false;
        const updates: { acp?: { agent_command?: string } } = {};

        // Chat / ACP agent fallback: anything launchable is acp-capable.
        if (cfg.acp?.agent_command) {
          if (!matches(cfg.acp.agent_command, launchableIds)) {
            const firstAvailable = launchable[0];
            if (firstAvailable) {
              updates.acp = { agent_command: firstAvailable.id };
              needsUpdate = true;
            }
          }
        }

        if (needsUpdate) {
          await patchConfig(updates);
        }
      } catch (err) {
        console.error("Failed to initialize agent configuration:", err);
      }
    };

    initializeAgentConfig();
  }, []);

  const handleAddProject = async (path: string, name?: string) => {
    setIsAddingProject(true);
    setAddProjectError(null);
    try {
      const project = await addProject(path, name);
      selectProject(project);
      navigateToProjectDashboard();
      setShowAddProject(false);
    } catch (err) {
      setAddProjectError(err instanceof Error ? err.message : "Failed to add project");
    }
    setIsAddingProject(false);
  };

  const handleCloneProject = async (url: string, name?: string) => {
    setIsAddingProject(true);
    setAddProjectError(null);
    try {
      const project = await cloneProject(url, name);
      selectProject(project);
      navigateToProjectDashboard();
      setShowAddProject(false);
    } catch (err: unknown) {
      if (err && typeof err === "object" && "message" in err) {
        setAddProjectError((err as { message: string }).message || "Failed to clone project");
      } else {
        setAddProjectError("Failed to clone project");
      }
    }
    setIsAddingProject(false);
  };

  const handleCreateNewProject = async (parentDir: string, name: string, initGit: boolean, projectType?: string) => {
    setIsAddingProject(true);
    setAddProjectError(null);
    try {
      const project = await createNewProject(parentDir, name, initGit, projectType);
      selectProject(project);
      navigateToProjectDashboard();
      setShowAddProject(false);
    } catch (err: unknown) {
      if (err && typeof err === "object" && "message" in err) {
        setAddProjectError((err as { message: string }).message || "Failed to create project");
      } else {
        setAddProjectError("Failed to create project");
      }
    }
    setIsAddingProject(false);
  };

  // First-run setup shows until this machine has finished or skipped it, whatever
  // the interface or projects; past that, Welcome is only for a Grove with no project.
  const setupPending = !!globalConfig && globalConfig.web?.setup_done !== true;
  const shouldShowWelcome = projects.length === 0 || setupPending;

  // The desktop app opens a first start in a small, fixed-size setup window. Once
  // setup is not pending — finished here, finished elsewhere, or skipped — give
  // the window its usual size back; calling again does nothing.
  const setupSettled = !!globalConfig && !setupPending;
  useEffect(() => {
    if (setupSettled) void invokeQuiet("setup_window_end");
  }, [setupSettled]);

  // Update document title based on current view
  useEffect(() => {
    if (shouldShowWelcome) {
      document.title = "Grove";
    } else if (selectedProject) {
      document.title = `${selectedProject.name} - Grove`;
    } else {
      document.title = "Grove";
    }
  }, [selectedProject, shouldShowWelcome]);

  const handleWelcomeAction = (action: WelcomeAction) => {
    setAddProjectInitialMode(action === "studio" ? "studio" : "coding");
    setAddProjectInitialTab(action === "studio" ? "existing" : action);
    setShowAddProject(true);
  };

  // Auto-navigate when a project is auto-selected via currentProjectId.
  // Restore the user's last view for that project, or fall back to the
  // dashboard if they've never visited it. Uses the documented
  // "Adjusting state on prop change" pattern (compare to a memoised marker
  // stored in state) so we don't setState inside an effect.
  // https://react.dev/reference/react/useState#storing-information-from-previous-renders
  const [autoNavigatedFor, setAutoNavigatedFor] = useState<string | null>(null);
  const [restoredProjectChecked, setRestoredProjectChecked] = useState(false);
  if (!isLoading && !restoredProjectChecked) {
    setRestoredProjectChecked(true);
    if (restoredNavigation?.projectId && restoredNavigation.projectId !== selectedProject?.id && tasksMode === "zen") {
      setNavigationData(null);
      if (!["settings", "projects", "skills", "ai"].includes(activeItem)) setActiveItem("dashboard");
    }
  }
  if (
    currentProjectId &&
    selectedProject &&
    !hasExitedWelcome &&
    autoNavigatedFor !== currentProjectId
  ) {
    setAutoNavigatedFor(currentProjectId);
    setHasExitedWelcome(true);
    const saved = readLastProjectView(currentProjectId);
    setActiveItem(saved && saved !== "connect" ? saved : "dashboard");
  }
  // The New page is Orbit-only; leaving Orbit (or restoring it under Workbench) falls back to the dashboard.
  // Wait for the config so Orbit's own restore isn't bounced before the interface is known.
  if (globalConfig && !orbit && activeItem === "new") {
    setActiveItem("dashboard");
  }
  // Orbit's home is the New page: a fresh launch opens there, once per app
  // load, after the project restore above has settled. A reload in the same
  // window keeps its place (restored navigation). A phone browser always opens
  // on New like a chat app; an installed app reopens where it was left.
  const [orbitPhoneLandingChecked, setOrbitPhoneLandingChecked] = useState(false);
  if (!orbitPhoneLandingChecked && globalConfig && !isLoading && selectedProject) {
    setOrbitPhoneLandingChecked(true);
    if (orbit && ((orbitPhone && !isStandaloneDisplay()) || !restoredNavigation) && activeItem !== "new") {
      setActiveItem("new");
      setNavigationData(null);
    }
  }

  // Keep-alive gating for WorkPage — mirrors TasksPage's always-mounted
  // contract: once visited, WorkPage stays mounted (display:none) so Work ⇄
  // Tasks switches don't unmount/remount a whole TaskChat stack in one commit
  // (that teardown + hidden→shown reflow was the multi-second gap entering a
  // task from Work). Mounted lazily on first visit so users who never open
  // Work don't pay for the Local Task chat at startup.
  const [workEverVisited, setWorkEverVisited] = useState(false);
  // Orbit desktop: a new Session is written in its Task's workspace, panels at
  // hand. The New page is the Local Task's.
  const orbitTaskDrafts = orbit && !orbitPhone && tasksMode === "zen";
  const localProjectId = orbitTaskDrafts && selectedProject?.exists
    && (selectedProject.projectType === "studio" ? selectedProject.localTask : resolveLocalTask(selectedProject))
    ? selectedProject.id : "";
  const newTaskId = navigationData?.taskId as string | undefined;
  const newInLocal = !!localProjectId && activeItem === "new" && (!newTaskId || newTaskId === LOCAL_TASK_ID);
  const localDraftOpen = useNewSession(localProjectId, LOCAL_TASK_ID);
  useLayoutEffect(() => {
    if (!localProjectId) return;
    if (newInLocal) beginNewSession(localProjectId, LOCAL_TASK_ID);
    else if (activeItem === "work") endNewSession(localProjectId, LOCAL_TASK_ID, "left");
  }, [localProjectId, newInLocal, activeItem]);
  // Mounted only once the draft is open, so its Sessions don't connect first.
  const draftPending = newInLocal && !localDraftOpen;
  const workShown = activeItem === "work" || newInLocal;
  if (workShown && !draftPending && !workEverVisited) {
    setWorkEverVisited(true);
  }

  useEffect(() => {
    if (isIosClient) window.dispatchEvent(new Event("grove:activity-open"));
  }, [projects]);

  // Tray popover navigation. Rust emits `tray:navigate` with a route and
  // optional project/task/chat ids. Listener is registered ONCE; refs
  // hold the latest projects + selectProject so re-mounts don't drop
  // events arriving in the gap.
  const projectsRef = useRef(projects);
  const selectProjectRef = useRef(selectProject);
  const buddiesRef = useRef(buddies);
  useEffect(() => {
    projectsRef.current = projects;
  }, [projects]);
  useEffect(() => {
    buddiesRef.current = buddies;
  }, [buddies]);
  // The mini Buddy's "Open in Grove": show that Buddy here.
  useEffect(() => {
    if (!inTauriShell) return;
    let stop: (() => void) | undefined;
    let cancelled = false;
    void listen<string>("buddy-mini:open-in-main", (event) => buddiesRef.current.open(event.payload))
      .then((unlisten) => { if (cancelled) unlisten(); else stop = unlisten; })
      .catch(() => {});
    return () => { cancelled = true; stop?.(); };
  }, []);
  useEffect(() => {
    selectProjectRef.current = selectProject;
  }, [selectProject]);
  useEffect(() => {
    // Apply a tray:navigate payload to local nav state. Used from both the
    // event listener and the initial drain of any pending event the Rust
    // side stashed before `listen()` resolved.
    type NavigatePayload = {
      route: string;
      project_id?: string | null;
      task_id?: string | null;
      chat_id?: string | null;
    };
    const allowedRoutes = new Set<string>([
      ...REPO_NAV_IDS,
      ...STUDIO_NAV_IDS,
      "settings",
      "projects",
    ]);
    const applyNavigate = (p: NavigatePayload) => {
      console.log("[BlitzNav] applyNavigate (tray/Radio)", p, { tasksMode: tasksModeRef.current });
      const { route, project_id, task_id, chat_id } = p;
      const buddy = buddiesRef.current.items.find((item) => item.project_hash === project_id);
      if (buddy) { buddiesRef.current.open(buddy.id); return; }
      const project = project_id
        ? projectsRef.current.find((pr) => pr.id === project_id)
        : undefined;
      if (project) selectProjectRef.current(project);
      setHasExitedWelcome(true);

      // For local tasks, navigate to "work" instead of "tasks".
      // Local tasks always have id "_local" (backend constant LOCAL_TASK_ID).
      // The projects list uses convertProjectListItem which sets localTask: null,
      // so we cannot rely on project.localTask here — check the id directly.
      // Skip the redirect in Blitz mode: BlitzPage shows local tasks in the
      // "Local" group and consumes the navigation data itself. Routing to
      // "work" would set navigationData=null and leave the notification
      // click with no visible effect.
      let effectiveRoute = route;
      if (task_id && route === "tasks" && tasksModeRef.current !== "blitz") {
        const task = project?.tasks?.find((t) => t.id === task_id);
        const isLocalTask =
          task?.isLocal || task_id === "_local";
        if (isLocalTask) {
          effectiveRoute = "work";
        }
      } else if (task_id && route === "tasks" && task_id === "_local") {
        console.log("[BlitzNav] applyNavigate: Blitz mode, skipping local-task→work redirect");
      }

      // Guard against typos / future nav-id renames so the tray can't
      // silently put the user on a page that doesn't exist.
      if (effectiveRoute === "connect") {
        setConnectOpen(true);
      } else {
        setActiveItem(allowedRoutes.has(effectiveRoute) ? effectiveRoute : "dashboard");
      }
      if (task_id && effectiveRoute !== "work") {
        // viewMode "terminal" makes TasksPage drop into Workspace mode
        // (chat / terminal panes) — what the user expects when clicking
        // Open from the tray.
        // projectId is plumbed in for the Blitz consumer: the local task
        // always has id "_local", so a project-less lookup would
        // ambiguous-match the first local task in the project list and
        // route the user to the wrong project. Same flow for
        // handleNavigate (notification) — its data already carries
        // projectId from NotificationPopover.
        console.log("[BlitzNav] applyNavigate: setNavigationData", { taskId: task_id, projectId: project_id, chatId: chat_id, viewMode: "terminal" });
        setNavigationData({
          taskId: task_id,
          projectId: project_id ?? undefined,
          chatId: chat_id ?? undefined,
          viewMode: "terminal",
        });
      } else {
        setNavigationData(null);
        // Work route bypasses TasksPage entirely, so the chat-switch handoff
        // that TasksPage normally performs has to be planted here instead.
        // Otherwise WorkPage's TaskChat mounts and useInitialChatLoad falls
        // back to readLastActiveTab — i.e. tray click lands on whichever
        // chat the user last opened, ignoring the tray's chat_id.
        if (task_id && effectiveRoute === "work" && chat_id && project_id) {
          (window as unknown as Record<string, unknown>).__grove_pending_chat = {
            projectId: project_id,
            taskId: task_id,
            chatId: chat_id,
          };
          window.dispatchEvent(
            new CustomEvent("grove:switch-chat", {
              detail: { projectId: project_id, taskId: task_id, chatId: chat_id },
            }),
          );
        }
      }
    };

    // 1. Drain any tray:navigate that Rust stashed before this listener
    //    was alive (covers the async-listen race).
    invoke<NavigatePayload | null>("tray_take_pending_navigate")
      .then((p) => {
        if (p) applyNavigate(p);
      })
      .catch(() => {
        /* not running in Tauri or command unavailable — silently skip */
      });

    // 2. Subscribe for live events. StrictMode-safe: cancellation flag so
    //    a teardown during the async registration doesn't leak the
    //    listener.
    let cancelled = false;
    let unlistenFn: (() => void) | null = null;
    listen<NavigatePayload>("tray:navigate", (e) => applyNavigate(e.payload))
      .then((fn) => {
        if (cancelled) {
          fn();
        } else {
          unlistenFn = fn;
        }
      })
      .catch((err) => console.warn("[tray:navigate] listen failed:", err));

    // 3. Browser-surface entries (web notification clicks) dispatch the same
    //    payload as a window CustomEvent — no Tauri bridge required. Tauri
    //    windows ignore it; they use the tray:navigate channel above.
    const onWindowNavigate = (e: Event) => {
      const detail = (e as CustomEvent<NavigatePayload>).detail;
      if (detail) applyNavigate(detail);
    };
    window.addEventListener("grove:navigate", onWindowNavigate);
    const onActivityOpen = () => {
      const nativeWindow = window as Window & { __GROVE_ACTIVITY_NAV__?: NavigatePayload & { origin?: string } };
      let pending = nativeWindow.__GROVE_ACTIVITY_NAV__;
      const url = new URL(window.location.href);
      if (!pending && url.searchParams.has("grove_activity")) {
        try { pending = JSON.parse(url.searchParams.get("grove_activity")!); } catch { /* ignore invalid links */ }
      }
      if (!pending || pending.origin !== window.location.origin) return;
      if (pending.project_id && !projectsRef.current.some(p => p.id === pending.project_id)) return;
      delete nativeWindow.__GROVE_ACTIVITY_NAV__;
      url.searchParams.delete("grove_activity");
      window.history.replaceState(null, "", url);
      applyNavigate(pending);
    };
    window.addEventListener("grove:activity-open", onActivityOpen);

    onActivityOpen();

    return () => {
      cancelled = true;
      if (unlistenFn) unlistenFn();
      window.removeEventListener("grove:navigate", onWindowNavigate);
      window.removeEventListener("grove:activity-open", onActivityOpen);

    };
  }, []);


  // Orbit New page → Session: the workspace host fades in instead of snapping in.
  const [orbitHandoffAt, setOrbitHandoffAt] = useState(0);
  useEffect(() => {
    if (!orbitHandoffAt) return;
    const timer = window.setTimeout(() => setOrbitHandoffAt(0), 400);
    return () => window.clearTimeout(timer);
  }, [orbitHandoffAt]);
  const handleNavigate = (page: string, data?: Record<string, unknown>) => {
    console.log("[BlitzNav] handleNavigate (notification)", { page, data, tasksMode });
    // A Buddy's own Project never opens in the shell; show that Buddy instead.
    const buddy = buddies.items.find((item) => item.project_hash === data?.projectId);
    if (buddy) { buddies.open(buddy.id); return; }
    let targetProject = selectedProject;
    if (data?.projectId) {
      const found = projects.find((p) => p.id === data.projectId);
      if (found) {
        selectProject(found);
        targetProject = found;
      }
    }
    // Redirect local tasks to "work" page.
    // Local tasks always have id "_local" (backend constant LOCAL_TASK_ID).
    // targetProject may come from the minimal project list (localTask: null),
    // so checking the id directly is the reliable fallback.
    let effectivePage = page;
    // A new Session in a Task is written in that Task's workspace, panels at hand.
    const draftTask = page === "new" && orbitTaskDrafts && data?.taskId
      ? targetProject?.tasks?.find((task) => task.id === data?.taskId && task.status !== "archived")
      : undefined;
    if (targetProject && draftTask) {
      beginNewSession(targetProject.id, draftTask.id);
      setActiveItem("tasks");
      setNavigationData({ taskId: draftTask.id, viewMode: "terminal" });
      return;
    }
    if (page === "tasks" && targetProject && data?.taskId && data.chatId) {
      endNewSession(targetProject.id, data.taskId as string, "left");
    }
    // Orbit has no Tasks list page: a Tasks target without a known Task (or a
    // new-task request) lands on the New page instead of the Classic list.
    if (orbit && page === "tasks" && !data?.openNewTask) {
      const known = data?.taskKnown === true || data?.taskId === "_local" || targetProject?.tasks?.some((task) => task.id === data?.taskId);
      if (!known) {
        setActiveItem("new");
        setNavigationData(null);
        return;
      }
    }
    if (page === "tasks" && data?.taskId) {
      const task = targetProject?.tasks?.find((t) => t.id === data.taskId);
      const isLocalTask =
        task?.isLocal ||
        data.taskId === "_local";
      if (isLocalTask) effectivePage = "work";
    }
    setActiveItem(effectivePage);
    if (orbitPhone && data?.chatId) window.dispatchEvent(new CustomEvent(ORBIT_PHONE_SHOW_CHAT_EVENT));
    console.log("[BlitzNav] handleNavigate: setNavigationData", { effectivePage, data });
    setNavigationData(data ?? null);
    if (data?.orbitHandoff) setOrbitHandoffAt(Date.now());
  };

  // When project changes via sidebar ProjectSelector, restore the user's
  // last view for that project (falls back to dashboard if the saved view
  // isn't valid for the new project type).
  // Orbit: a visible TaskChat whose Task has no sessions left asks for the New page.
  const handleNavigateRef = useRef(handleNavigate);
  useEffect(() => { handleNavigateRef.current = handleNavigate; });
  useEffect(() => {
    const navigate = (event: Event) => { const { page, data } = (event as CustomEvent<{ page: string; data: Record<string, unknown> }>).detail; handleNavigateRef.current(page, data); };
    window.addEventListener(BUDDY_NAVIGATE_EVENT, navigate);
    return () => window.removeEventListener(BUDDY_NAVIGATE_EVENT, navigate);
  }, []);
  useEffect(() => {
    const openNew = (event: Event) => {
      const taskId = (event as CustomEvent<{ taskId?: string }>).detail?.taskId;
      // The Task is already on screen; it may be too new for the project's list.
      if (orbitTaskDrafts && selectedProject && taskId && taskId !== "_local") beginNewSession(selectedProject.id, taskId);
      else handleNavigateRef.current("new", taskId ? { taskId } : undefined);
    };
    window.addEventListener("grove:orbit-open-new", openNew);
    return () => window.removeEventListener("grove:orbit-open-new", openNew);
  }, [orbitTaskDrafts, selectedProject]);

  const handleProjectSwitch = useCallback(
    (newProjectId?: string) => {
      const targetId = newProjectId ?? selectedProject?.id ?? null;
      if (targetId) {
        navigateToProjectLastView(targetId);
      } else {
        navigateToProjectDashboard();
      }
    },
    [navigateToProjectLastView, navigateToProjectDashboard, selectedProject?.id],
  );

  // Task palette: navigate to tasks page and select the task
  const handleTaskSelectFromPalette = useCallback((task: Task) => {
    if (task.isLocal) {
      setActiveItem("work");
    } else {
      setActiveItem("tasks");
      setNavigationData({ taskId: task.id });
    }
  }, []);

  // Register global commands for the command palette
  const toggleMode = useCallback(() => {
    if (!isMobile) setTasksMode((prev) => (prev === "zen" ? "blitz" : "zen"));
  }, [isMobile]);
  const toggleSidebar = useCallback(() => {
    if (orbit) {
      setSidebarMode(effectiveSidebarMode === "collapsed" ? "expanded" : "collapsed");
      return;
    }
    // Mod+B: binary expanded ⇄ collapsed. If currently in island mode,
    // first leave the island — Mod+B shouldn't drop you into collapsed
    // when you were already in a "hidden" state.
    if (sidebarIsland) {
      setSidebarIsland(false);
      setSidebarCollapsed(false);
      return;
    }
    setSidebarCollapsed((prev) => !prev);
  }, [orbit, effectiveSidebarMode, setSidebarMode, sidebarIsland]);
  const archiveSidebar = useCallback(() => {
    if (orbit) {
      setSidebarMode(effectiveSidebarMode === "collapsed" ? "expanded" : "collapsed");
      return;
    }
    // Mod+. : three-state cycle.
    //   expanded → collapsed → island → expanded
    // Anchored on the current mode, so repeated presses always walk the same
    // loop in the same order — easier to remember than forward/backward.
    setSidebarMode(
      sidebarIsland ? "expanded" : (sidebarCollapsed ? "island" : "collapsed")
    );
  }, [orbit, effectiveSidebarMode, sidebarIsland, sidebarCollapsed, setSidebarMode]);
  const handleOpenIDE = useCallback(() => {
    if (selectedProject) openIDE(selectedProject.id);
  }, [selectedProject]);
  const handleOpenTerminal = useCallback(() => {
    if (selectedProject) openTerminal(selectedProject.id);
  }, [selectedProject]);

  // ─── Global command wiring (catalog handlers) ─────────────────────────
  // These mirror the catalog: every id below has a matching CommandDef in
  // src/keyboard/catalog/. The catalog owns the keybinding + scope + when
  // expression — we just provide the handler. Keep these grouped by
  // category to match the catalog files.

  // Navigation
  useCommand("nav.dashboard", () => setActiveItem("dashboard"), []);
  useCommand("nav.work", () => setActiveItem("work"), []);
  useCommand("nav.tasks", () => setActiveItem("tasks"), []);
  useCommand("nav.tasks.studio", () => setActiveItem("tasks"), []);
  useCommand("nav.resource", () => setActiveItem("resource"), []);
  useCommand("nav.memory", () => setActiveItem("memory"), []);
  useCommand("nav.automation", () => setActiveItem("automation"), []);
  useCommand("nav.skills", () => setActiveItem("skills"), []);
  useCommand("nav.ai", openAISettings, [openAISettings]);
  useCommand("nav.statistics", () => setActiveItem("statistics"), []);
  useCommand("nav.settings", () => setActiveItem("settings"), []);
  useCommand("nav.projects", () => setActiveItem("projects"), []);
  // nav.sidebar.collapse removed — view.sidebar.toggle is the SSoT.
  useCommand("nav.cycle.next", () => navigateSidebar(1, true), [navigateSidebar]);
  useCommand("nav.cycle.previous", () => navigateSidebar(-1, true), [navigateSidebar]);

  // Native window controls (Tauri GUI only; no-op in the browser Web IDE,
  // gated by `enabled: isTauriShell` so they don't surface as dead commands).
  const isTauriShell =
    !isIosClient && typeof window !== "undefined" &&
    !!(
      (window as Window & { __TAURI__?: unknown }).__TAURI__ ||
      (window as Window & { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__
    );
  const runWindowAction = useCallback(
    async (action: "minimize" | "maximizeToggle" | "fullscreenToggle" | "close") => {
      try {
        const mod = await import("@tauri-apps/api/window");
        const win = mod.getCurrentWindow();
        if (action === "minimize") await win.minimize();
        else if (action === "maximizeToggle") await win.toggleMaximize();
        else if (action === "fullscreenToggle")
          await win.setFullscreen(!(await win.isFullscreen()));
        else if (action === "close") await win.close();
      } catch (e) {
        console.error("[window] action failed:", e);
      }
    },
    [],
  );
  useCommand("window.minimize", () => void runWindowAction("minimize"), { enabled: () => isTauriShell }, [runWindowAction, isTauriShell]);
  useCommand("window.maximize.toggle", () => void runWindowAction("maximizeToggle"), { enabled: () => isTauriShell }, [runWindowAction, isTauriShell]);
  useCommand("window.fullscreen.toggle", () => void runWindowAction("fullscreenToggle"), { enabled: () => isTauriShell }, [runWindowAction, isTauriShell]);
  useCommand("window.close", () => void runWindowAction("close"), { enabled: () => isTauriShell }, [runWindowAction, isTauriShell]);

  // Project
  useCommand("project.add", () => {
    setAddProjectInitialMode("coding");
    setAddProjectInitialTab("existing");
    setShowAddProject(true);
  }, []);
  useCommand("project.switch", () => toggleProjectPalette(), [toggleProjectPalette]);
  useCommand(
    "project.open",
    (args?: unknown) => {
      const typedArgs = args as { projectId?: string; projectName?: string } | undefined;
      if (typedArgs?.projectId) {
        const found = projects.find((p) => p.id === typedArgs.projectId);
        if (found) {
          selectProject(found);
          handleProjectSwitch(found.id);
        }
      } else if (typedArgs?.projectName) {
        const found = fuzzyFindByName(projects, (p) => p.name, typedArgs.projectName);
        if (found) {
          selectProject(found);
          handleProjectSwitch(found.id);
        }
      }
    },
    [handleProjectSwitch, projects, selectProject],
  );
  useCommand(
    "project.refresh",
    () => {
      refreshProjects();
      refreshSelectedProject();
    },
    [refreshProjects, refreshSelectedProject],
  );
  useCommand(
    "project.openIDE",
    () => {
      if (selectedProject) openIDE(selectedProject.id);
    },
    { enabled: () => !!selectedProject },
    [selectedProject],
  );
  useCommand(
    "project.openTerminal",
    () => {
      if (selectedProject) openTerminal(selectedProject.id);
    },
    { enabled: () => !!selectedProject },
    [selectedProject],
  );

  // View — sidebar toggle, archive (Dynamic Island), zoom, density
  useCommand("view.sidebar.toggle", toggleSidebar, [toggleSidebar]);
  useCommand("view.sidebar.archive", archiveSidebar, [archiveSidebar]);

  const setZoom = useCallback((z: number) => {
    if (typeof document === "undefined") return;
    const clamped = Math.max(0.5, Math.min(2, z));
    (document.body.style as CSSStyleDeclaration & { zoom?: string }).zoom = String(clamped);
    document.documentElement.style.setProperty("--grove-zoom", String(clamped));
    try {
      window.localStorage.setItem("grove:view.zoom", String(clamped));
    } catch {
      /* ignore */
    }
  }, []);
  const getZoom = useCallback(() => {
    if (typeof document === "undefined") return 1;
    const raw = (document.body.style as CSSStyleDeclaration & { zoom?: string }).zoom;
    const n = raw ? parseFloat(raw) : 1;
    return Number.isFinite(n) && n > 0 ? n : 1;
  }, []);
  useEffect(() => {
    try {
      const saved = window.localStorage.getItem("grove:view.zoom");
      if (saved) setZoom(parseFloat(saved));
    } catch {
      /* ignore */
    }
  }, [setZoom]);
  useCommand("view.zoom.increase", () => setZoom(getZoom() + 0.1), [setZoom, getZoom]);
  useCommand("view.zoom.decrease", () => setZoom(getZoom() - 0.1), [setZoom, getZoom]);
  useCommand("view.zoom.reset", () => setZoom(1), [setZoom]);

  const setDensity = useCallback((value: "compact" | "cozy" | "spacious") => {
    if (typeof document !== "undefined") {
      document.documentElement.setAttribute("data-density", value);
    }
    try {
      window.localStorage.setItem("grove:view.density", value);
    } catch {
      /* ignore */
    }
  }, []);
  useEffect(() => {
    try {
      const saved = window.localStorage.getItem("grove:view.density");
      if (saved === "compact" || saved === "cozy" || saved === "spacious") {
        document.documentElement.setAttribute("data-density", saved);
      }
    } catch {
      /* ignore */
    }
  }, []);
  useCommand("view.density.compact", () => setDensity("compact"), [setDensity]);
  useCommand("view.density.cozy", () => setDensity("cozy"), [setDensity]);
  useCommand("view.density.spacious", () => setDensity("spacious"), [setDensity]);

  // Mode — theme + zen/blitz
  useCommand(
    "mode.theme.toggle",
    () => {
      const next = themeMode === "dark" ? "light" : "dark";
      void setAppearance({ mode: next });
    },
    [themeMode, setAppearance],
  );
  useCommand(
    "mode.zen.activate",
    () => setTasksMode("zen"),
    { enabled: () => tasksMode !== "zen" },
    [tasksMode],
  );
  useCommand(
    "mode.blitz.activate",
    () => setTasksMode("blitz"),
    { enabled: () => !isMobile && !orbit && tasksMode !== "blitz" },
    [isMobile, orbit, tasksMode],
  );

  // Help / Settings
  useCommand("help.toggle", () => setShowHelp((v) => !v), []);
  useCommand("help.openShortcutSettings", () => {
    setActiveItem("settings");
    // SettingsPage scrolls to #shortcuts on mount if the hash is present.
    setTimeout(() => {
      window.location.hash = "#shortcuts";
    }, 50);
  }, []);
  // settings.open removed — nav.settings is now the SSoT and owns Mod+,.
  useCommand(
    "settings.close",
    () => setActiveItem("dashboard"),
    { enabled: () => activeItem === "settings" },
    [activeItem],
  );

  // Palette close — open variants are wired via useCommandPalette elsewhere
  useCommand("palette.project.close", () => closeProjectPalette(), [closeProjectPalette]);
  useCommand("palette.task.close", () => closeTaskPalette(), [closeTaskPalette]);
  // Cmd+T toggles the task palette (was previously unhandled — a dead key).
  useCommand("palette.task.open", () => toggleTaskPalette(), [toggleTaskPalette]);
  // Cmd+K toggles the search/command palette (press again to close).
  useCommand("palette.legacy.command.open", () => toggleCommandPalette(), [toggleCommandPalette]);

  // Debug
  useCommand("debug.reload", () => window.location.reload(), []);
  useCommand(
    "debug.logState",
    () => {
      console.log("[grove] selectedProject:", selectedProject);
      console.log("[grove] activeItem:", activeItem);
      console.log("[grove] themeMode:", themeMode);
      console.log("[grove] tasksMode:", tasksMode);
    },
    [selectedProject, activeItem, themeMode, tasksMode],
  );
  useCommand("debug.commandRegistry.list", () => {
    const all = commandRegistry.listCommands();
    console.table(
      all.map((c) => ({
        id: c.id,
        name: c.name,
        category: c.category,
        scope: c.scope ?? "(global)",
        bindings: (c.defaultBindings ?? []).map((b) => b.key).join(", "),
      })),
    );
    console.log(`[grove] ${all.length} commands registered`);
  }, []);

  // agent.new.default / agent.picker.show — dispatch events TaskChat
  // listens for. Catalog scopes both to `workspace`, so they only fire
  // while a TaskChat is mounted. No per-agent commands: custom and
  // marketplace-installed agents can't be predeclared in the catalog,
  // so a generic "default" + "picker" pair covers everyone uniformly.
  useCommand(
    "agent.new.default",
    () => {
      if (!newSessionShown()) window.dispatchEvent(new CustomEvent("grove:new-session-default-agent"));
    },
    [],
  );
  useCommand(
    "agent.picker.show",
    () => {
      if (!newSessionShown()) window.dispatchEvent(new CustomEvent("grove:show-agent-picker"));
    },
    [],
  );

  // F12 / Cmd+Alt+I — toggle Tauri devtools. Routes through the catalog
  // so the binding is rebindable in Settings; the actual platform call
  // is a Tauri command (no-op in a regular browser).
  useCommand(
    "debug.devtools.toggle",
    () => {
      const w = window as Window & { __TAURI_INTERNALS__?: { invoke: (cmd: string) => Promise<unknown> } };
      void w.__TAURI_INTERNALS__?.invoke("toggle_devtools").catch(() => {});
    },
    [],
  );

  // Register global command builder — uses refs internally, no re-renders
  const globalOptionsRef = useRef<UseCommandsOptions>(null!);
  const nextGlobalOptions: UseCommandsOptions = {
    buddies,
    navigation: {
      // ⌘K "Go to AI" goes to Settings → Voice & AI in Orbit.
      onNavigate: (page: string) => (page === "ai" ? openAISettings() : setActiveItem(page)),
      activeItem,
      // Orbit lists plugin pages in ⌘K (Workbench reaches them from its sidebar).
      pluginPages: orbit
        ? pluginPageEntries(sidebarPlugins).map(({ id, label, plugin }) => ({ id, label, icon: <PluginIcon plugin={plugin} className="h-3.5 w-3.5" size={13} /> }))
        : undefined,
    },
    project: {
      projects,
      selectedProject,
      onSelectProject: selectProject,
    onAddProject: (studioMode?: "studio") => {
      setAddProjectInitialMode(studioMode === "studio" ? "studio" : "coding");
      setAddProjectInitialTab("existing");
      setShowAddProject(true);
    },
      onProjectSwitch: handleProjectSwitch,
      accentPalette: theme.accentPalette,
    },
    mode: {
      tasksMode,
      allowBlitz: !orbit,
      onToggleMode: toggleMode,
      onToggleSidebar: toggleSidebar,
    },
    palettes: {
      onOpenProjectPalette: openProjectPalette,
      onOpenTaskPalette: openTaskPalette,
    },
    taskSwitch: {
      onSelectTask: handleTaskSelectFromPalette,
    },
    projectActions: selectedProject ? {
      onOpenIDE: handleOpenIDE,
      onOpenTerminal: handleOpenTerminal,
    } : undefined,
  };

  // Sync the latest options into the ref after render so the registered
  // command builder always sees fresh values. Effect-only ref write avoids
  // mutating refs during render.
  useEffect(() => {
    globalOptionsRef.current = nextGlobalOptions;
  });

  useEffect(() => {
    registerGlobalCommands(() => buildCommands(globalOptionsRef.current));
  }, [registerGlobalCommands]);

  const handleItemClick = useCallback((item: string) => {
    if (item === "buddies") {
      buddies.open();
    } else if (item === "connect") {
      setConnectOpen(true);
    } else if (item === "tasks" && activeItem === "tasks" && inWorkspace) {
      setTasksExitSignal(prev => prev + 1);
    } else {
      setActiveItem(item);
    }
  }, [activeItem, inWorkspace, buddies]);

  const addProjectDialog = (
    <AddProjectDialog
      isOpen={showAddProject}
      onClose={() => {
        setShowAddProject(false);
        setAddProjectError(null);
      }}
      onAdd={handleAddProject}
      onCreateNew={handleCreateNewProject}
      onClone={handleCloneProject}
      isLoading={isAddingProject}
      externalError={addProjectError}
      initialMode={addProjectInitialMode}
      initialCodingTab={addProjectInitialTab}
    />
  );

  // Show loading state
  if (isLoading) {
    return <GroveSplash label="Loading your workspace…" />;
  }

  // Show Welcome page
  if (shouldShowWelcome) {
    return (
      <>
        <WelcomePage onAction={handleWelcomeAction} setupPending={setupPending} />
        {addProjectDialog}
      </>
    );
  }

  const renderContent = () => {
    switch (activeItem) {
      case "dashboard":
        return orbit ? <OrbitDashboardPage onNavigate={handleNavigate} /> : <DashboardPage onNavigate={handleNavigate} />;
      case "projects":
        return orbit
          ? <OrbitProjectsPage onNavigate={handleNavigate} key={"projects-" + (navigationData?.tab ?? "coding")} initialTab={navigationData?.tab as "coding" | "studio" | undefined} />
          : <ProjectsPage onNavigate={setActiveItem} key={"projects-" + (navigationData?.tab ?? "coding")} initialTab={navigationData?.tab as "coding" | "studio" | undefined} />;
      // NOTE: "work" is NOT rendered here — WorkPage is keep-alive (mirroring
      // TasksPage) and lives in its own display:none host in the layout below.
      case "resource":
        return orbit ? <OrbitStudioPage /> : <ResourcePage />;
      case "automation": {
        // Same props either way; Orbit only swaps the presentation.
        const AutomationView = orbit ? OrbitAutomationPage : AutomationPage;
        return (
          <AutomationView
            onOpenManagedAutomation={(handlerKey) => {
              if (handlerKey === "grove.memory.organization") {
                setActiveItem("memory");
              }
            }}
            onOpenChat={(taskId, chatId) => {
              // Mirror the tray's deep-link handoff (this same file,
              // `handleNavigate` around line 552). Two paths exist:
              //
              //   • Tasks route → setNavigationData({taskId, chatId}).
              //     TasksPage consumes it and itself dispatches
              //     grove:switch-chat once mounted.
              //   • Work route (Local Task) → TasksPage isn't on the
              //     path at all, so we must plant `__grove_pending_chat`
              //     on window before mount. WorkPage's TaskChat reads
              //     this on init; without it useInitialChatLoad falls
              //     back to readLastActiveTab and our chatId is ignored.
              const projectId = selectedProject?.id;
              if (!projectId) return;
              // Memory Organization chats live in the internal "_memory"
              // namespace, not a Task: open them in Memory's run viewer.
              if (taskId === "_memory") {
                setActiveItem("memory");
                setNavigationData({ memoryRunChatId: chatId });
                return;
              }
              const isLocal = taskId === "_local";
              if (isLocal) {
                (window as unknown as Record<string, unknown>).__grove_pending_chat = {
                  projectId,
                  taskId,
                  chatId,
                };
                setActiveItem("work");
                window.dispatchEvent(
                  new CustomEvent("grove:switch-chat", {
                    detail: { projectId, taskId, chatId },
                  }),
                );
              } else if (orbit && !selectedProject?.tasks.some((task) => task.id === taskId)) {
                // Orbit has no Tasks list page to fall back to.
                setActiveItem("new");
                setNavigationData(null);
              } else {
                setActiveItem("tasks");
                setNavigationData({ taskId, chatId });
              }
            }}
          />
        );
      }
      case "memory":
        return orbit
          ? <OrbitMemoryPage key={(navigationData?.memoryRunChatId as string | undefined) ?? "memory"} initialRunChatId={navigationData?.memoryRunChatId as string | undefined} />
          : <MemoryPage key={(navigationData?.memoryRunChatId as string | undefined) ?? "memory"} initialRunChatId={navigationData?.memoryRunChatId as string | undefined} />;
      case "skills":
        return orbit ? <OrbitExtensionsPage /> : <SkillsPage />;
      case "ai":
        return <AIPage />;
      case "statistics":
        return orbit ? <OrbitStatisticsPage onNavigate={handleNavigate} /> : <ProjectStatsPage projectId={selectedProject?.id} />;
      // Orbit forks presentation per page; Workbench keeps the legacy UI.
      case "settings":
        return orbit ? <OrbitSettingsPage /> : <SettingsPage />;
      case "new":
        return <OrbitNewChat key={(navigationData?.taskId as string | undefined) ?? "_local"} initialTaskId={navigationData?.taskId as string | undefined} onNavigate={handleNavigate} />;
      default: {
        // A Task someone shared with this Grove.
        if (activeItem.startsWith("shared:")) {
          return <SharedTaskPage id={activeItem.slice("shared:".length)} />;
        }
        // Plugin sidebar page (`contributes.sidebar`) — app-scoped full page.
        if (activeItem.startsWith("plugin:")) {
          const pluginId = activeItem.slice("plugin:".length);
          const plugin = sidebarPlugins.find((p) => p.id === pluginId);
          if (plugin) {
            if (orbit) return <OrbitPluginPage plugin={plugin} projectId={selectedProject?.id ?? null} />;
            return (
              <PluginFrame
                plugin={plugin}
                contribution="sidebar"
                projectId={selectedProject?.id ?? null}
              />
            );
          }
        }
        return (
          <div className="flex items-center justify-center h-full min-h-[60vh]">
            <div className="text-center">
              <h2 className="text-xl font-semibold text-[var(--color-text)] mb-2 capitalize">
                {activeItem}
              </h2>
              <p className="text-[var(--color-text-muted)]">
                This page is coming soon.
              </p>
            </div>
          </div>
        );
      }
    }
  };

  const isDashboardPage = activeItem === "dashboard";
  // Orbit's window header only hosts the workspace toolbar. Other pages drop it,
  // except when the collapsed sidebar's controls need a bar to sit on.
  // Both workspace layouts put their Orbit toolbar (panel toggles, git actions) in this header.
  // The laptop fold's workspace has no window header: its toolbar is on the lower screen.
  const laptopWorkspace = laptopFolded && inWorkspace && (activeItem === "tasks" || workShown);
  const orbitHeaderVisible = !laptopWorkspace && (activeItem === "tasks" || workShown || effectiveSidebarMode === "collapsed");
  // Orbit pages that own their whole surface (own scroll, no outer padding).
  const isOrbitEdgeToEdgePage = orbit && (activeItem === "settings" || activeItem === "dashboard" || activeItem === "skills" || activeItem === "memory" || activeItem === "automation" || activeItem === "statistics" || activeItem === "resource" || activeItem === "projects" || activeItem.startsWith("plugin:") || activeItem.startsWith("shared:"));
  const isFullWidthPage =
    isOrbitEdgeToEdgePage ||
    isDashboardPage ||
    activeItem === "projects" ||
    activeItem === "work" ||
    activeItem === "skills" ||
    activeItem === "ai" ||
    activeItem === "resource" ||
    activeItem === "memory" ||
    activeItem === "automation" ||
    activeItem === "statistics" ||
    activeItem === "new" ||
    activeItem.startsWith("plugin:") ||
    activeItem.startsWith("shared:");

  const sidebarProps = {
    activeItem,
    connectOpen,
    onItemClick: handleItemClick,
    mode: effectiveSidebarMode,
    onSetMode: setSidebarMode,
    onManageProjects: (tab?: "coding" | "studio") => handleNavigate("projects", { tab }),
    onAddProject: (studioMode?: "studio") => {
      setAddProjectInitialMode(studioMode === "studio" ? "studio" : "coding");
      setAddProjectInitialTab("existing");
      setShowAddProject(true);
    },
    onNavigate: handleNavigate,
    tasksMode,
    onTasksModeChange: setTasksMode,
    onProjectSwitch: handleProjectSwitch,
    onSearch: openCommandPalette,
    tasks: selectedProject?.tasks ?? [],
    onTaskSelect: handleTaskSelectFromPalette,
    inWorkspace,
    sidebarPlugins,
  };

  // Add-library dialog — surfaces both the install confirmation and any
  // download/parse/install error so the user always knows what happened.
  // Rendered in both desktop and mobile branches via {addLibraryDialog}.
  let addLibraryDialog: React.ReactNode = null;
  if (addLibrary.state?.kind === "install") {
    const s = addLibrary.state;
    const unnamedCount = s.total - s.namedCount;
    addLibraryDialog = (
      <ConfirmDialog
        isOpen
        title="Add Excalidraw library"
        variant="warning"
        confirmLabel={`Install ${s.total} item${s.total === 1 ? "" : "s"}`}
        cancelLabel="Cancel"
        onConfirm={addLibrary.confirm}
        onCancel={addLibrary.dismiss}
        message={
          <div className="space-y-2">
            <p>
              Install <strong>{s.total}</strong> item{s.total === 1 ? "" : "s"}{" "}
              into your global Excalidraw library from:
            </p>
            <p className="font-mono text-xs break-all text-[var(--color-text)]/80">
              {s.url}
            </p>
            <div className="text-xs space-y-1">
              <div>
                <span className="text-[var(--color-text-muted)]">
                  With name (usable by AI):
                </span>{" "}
                <strong>{s.namedCount}</strong>
              </div>
              <div>
                <span className="text-[var(--color-text-muted)]">
                  Without name (canvas-only, AI cannot reference):
                </span>{" "}
                <strong
                  className={unnamedCount > 0 ? "text-[var(--color-warning)]" : ""}
                >
                  {unnamedCount}
                </strong>
              </div>
            </div>
            <p className="text-xs text-[var(--color-text-muted)]">
              Only accept libraries from sources you trust.
            </p>
          </div>
        }
      />
    );
  } else if (addLibrary.state?.kind === "error") {
    const s = addLibrary.state;
    addLibraryDialog = (
      <ConfirmDialog
        isOpen
        title="Add Excalidraw library failed"
        variant="danger"
        confirmLabel={s.retryable ? "Reload to retry" : "OK"}
        cancelLabel="Dismiss"
        onConfirm={() => {
          if (s.retryable) {
            window.location.reload();
          } else {
            addLibrary.dismiss();
          }
        }}
        onCancel={addLibrary.dismiss}
        message={
          <div className="space-y-2">
            <p>{s.message}</p>
            <p className="font-mono text-xs break-all text-[var(--color-text-muted)]">
              {s.url}
            </p>
            {s.retryable && (
              <p className="text-xs text-[var(--color-text-muted)]">
                The pending install is parked for an hour — you can refresh
                this page to retry without re-clicking the source link.
              </p>
            )}
          </div>
        }
      />
    );
  }

  // Phone header fallback; a visible Session puts its own title over it.
  const phonePluginPage = findPluginPage(sidebarPlugins, activeItem);
  const orbitPhoneTitle = activeItem === "new" || activeItem === "tasks" || activeItem === "work"
    ? selectedProject?.name ?? "Grove"
    : ORBIT_PAGE_TITLES[activeItem] ?? (phonePluginPage ? pluginPageTitle(phonePluginPage) : "Grove");

  // One page tree across breakpoints keeps task/workspace state alive.
  return (
    <TabletAsDesktopContext.Provider value={orbit}>
    <div className={isMobile ? "grove-app-shell flex flex-col bg-[var(--color-bg)] overflow-hidden pt-[env(safe-area-inset-top)] pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)]" : "grove-desktop-shell flex h-screen bg-[var(--color-bg)] overflow-hidden pt-[env(safe-area-inset-top)] pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)]"}>
      {/* Invisible top-edge drag strip — Tauri Overlay title-bar mode hides
          the OS title bar, so the user expects to drag the window from
          anywhere along the top edge (Raycast / Tahoe convention).
          h-6 = 24px matches main's `p-6` top padding so the strip never
          covers actual card content. z-[45] sits above the sidebar (z-40)
          but below modals/popovers (z-50+).

          ⚠ Z-INDEX CONTRACT: any clickable UI placed in the top 24px must
          use z-50 or higher, otherwise this drag strip will swallow its
          mousedown events.

          data-tauri-drag-region="deep": native drag and double-click maximize,
            including non-interactive descendants.
          data-window-drag-strip: picked up by the document-level mousedown
            listener in the parent useEffect to trigger startDragging(). */}
      <div
        className={`fixed top-0 left-0 right-0 h-6 z-[45] ${isMobile ? "hidden" : ""}`}
        style={!isMobile && orbit && globalConfig?.web.workspace_layout === "flex" && !orbitHeaderVisible ? { right: "auto", width: "var(--orbit-sidebar-width, 256px)" } : undefined}
        data-tauri-drag-region="deep"
        data-window-drag-strip
      />
      <UpdateBanner />
      {isMobile && !orbitPhone && <MobileHeader onMenuOpen={() => setDrawerOpen(true)} onNotificationOpen={() => setMobileNotifOpen(true)} />}
      <NotificationPopover isOpen={isMobile && !orbitPhone && mobileNotifOpen} onClose={() => setMobileNotifOpen(false)} onNavigate={handleNavigate} />
      <MobileDrawer isOpen={isMobile && !orbitPhone && drawerOpen} onClose={() => setDrawerOpen(false)}>
        <Sidebar {...sidebarProps} drawerMode onDrawerClose={() => setDrawerOpen(false)} />
      </MobileDrawer>
      {/* Orbit on a phone: the sidebar slides in over the page, which dims behind it. */}
      {orbitPhone && (
        <div ref={orbitDrawerRef} className={`orbit-phone-drawer${drawerOpen ? " is-open" : ""}`} inert={!drawerOpen}>
          <OrbitSidebar
            variant="drawer"
            activeItem={activeItem}
            collapsed={false}
            onCollapse={() => setDrawerOpen(false)}
            onItemClick={(item) => { setDrawerOpen(false); handleItemClick(item); }}
            onNavigate={(page, data) => { setDrawerOpen(false); handleNavigate(page, data); }}
            onSearch={() => { setDrawerOpen(false); openCommandPalette(); }}
            onProjectSwitch={handleProjectSwitch}
            onManageProjects={(tab) => { setDrawerOpen(false); sidebarProps.onManageProjects(tab); }}
            onAddProject={(mode) => { setDrawerOpen(false); sidebarProps.onAddProject(mode); }}
            plugins={sidebarPlugins}
          />
        </div>
      )}
      <div ref={orbitStageRef} className={orbitPhone ? `orbit-phone-stage${duoRail ? " has-floating-header" : ""}` : "contents"}>
      {orbitPhone && (
        <OrbitPhoneHeader
          title={orbitPhoneTitle}
          onMenu={() => setDrawerOpen(true)}
          onNew={() => handleNavigate("new")}
          newDisabled={activeItem === "new"}
          railed={duoRail}
        />
      )}
      {duoRail && (
        <OrbitDuoRail
          phone={orbitPhone}
          sidebarOpen={effectiveSidebarMode !== "collapsed"}
          onMenu={() => (orbitPhone ? setDrawerOpen(true) : setSidebarMode(effectiveSidebarMode === "collapsed" ? "expanded" : "collapsed"))}
          onNew={() => handleNavigate("new")}
          newDisabled={activeItem === "new"}
        />
      )}
      {/* Always present so a swipe can fade it in with the drawer. */}
      {orbitPhone && <button ref={orbitScrimRef} type="button" className={`orbit-phone-scrim${drawerOpen ? " is-open" : ""}`} aria-label="Close menu" tabIndex={drawerOpen ? undefined : -1} aria-hidden={!drawerOpen || undefined} onClick={() => setDrawerOpen(false)} />}
      <AnimatePresence key="app-content" mode="wait">
        {tasksMode === "blitz" ? (
          <motion.div
            key="blitz"
            className={isMobile ? "flex w-full min-h-0 flex-1" : "flex w-full h-full"}
            initial={{ opacity: 0, x: 40 }}
            animate={{ opacity: 1, x: 0 }}
            exit={{ opacity: 0, x: 40 }}
            transition={{ duration: 0.3, ease: [0.25, 1, 0.5, 1] }}
          >
            <BlitzPage
              onSwitchToZen={handleSwitchToZen}
              onNavigate={setActiveItem}
              initialTaskId={navigationData?.taskId as string | undefined}
              initialProjectId={navigationData?.projectId as string | undefined}
              initialChatId={navigationData?.chatId as string | undefined}
              initialViewMode={navigationData?.viewMode as string | undefined}
              initialShowDetail={navigationData?.showDetail as boolean | undefined}
              restoringNavigation={navigationData?.restore === true}
              onNavigationConsumed={() => setNavigationData(null)}
            />
          </motion.div>
        ) : (
          <motion.div
            key="zen"
            className={isMobile ? "flex w-full min-h-0 flex-1" : "flex w-full h-full"}
            initial={{ opacity: 0, x: -40 }}
            animate={{ opacity: 1, x: 0 }}
            exit={{ opacity: 0, x: -40 }}
            transition={{ duration: 0.3, ease: [0.25, 1, 0.5, 1] }}
          >
            {!isMobile && orbit && <div className={`orbit-window-header${shouldAvoidTrafficLightsInIsland ? " has-mac-controls" : ""}${orbitHeaderVisible ? "" : " is-hidden"}`}>
              <div className={`orbit-workspace-toolbar${effectiveSidebarMode === "collapsed" ? " is-collapsed" : ""}${shouldAvoidTrafficLightsInIsland ? " has-mac-controls" : ""}`} data-tauri-drag-region="deep" data-window-drag-strip>
                <div id="orbit-workspace-toolbar" className="orbit-toolbar-slot" />
              </div>
            </div>}
            <div
              data-grove-sidebar
              className={isMobile ? "hidden" : laptopFolded ? `is-fold-sheet${laptopWorkspace ? " is-fold-laptop" : ""}` : undefined}
              style={laptopFold && laptopFolded ? ({ "--fold-top": `${laptopFold.top + laptopFold.gap}px` } as CSSProperties) : undefined}
              onClickCapture={laptopFolded ? (event) => {
                // On the lower screen the sidebar is a sheet: picking a page or a session closes it.
                const row = (event.target as HTMLElement).closest(".orbit-row");
                if (row && !row.hasAttribute("aria-expanded")) setSidebarMode("collapsed");
              } : undefined}
            >
              {laptopFolded && effectiveSidebarMode !== "collapsed" && <>
                <div className="orbit-fold-scrim" aria-hidden="true" onClick={() => setSidebarMode("collapsed")} />
                <button type="button" className="orbit-fold-grab" aria-label="Close sidebar" onClick={() => setSidebarMode("collapsed")} onTouchStart={(event) => { foldGrabY.current = event.touches[0].clientY; }} onTouchMove={(event) => { if (event.touches[0].clientY - foldGrabY.current > 40) setSidebarMode("collapsed"); }} />
              </>}
              {!isMobile && (orbit ? <OrbitSidebar activeItem={activeItem} collapsed={effectiveSidebarMode === "collapsed"} onCollapse={() => {
                setSidebarMode(effectiveSidebarMode === "collapsed" ? "expanded" : "collapsed");
              }} onItemClick={handleItemClick} onNavigate={handleNavigate} onSearch={openCommandPalette} onProjectSwitch={handleProjectSwitch} onManageProjects={sidebarProps.onManageProjects} onAddProject={sidebarProps.onAddProject} plugins={sidebarPlugins} /> : <Sidebar {...sidebarProps} />)}</div>
            {/* Floating main card — mirrors the sidebar's "floating panel"
               language so the chrome reads as a single design system:
               two cards on a desktop, 12px gap between them and to all
               window edges. left tracks the sidebar collapsed state so
               the gap stays visually consistent in both modes. */}
            <main
              className={isMobile ? `relative min-h-0 flex-1${orbitPhone ? ` orbit-phone-main${activeItem === "tasks" || activeItem === "work" ? " is-workspace" : ""}` : ""} ${activeItem === "tasks" || activeItem === "work" || activeItem === "ai" || activeItem === "new" ? "overflow-hidden" : "overflow-y-auto"}` : `fixed ${orbit ? "inset-y-0 right-0" : "top-3 right-3 bottom-3 rounded-2xl"} bg-[var(--color-bg)] transition-[left] duration-200 ease-in-out ${isFullWidthPage && !isDashboardPage ? "overflow-hidden" : "overflow-y-auto"}`}
              style={isMobile ? undefined : {
                // Three-tier left: island → 12px (pill is at top-center, sidebar is
                // effectively absent on the left edge so main uses full width);
                // collapsed → 96px; expanded → 280px. Matches the visual gap of the
                // sidebar's left:12 in both expanded/collapsed modes, so the
                // floating-panel language stays consistent.
                left: orbit ? (effectiveSidebarMode === "collapsed" || laptopFolded ? "0px" : "var(--orbit-sidebar-width, 256px)") : effectiveSidebarMode === "island"
                  ? "12px"
                  : (effectiveSidebarMode === "collapsed" ? "96px" : "280px"),
                boxShadow: orbit ? "none" :
                  "0 1px 3px rgba(0, 0, 0, 0.04), 0 8px 24px rgba(0, 0, 0, 0.06), 0 0 0 1px color-mix(in oklab, var(--color-border) 35%, transparent)",
                top: orbit ? `calc(${orbitHeaderVisible ? (shouldAvoidTrafficLightsInIsland ? "54px" : "var(--orbit-header-height, 40px)") : "0px"} + env(safe-area-inset-top))` : undefined,
                // A full-bleed iOS window: stay clear of iPhone Duo's column and the home indicator.
                ...(orbit ? { right: "env(safe-area-inset-right)", bottom: "var(--grove-safe-bottom,env(safe-area-inset-bottom))" } : {}),
              }}
            >
              {/* TasksPage always mounted to preserve workspace state across tab switches.
                  No padding when in a workspace: the IDE toolbar's own rounded card
                  (.ide-workbench) now matches main's rounded-2xl corners exactly, so
                  an extra p-2 here would just reintroduce a redundant border gap. */}
              <div
                className={`h-full transition-[padding] duration-300 ease-out ${isMobile ? (orbitPhone ? "" : "p-3") : orbit || inWorkspace ? "" : "p-6"} ${!isMobile && inWorkspace && effectiveSidebarMode === "island" && shouldAvoidTrafficLightsInIsland ? "ide-traffic-light-clearance" : ""}${orbitHandoffAt ? " orbit-handoff-enter" : ""}`}
                style={{ display: activeItem === "tasks" ? "block" : "none" }}
              >
                <TasksPage
                  pageVisible={pageVisible && activeItem === "tasks"}
                  initialTaskId={activeItem === "tasks" ? navigationData?.taskId as string | undefined : undefined}
                  initialChatId={activeItem === "tasks" ? navigationData?.chatId as string | undefined : undefined}
                  initialViewMode={activeItem === "tasks" ? navigationData?.viewMode as string | undefined : undefined}
                  initialTaskFilter={activeItem === "tasks" ? navigationData?.taskFilter as "active" | "archived" | undefined : undefined}
                  initialShowDetail={activeItem === "tasks" ? navigationData?.showDetail as boolean | undefined : undefined}
                  restoringNavigation={activeItem === "tasks" && navigationData?.restore === true}
                  initialOpenNewTask={activeItem === "tasks" ? navigationData?.openNewTask as boolean | undefined : undefined}
                  onNavigationConsumed={() => setNavigationData(null)}
                  onNavByIndex={navigateSidebar}
                  exitWorkspaceSignal={tasksExitSignal}
                />
              </div>
              {/* WorkPage keep-alive — mirrors the TasksPage host above: mounts
                  on first visit, then only `display` flips across nav switches. */}
              <div
                className={`h-full ${isMobile && !orbitPhone ? "p-3" : ""} ${!isMobile && workShown && effectiveSidebarMode === "island" && shouldAvoidTrafficLightsInIsland ? "ide-traffic-light-clearance" : ""}${orbitHandoffAt ? " orbit-handoff-enter" : ""}`}
                style={{ display: workShown ? "block" : "none" }}
              >
                {workEverVisited && !draftPending && (
                  <WorkPage
                    pageVisible={pageVisible && workShown}
                    initialChatId={activeItem === "work" ? navigationData?.chatId as string | undefined : undefined}
                    onNavigationConsumed={() => setNavigationData(null)}
                  />
                )}
              </div>
              {activeItem !== "tasks" && !workShown && (
                <div className={`${isOrbitEdgeToEdgePage ? "h-full" : isMobile ? orbitPhone && activeItem === "new" ? "h-full" : activeItem === "ai" ? "h-full p-3" : isFullWidthPage ? "min-h-full p-3" : "max-w-5xl mx-auto p-3" : isFullWidthPage ? "h-full transition-[padding] duration-300 ease-out p-6" : "max-w-5xl mx-auto p-6"}${orbit ? " orbit-ui" : ""}`}>
                  {/* One shared enter transition for every routed page (pages don't animate their own root). */}
                  <motion.div
                    key={activeItem}
                    className={isFullWidthPage || activeItem === "ai" ? "h-full" : undefined}
                    initial={{ opacity: 0, y: 8 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ duration: 0.22, ease: [0.25, 1, 0.5, 1] }}
                  >
                    {renderContent()}
                  </motion.div>
                </div>
              )}
              {selectedProject && !selectedProject.exists &&
                activeItem !== "projects" && activeItem !== "settings" && (
                  <div className="absolute inset-0 z-40 bg-[var(--color-bg)] flex items-center justify-center">
                    <MissingProjectState project={selectedProject} />
                  </div>
                )}
            </main>
          </motion.div>
        )}
      </AnimatePresence>
      </div>
      {addProjectDialog}
      <ConnectDialog isOpen={connectOpen} onClose={() => setConnectOpen(false)} />
      <ShareOpener onOpened={(id) => setActiveItem(`shared:${id}`)} />
      {pageVisible && <CommandPalette />}
      {pageVisible && <ActionCommandPalette />}
      <ProjectCommandPalette
        isOpen={projectPaletteOpen}
        onClose={closeProjectPalette}
        onProjectSelect={handleProjectSwitch}
      />
      <TaskCommandPalette
        isOpen={taskPaletteOpen}
        onClose={closeTaskPalette}
        tasks={selectedProject?.tasks ?? []}
        selectedTask={null}
        onTaskSelect={handleTaskSelectFromPalette}
      />
      <GlobalAudioRecorder projectId={selectedProject?.id ?? null} />
      <HelpOverlay isOpen={!isMobile && showHelp} onClose={() => setShowHelp(false)} />
      {!isMobile && selectedProject && <InterfaceChoiceDialog />}
      {addLibraryDialog}
    </div>
    </TabletAsDesktopContext.Provider>
  );
}

function App() {
  const { open: buddyOpen, enter: openBuddies, exit: closeBuddies } = useBuddyOpen();
  const machine = useSyncExternalStore(subscribeMachineApiBase, getMachineApiBase);
  // A share link opened in a browser: no sign-in, read only.
  const shareMatch = window.location.pathname.match(/^\/s\/([A-Za-z0-9]+)\/?$/);
  if (shareMatch) {
    return (
      <ThemeProvider>
        <BannerProvider>
          <PreviewCommentProvider>
            <PublicSharePage token={shareMatch[1]} />
          </PreviewCommentProvider>
        </BannerProvider>
      </ThemeProvider>
    );
  }
  // An app asking to use Grove MCP: Grove's sign-in first, then the approval.
  if (window.location.pathname === "/oauth/authorize") {
    return (
      <ThemeProvider>
        <BannerProvider>
          <AuthGate>
            <McpAuthorizePage />
          </AuthGate>
        </BannerProvider>
      </ThemeProvider>
    );
  }
  // Check for /review/{projectId}/{taskId} path — render diff review directly
  const reviewMatch = window.location.pathname.match(/^\/review\/([^/]+)\/([^/]+)/);
  if (reviewMatch) {
    return (
      <ThemeProvider>
        <BannerProvider>
          <PreviewCommentProvider>
            <StandaloneReviewPage projectId={reviewMatch[1]} taskId={reviewMatch[2]} />
          </PreviewCommentProvider>
        </BannerProvider>
      </ThemeProvider>
    );
  }

  return (
    <ThemeProvider>
      <BannerProvider>
        {/* Keyed by machine: everything below holds that server's data. */}
        <AuthGate key={machine ?? "home"}>
          <ConfigProvider>
            <OrbitInterfaceProvider>
            <TerminalThemeProvider>
              <ProjectProvider>
                <NotificationProvider>
                  <CommandPaletteProvider>
                    <PreviewCommentProvider>
                      <OptionalPerfProfiler id="App">
                        <GlobalAgentVoiceRuntime />
                        <OrbitFirstRun />
                        <BuddyOverlay open={buddyOpen} onOpen={openBuddies} onExit={closeBuddies}><AppContent pageVisible={!buddyOpen} /></BuddyOverlay>
                        {isIosClient && <IosLiveActivity />}
                        {isIosClient && <OrbitTentView />}
                        <TransferDock />
                      </OptionalPerfProfiler>
                    </PreviewCommentProvider>
                  </CommandPaletteProvider>
                </NotificationProvider>
              </ProjectProvider>
            </TerminalThemeProvider>
            </OrbitInterfaceProvider>
          </ConfigProvider>
        </AuthGate>
      </BannerProvider>
    </ThemeProvider>
  );
}

export default App;
