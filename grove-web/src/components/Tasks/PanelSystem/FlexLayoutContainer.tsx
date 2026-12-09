import { useState, useRef, useCallback, useEffect, forwardRef, useImperativeHandle, useSyncExternalStore } from 'react';
import { OPEN_CALLS_EVENT, type OpenCallsDetail } from '../TaskView/call/callStore';
import { createPortal } from 'react-dom';
import { commandRegistry, userKeymapStore } from '../../../keyboard';
import { Layout, Model, TabNode, Actions, DockLocation, TabSetNode, BorderNode, Node as FlexNode } from 'flexlayout-react';
import type { IJsonModel, ITabRenderValues, ITabSetRenderValues } from 'flexlayout-react';
import {
  Terminal, MessageSquare, Code, FileCode,
  X, XCircle, Trash2,
  Plus, Maximize, Minimize2, FolderOpen, Puzzle,
} from 'lucide-react';
import { OrbitWorkspaceBar, type OrbitToolItem } from '../IDELayout/OrbitWorkspace';
import { orbitTabTitle } from './orbitTabs';
import { usePanelOrder } from './usePanelOrder';
import { flexLayoutStorageKey, ORBIT_FREE_MIN_HEIGHT, ORBIT_FREE_MIN_WIDTH, ORBIT_FREE_SPLITTER, stripTabsetMins, tabsetHoldsAgent } from './orbitFit';
import { ORBIT_CHAT_MIN } from '../IDELayout/orbitDock';
import { useNewSession } from '../../Orbit/newSessionDrafts';
import { useSlotElement } from '../IDELayout/useSlotElement';
import type { PanelMenuItem } from '../../../orbit/ui';
import 'flexlayout-react/style/light.css';
import './flexlayout-theme.css';
import type { Task } from '../../../data/types';
import type { PanelType, TabNodeConfig } from './types';
import type { FileNavRequest } from '../../Review';
import { TaskTerminal } from '../TaskView/TaskTerminal';
import type { ArtifactPreviewRequest } from '../TaskInfoPanel/tabs';
import { routeFileLink } from './fileLinkRoute';
import type { EditorOpenRequest } from '../TaskView/TaskEditor';
import { OPEN_SKETCH_EVENT, type OpenSketchDetail } from '../../ui/sketchChipCache';
import { OPEN_DESIGN_EVENT, type OpenDesignDetail } from '../../Studio/DesignPage/designModel';
import { OPEN_BROWSER_EVENT, type OpenBrowserDetail } from '../../../api/browser';
import { ContextMenu, type ContextMenuItem } from '../../ui/ContextMenu';
import { useConfig, useProject } from '../../../context';
import { useIsMobile } from '../../../hooks';
import { listActivePlugins, type Plugin } from '../../../api/plugins';
import { useLinkedReviewProjects } from '../../../hooks/useLinkedReviewProjects';
import { useOpenReviewRequests, type OpenReviewRequest } from '../../../orbit/workspace/openReview';
import {
  OPEN_PLUGIN_PANEL_EVENT,
  PLUGINS_CHANGED_EVENT,
  type OpenPluginPanelDetail,
} from '../../Plugins/pluginPanelCommands';
import {
  renderPanel,
  renderOrbitPanel,
  panelGlyph,
  panelShortLabel,
  flexWrapStyle,
  buildPanelCatalog,
  getPanelDescriptor,
  panelShortcutDisplay,
  PLUGIN_PANEL_PREFIX,
  type PanelRenderCtx,
  type HostFileRequest,
} from './panelRegistry';
import { MOD_KEY_PREFIX } from "../../../keyboard";

// Strip transient `maximized` flag from any tabset node (recursive). Defined
// at module scope so it can be reused from both the lazy initializer and the
// model-change handler without sharing closure state.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function stripMaximizedNodes(node: any): void {
  if (!node) return;
  if (node.type === 'tabset' && node.maximized) {
    delete node.maximized;
  }
  if (node.children) {
    node.children.forEach(stripMaximizedNodes);
  }
}

// The File panel is opened by a chat file link alone (FILE_PANEL), so a saved
// layout never brings it back: its tabs are dropped on load.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function stripFileTabs(node: any): void {
  if (!node?.children) return;
  node.children = node.children.filter((child: { type?: string; component?: string }) => !(child.type === 'tab' && child.component === 'file'));
  if (node.type === 'tabset' && typeof node.selected === 'number' && node.selected >= node.children.length) {
    node.selected = Math.max(0, node.children.length - 1);
  }
  node.children.forEach(stripFileTabs);
}

/** How many tabs host the same panel as `node` (plugins by plugin id). */
function sameKindCount(node: TabNode, allTabs: TabNode[]): number {
  const component = node.getComponent();
  const pluginId = (node.getConfig() as TabNodeConfig | undefined)?.pluginId;
  return allTabs.filter((t) => t.getComponent() === component
    && (component !== 'plugin' || (t.getConfig() as TabNodeConfig | undefined)?.pluginId === pluginId)).length;
}

/** Orbit: a tab's slot in its tabset strip; its PanelShell portals actions here. */
function TabActionSlot({ id, visible, register }: { id: string; visible: boolean; register: (id: string, el: HTMLElement | null) => void }) {
  const ref = useCallback((el: HTMLSpanElement | null) => register(id, el), [id, register]);
  return <span ref={ref} className="ofl-tab-slot" style={{ display: visible ? 'inline-flex' : 'none' }} />;
}

// --- TabBar Dropdown Menu ---
interface DropdownItem {
  id: string;
  label: string;
  icon: typeof Plus;
  onClick: () => void;
  shortcut?: string;
  variant?: 'default' | 'warning' | 'danger';
  disabled?: boolean;
  separator?: boolean;
}

// Shared inline-button style for tab bar controls
const tabBarBtnStyle = (active = false): React.CSSProperties => ({
  padding: '3px 6px',
  background: active ? 'var(--color-bg-tertiary)' : 'transparent',
  border: '1px solid transparent',
  cursor: 'pointer',
  color: 'var(--color-text-muted)',
  display: 'flex',
  alignItems: 'center',
  gap: '3px',
  borderRadius: '5px',
  fontSize: '11px',
  fontWeight: 500,
  lineHeight: 1,
  transition: 'all 0.15s ease',
});

function TabBarDropdown({ icon: TriggerIcon, items, title, label }: {
  icon: typeof Plus;
  items: DropdownItem[];
  title: string;
  label?: string;
}) {
  const [isOpen, setIsOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const [menuPos, setMenuPos] = useState({ top: 0, left: 0 });
  const closeTimer = useRef<ReturnType<typeof setTimeout>>(undefined);

  // Clean up timer on unmount
  useEffect(() => {
    return () => { if (closeTimer.current) clearTimeout(closeTimer.current); };
  }, []);

  // Close when clicking outside
  useEffect(() => {
    if (!isOpen) return;
    const handleClickOutside = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node) &&
          triggerRef.current && !triggerRef.current.contains(e.target as Node)) {
        setIsOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [isOpen]);

  const openMenu = () => {
    if (closeTimer.current) clearTimeout(closeTimer.current);
    if (!isOpen && triggerRef.current) {
      const rect = triggerRef.current.getBoundingClientRect();
      setMenuPos({ top: rect.bottom + 4, left: rect.right });
    }
    setIsOpen(true);
  };

  const scheduleClose = () => {
    closeTimer.current = setTimeout(() => setIsOpen(false), 150);
  };

  const cancelClose = () => {
    if (closeTimer.current) clearTimeout(closeTimer.current);
  };

  const getVariantColor = (variant?: string) => {
    switch (variant) {
      case 'warning': return 'var(--color-warning)';
      case 'danger': return 'var(--color-error)';
      default: return 'var(--color-text)';
    }
  };

  return (
    <>
      <button
        ref={triggerRef}
        onMouseEnter={openMenu}
        onMouseLeave={scheduleClose}
        title={title}
        style={tabBarBtnStyle(isOpen)}
      >
        <TriggerIcon size={13} />
        {label && <span>{label}</span>}
      </button>
      {isOpen && createPortal(
        <div
          ref={menuRef}
          onMouseEnter={cancelClose}
          onMouseLeave={scheduleClose}
          style={{
            position: 'fixed',
            top: menuPos.top,
            left: menuPos.left,
            transform: 'translateX(-100%)',
            zIndex: 10000,
            minWidth: '200px',
            padding: '5px',
            borderRadius: '10px',
            border: '1px solid var(--color-border)',
            background: 'var(--color-bg)',
            boxShadow: '0 12px 40px rgba(0,0,0,0.18), 0 4px 12px rgba(0,0,0,0.08)',
          }}
        >
          {items.map((item, i) => (
            <div key={item.id}>
              {item.separator && i > 0 && (
                <div style={{ height: '1px', background: 'var(--color-border)', margin: '4px 6px' }} />
              )}
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  if (!item.disabled) {
                    item.onClick();
                    setIsOpen(false);
                  }
                }}
                disabled={item.disabled}
                className={`w-full flex items-center gap-2.5 px-3 py-2 text-[12.5px] font-medium rounded-md transition-colors ${item.disabled ? 'opacity-35 cursor-not-allowed' : 'cursor-pointer hover:bg-[var(--color-bg-tertiary)]'}`}
                style={{ border: 'none', background: 'none', textAlign: 'left', color: getVariantColor(item.variant) }}
              >
                <item.icon size={14} style={{ flexShrink: 0, opacity: 0.8 }} />
                <span style={{ flex: 1 }}>{item.label}</span>
                {item.shortcut && (
                  <kbd style={{
                    fontSize: '10px',
                    fontFamily: 'SF Mono, Menlo, monospace',
                    padding: '2px 5px',
                    borderRadius: '4px',
                    border: '1px solid var(--color-border)',
                    background: 'var(--color-bg-secondary)',
                    color: 'var(--color-text-muted)',
                    lineHeight: 1,
                  }}>
                    {item.shortcut}
                  </kbd>
                )}
              </button>
            </div>
          ))}
        </div>,
        document.body
      )}
    </>
  );
}

interface FlexLayoutContainerProps {
  isActive?: boolean;
  task: Task;
  projectId: string;
  initialLayout?: IJsonModel;
  onLayoutChange?: (model: IJsonModel) => void;
  fullscreen?: boolean;
  onToggleFullscreen?: () => void;
  /** Orbit: header toolbar slots (the bar is portaled into the window header). */
  toolbarLeading?: React.ReactNode;
  toolbarTrailing?: React.ReactNode;
  /** Orbit: extra rows for the toolbar's ⋯ (git overflow actions). */
  toolbarMenu?: PanelMenuItem[];
}

export interface FlexLayoutContainerHandle {
  addPanel: (type: PanelType) => void;
  /** Select an existing tab of this type, or create one if none exists. */
  ensurePanel: (type: PanelType) => void;
  getModel: () => Model;
  selectTabByIndex: (index: number) => "handled" | "no_tabs" | "out_of_range";
  selectAdjacentTab: (delta: number) => boolean;
  closeActiveTab: () => void;
  /** Navigate to a file (optionally at a line) in the Review panel.
   *  Returns true if the file exists and the panel was staged; false if the
   *  file is missing (caller decides how to surface the miss). */
  navigateToFile: (filePath: string, line?: number, mode?: 'diff' | 'full') => Promise<boolean>;
}

/** Orbit: hairline splitters and the docked layout's panel minimums. */
const ORBIT_GLOBALS = {
  splitterSize: ORBIT_FREE_SPLITTER,
  splitterExtra: 4,
  tabSetMinWidth: ORBIT_FREE_MIN_WIDTH,
  tabSetMinHeight: ORBIT_FREE_MIN_HEIGHT,
};

/** The globals Orbit overrides, as the saved layout (or FlexLayout's defaults) had them. */
function savedGlobals(json: IJsonModel) {
  return {
    splitterSize: json.global?.splitterSize ?? 4,
    splitterExtra: json.global?.splitterExtra ?? 0,
    tabSetMinWidth: json.global?.tabSetMinWidth ?? 0,
    tabSetMinHeight: json.global?.tabSetMinHeight ?? 0,
  };
}

export const FlexLayoutContainer = forwardRef<
  FlexLayoutContainerHandle,
  FlexLayoutContainerProps
>(({ task, projectId, initialLayout, onLayoutChange, fullscreen = false, onToggleFullscreen, isActive = true, toolbarLeading, toolbarTrailing, toolbarMenu }, ref) => {
  const { terminalAvailable, config } = useConfig();
  const { isMobile } = useIsMobile();
  const orbit = !isMobile && config?.web?.interface === 'orbit';
  const { selectedProject, projects } = useProject();
  // Resolve project from the task's projectId, not the globally-selected one:
  // Blitz can open a task from a different project than the sidebar selection.
  const taskProject = projects.find((p) => p.id === projectId) ?? selectedProject;
  const isStudio = taskProject?.projectType === 'studio';
  const taskIsGitRepo = taskProject?.isGitRepo;
  const linkedReviewProjects = useLinkedReviewProjects(projectId, task.id);
  const panelOrder = usePanelOrder(isStudio);

  const layoutStorageKey = flexLayoutStorageKey(projectId, task.id);

  const writingNew = useNewSession(projectId, task.id);
  // Orbit: the workspace toolbar lives in the window header slot.
  const orbitToolbarSlot = useSlotElement(orbit ? 'orbit-workspace-toolbar' : null, isActive);

  // Compute the initial layout once. Doing this in a lazy useState
  // initializer means we never read or write a ref during render (which
  // the React Compiler disallows).
  const [initialLayoutJson] = useState<IJsonModel>(() => {
    const loadSaved = (): IJsonModel | null => {
      let raw: string | null = null;
      try {
        raw = localStorage.getItem(layoutStorageKey);
      } catch (error) {
        console.error('Failed to read saved layout:', error);
        return null;
      }
      if (!raw) return null;
      let json: IJsonModel;
      try {
        json = JSON.parse(raw) as IJsonModel;
      } catch (error) {
        console.error('Failed to parse saved layout:', error);
        return null;
      }
      stripMaximizedNodes(json.layout);
      stripFileTabs(json.layout);
      return json;
    };
    const defaultLayout: IJsonModel = {
      global: {
        tabEnableClose: true,
        tabEnableRename: false,
        tabSetEnableDeleteWhenEmpty: true,
        tabSetEnableDrop: true,
        tabSetEnableDrag: true,
        tabSetEnableDivide: true,
        tabSetEnableMaximize: false,
        splitterSize: 4,
      },
      borders: [],
      layout: {
        type: 'row',
        weight: 100,
        children: [],
      },
    };
    if (initialLayout) return initialLayout;
    const fromSaved = loadSaved();
    if (fromSaved) return fromSaved;
    return defaultLayout;
  });

  // Get panel label
  const getPanelLabel = useCallback((type: PanelType): string => {
    return getPanelDescriptor(type)?.label ?? type;
  }, []);

  // Create tab node
  const createTabNode = useCallback((type: PanelType, instanceNumber: number) => {
    const id = `${type}-${instanceNumber}`;
    const name = `${getPanelLabel(type)} #${instanceNumber}`;
    return {
      type: 'tab',
      id,
      name,
      component: type,
      config: {
        panelType: type,
      } as TabNodeConfig,
    };
  }, [getPanelLabel]);

  // Initialize model from the layout chosen above (initialLayout / saved / default).
  const [model] = useState<Model>(() => {
    const restored = Model.fromJson({
      ...initialLayoutJson,
      global: { ...initialLayoutJson.global, ...(orbit ? ORBIT_GLOBALS : {}) },
    });
    // Update saved default labels while preserving user-renamed panels.
    restored.visitNodes((node) => {
      if (node.getType() !== 'tab') return;
      const tab = node as TabNode;
      if (tab.getComponent() === 'chat' && /^Chat(?: #\d+)?$/.test(tab.getName())) {
        restored.doAction(Actions.renameTab(tab.getId(), tab.getName().replace(/^Chat/, 'Agent')));
      }
    });
    return restored;
  });
  useEffect(() => {
    model.doAction(Actions.updateModelAttributes(orbit ? ORBIT_GLOBALS : savedGlobals(initialLayoutJson)));
  }, [model, orbit, initialLayoutJson]);

  // Installed plugins that contribute a workspace panel — the dynamic part of
  // the panel registry. Loaded once; the [+] menu lists them and the factory
  // looks up a plugin tab's `pluginId` here to render its iframe.
  const [plugins, setPlugins] = useState<Plugin[]>([]);
  useEffect(() => {
    let cancelled = false;
    const load = () => {
      listActivePlugins()
        .then((ps) => { if (!cancelled) setPlugins(ps); })
        .catch(() => { if (!cancelled) setPlugins([]); });
    };
    load();
    // Re-sync when a plugin is installed/uninstalled while the workspace is open.
    window.addEventListener(PLUGINS_CHANGED_EVENT, load);
    return () => {
      cancelled = true;
      window.removeEventListener(PLUGINS_CHANGED_EVENT, load);
    };
  }, []);

  // Re-render the [+] menu's shortcut hints when the keymap or registered
  // commands change (so plugin keybindings + user remaps show live).
  useSyncExternalStore((cb) => commandRegistry.subscribe(cb), () => commandRegistry.listCommands().length);
  useSyncExternalStore((cb) => userKeymapStore.subscribe(cb), () => userKeymapStore.getVersion());

  // Tab rename state
  const [editingTabId, setEditingTabId] = useState<string | null>(null);

  // Context menu state
  const [contextMenu, setContextMenu] = useState<{
    position: { x: number; y: number };
    tabId: string;
  } | null>(null);

  // Fullscreen panel state (tracks which tabset is maximized)
  const [fullscreenPanelId, setFullscreenPanelId] = useState<string | null>(null);

  // Auto-focus the content inside a panel after switching to it
  const focusPanelContent = useCallback(() => {
    requestAnimationFrame(() => {
      // Find visible FlexLayout tab contents and focus the appropriate element
      const tabContents = document.querySelectorAll('.flexlayout__tab');
      for (const tabContent of tabContents) {
        if ((tabContent as HTMLElement).offsetParent === null) continue;

        // Priority: xterm textarea > chat input > diff-content > any focusable
        const xterm = tabContent.querySelector('.xterm-helper-textarea') as HTMLElement;
        if (xterm) { xterm.focus(); return; }

        const chatInput = tabContent.querySelector('textarea, [contenteditable="true"]') as HTMLElement;
        if (chatInput) { chatInput.focus(); return; }

        const diffContent = tabContent.querySelector('.diff-content[tabindex]') as HTMLElement;
        if (diffContent) { diffContent.focus(); return; }
      }
    });
  }, []);

  // Get all tabs in the model
  const getAllTabs = useCallback(() => {
    const tabs: TabNode[] = [];
    const visit = (node: FlexNode) => {
      if (node.getType() === 'tab') {
        tabs.push(node as TabNode);
      }
      if (node.getChildren) {
        node.getChildren().forEach(visit);
      }
    };
    visit(model.getRoot());
    return tabs;
  }, [model]);

  // Add new panel — always creates a new tab in the active tabset.
  const addPanel = useCallback((type: PanelType) => {
    const activeTabset = model.getActiveTabset();

    // Find max existing number for this type from current tabs
    let maxNum = 0;
    const allTabs = getAllTabs();
    for (const tab of allTabs) {
      const match = tab.getId().match(new RegExp(`^${type}-(\\d+)$`));
      if (match) {
        maxNum = Math.max(maxNum, parseInt(match[1], 10));
      }
    }
    const instanceNumber = maxNum + 1;

    const newTab = createTabNode(type, instanceNumber);
    const targetTabsetId = activeTabset?.getId() ?? model.getRoot().getId();

    model.doAction(
      Actions.addNode(newTab, targetTabsetId, DockLocation.CENTER, -1)
    );
    focusPanelContent();
  }, [model, focusPanelContent, getAllTabs, createTabNode]);

  // Add a plugin panel — component is 'plugin', identity carried in config.
  // id prefix `plugin-<pluginId>-` so per-plugin instance numbering works and
  // a saved layout can be re-resolved against the installed-plugins registry.
  const addPluginPanel = useCallback((plugin: Plugin) => {
    const activeTabset = model.getActiveTabset();
    const idPrefix = `plugin-${plugin.id}-`;
    let maxNum = 0;
    for (const tab of getAllTabs()) {
      const match = tab.getId().match(new RegExp(`^${idPrefix}(\\d+)$`));
      if (match) maxNum = Math.max(maxNum, parseInt(match[1], 10));
    }
    const instanceNumber = maxNum + 1;
    const title = plugin.contributes?.panel?.title || plugin.name;
    const newTab = {
      type: 'tab',
      id: `${idPrefix}${instanceNumber}`,
      name: instanceNumber > 1 ? `${title} #${instanceNumber}` : title,
      component: 'plugin',
      config: { panelType: 'plugin', pluginId: plugin.id } as TabNodeConfig,
    };
    const targetTabsetId = activeTabset?.getId() ?? model.getRoot().getId();
    model.doAction(Actions.addNode(newTab, targetTabsetId, DockLocation.CENTER, -1));
    focusPanelContent();
  }, [model, focusPanelContent, getAllTabs]);

  // Global listener: a SketchChip click dispatches OPEN_SKETCH_EVENT. When
  // the target task is this one, ensure the Sketch panel exists and is
  // focused so the chip feels like navigation. Studio-only.
  useEffect(() => {
    if (!isStudio) return;
    const handler = (e: Event) => {
      const detail = (e as CustomEvent<OpenSketchDetail>).detail;
      if (!detail) return;
      if (detail.projectId !== projectId || detail.taskId !== task.id) return;
      const existing = getAllTabs().find((t) => t.getComponent() === 'sketch');
      if (existing) {
        model.doAction(Actions.selectTab(existing.getId()));
      } else {
        addPanel('sketch');
      }
    };
    window.addEventListener(OPEN_SKETCH_EVENT, handler);
    return () => window.removeEventListener(OPEN_SKETCH_EVENT, handler);
  }, [isStudio, projectId, task.id, model, getAllTabs, addPanel]);

  // Likewise for a design:// chip and the Design panel.
  useEffect(() => {
    if (!isStudio) return;
    const handler = (e: Event) => {
      const detail = (e as CustomEvent<OpenDesignDetail>).detail;
      if (!detail || detail.projectId !== projectId || detail.taskId !== task.id) return;
      const existing = getAllTabs().find((t) => t.getComponent() === 'design');
      if (existing) {
        model.doAction(Actions.selectTab(existing.getId()));
      } else {
        addPanel('design');
      }
    };
    window.addEventListener(OPEN_DESIGN_EVENT, handler);
    return () => window.removeEventListener(OPEN_DESIGN_EVENT, handler);
  }, [isStudio, projectId, task.id, model, getAllTabs, addPanel]);

  // An agent started using the browser: show it, without pulling focus from a
  // panel the user already opened it in.
  useEffect(() => {
    const handler = (e: Event) => {
      const detail = (e as CustomEvent<OpenBrowserDetail>).detail;
      if (detail?.projectId !== projectId || detail.taskId !== task.id) return;
      if (!getAllTabs().some((tab) => tab.getId().startsWith('browser-'))) addPanel('browser');
    };
    window.addEventListener(OPEN_BROWSER_EVENT, handler);
    return () => window.removeEventListener(OPEN_BROWSER_EVENT, handler);
  }, [projectId, task.id, getAllTabs, addPanel]);

  // The call bar, a call card or a chip asked for the Calls panel.
  useEffect(() => {
    const handler = (e: Event) => {
      const detail = (e as CustomEvent<OpenCallsDetail>).detail;
      if (detail?.projectId !== projectId || detail.taskId !== task.id) return;
      const existing = getAllTabs().find((tab) => tab.getId().startsWith('calls-'));
      if (existing) model.doAction(Actions.selectTab(existing.getId()));
      else addPanel('calls');
    };
    window.addEventListener(OPEN_CALLS_EVENT, handler);
    return () => window.removeEventListener(OPEN_CALLS_EVENT, handler);
  }, [projectId, task.id, model, getAllTabs, addPanel]);

  // Ensure a panel of the given type exists. If one already exists, select it.
  // Otherwise, create a new one.
  const ensurePanel = useCallback((type: PanelType) => {
    const allTabs = getAllTabs();
    const existing = allTabs.find((tab) => tab.getId().startsWith(`${type}-`));
    if (existing) {
      model.doAction(Actions.selectTab(existing.getId()));
      focusPanelContent();
    } else {
      addPanel(type);
    }
  }, [model, getAllTabs, addPanel, focusPanelContent]);

  // Global listener: TaskGraph "Open Chat" button dispatches grove:open-chat.
  // Ensures the Chat panel exists and selects it.
  useEffect(() => {
    const handler = (e: Event) => {
      const detail = (e as CustomEvent<{ chatId?: string }>).detail;
      ensurePanel('chat');
      if (detail?.chatId) {
        setTimeout(() => {
          window.dispatchEvent(
            new CustomEvent("grove:select-chat", { detail: { chatId: detail.chatId } }),
          );
        }, 100);
      }
    };
    window.addEventListener("grove:open-chat", handler);
    return () => window.removeEventListener("grove:open-chat", handler);
  }, [ensurePanel]);

  // While dragging a FlexLayout splitter, iframes (plugin / terminal panels)
  // swallow pointer events and make the drag stutter. Add `grove-resizing` to
  // the body for the duration of the drag — index.css disables iframe pointer
  // events under that class (same guard the IDE-layout resizer uses).
  useEffect(() => {
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as HTMLElement | null;
      if (!target?.closest('.flexlayout__splitter, .flexlayout__splitter_extra')) return;
      document.body.classList.add('grove-resizing');
      const onPointerUp = () => {
        document.body.classList.remove('grove-resizing');
        window.removeEventListener('pointerup', onPointerUp);
      };
      window.addEventListener('pointerup', onPointerUp);
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    return () => document.removeEventListener('pointerdown', onPointerDown, true);
  }, []);

  // Global listener: a plugin keybinding (registered in the keymap) opens its
  // panel — select the existing tab or add one.
  useEffect(() => {
    const handler = (e: Event) => {
      const detail = (e as CustomEvent<OpenPluginPanelDetail>).detail;
      if (!detail || detail.projectId !== projectId || detail.taskId !== task.id) return;
      const plugin = plugins.find((p) => p.id === detail.pluginId);
      if (!plugin) return;
      const existing = getAllTabs().find((t) => t.getId().startsWith(`plugin-${plugin.id}-`));
      if (existing) {
        model.doAction(Actions.selectTab(existing.getId()));
        focusPanelContent();
      } else {
        addPluginPanel(plugin);
      }
    };
    window.addEventListener(OPEN_PLUGIN_PANEL_EVENT, handler);
    return () => window.removeEventListener(OPEN_PLUGIN_PANEL_EVENT, handler);
  }, [projectId, task.id, plugins, model, getAllTabs, addPluginPanel, focusPanelContent]);

  // Select a tab by its visual index (0-based) across all tabsets.
  // Returns: "handled" if tab was selected, "no_tabs" if workspace has no tabs,
  // "out_of_range" if index exceeds the number of open tabs.
  const selectTabByIndex = useCallback((index: number): "handled" | "no_tabs" | "out_of_range" => {
    const tabs: TabNode[] = [];
    const visit = (node: FlexNode) => {
      if (node.getType() === 'tab') {
        tabs.push(node as TabNode);
      }
      if (node.getChildren) {
        node.getChildren().forEach(visit);
      }
    };
    visit(model.getRoot());
    if (tabs.length === 0) return "no_tabs";
    if (index >= 0 && index < tabs.length) {
      model.doAction(Actions.selectTab(tabs[index].getId()));
      focusPanelContent();
      return "handled";
    }
    return "out_of_range";
  }, [model, focusPanelContent]);

  // Select next/previous tab relative to the current one (delta: +1 or -1)
  const selectAdjacentTab = useCallback((delta: number): boolean => {
    const tabs: TabNode[] = [];
    const visit = (node: FlexNode) => {
      if (node.getType() === 'tab') tabs.push(node as TabNode);
      if (node.getChildren) node.getChildren().forEach(visit);
    };
    visit(model.getRoot());
    if (tabs.length === 0) return false;
    const activeTabset = model.getActiveTabset();
    const selectedNode = activeTabset?.getSelectedNode();
    const currentIndex = selectedNode ? tabs.findIndex(t => t.getId() === selectedNode.getId()) : -1;
    const nextIndex = currentIndex === -1 ? 0 : (currentIndex + delta + tabs.length) % tabs.length;
    model.doAction(Actions.selectTab(tabs[nextIndex].getId()));
    focusPanelContent();
    return true;
  }, [model, focusPanelContent]);

  // Close the currently active/selected tab
  const closeActiveTab = useCallback(() => {
    const activeTabset = model.getActiveTabset();
    if (!activeTabset) return;
    const selectedNode = activeTabset.getSelectedNode();
    if (selectedNode) {
      model.doAction(Actions.deleteTab(selectedNode.getId()));
    }
  }, [model]);

  // --- File navigation for Review panel ---
  const navSeqRef = useRef(0);
  const [fileNavRequest, setFileNavRequest] = useState<FileNavRequest | null>(null);
  const [artifactPreviewRequest, setArtifactPreviewRequest] = useState<ArtifactPreviewRequest | null>(null);
  const [lastChatIdleAt, setLastChatIdleAt] = useState<number | undefined>(undefined);
  const [isChatBusy, setIsChatBusy] = useState(false);
  const handleChatBecameIdle = useCallback(() => setLastChatIdleAt(Date.now()), []);
  const handleBusyStateChange = useCallback((busy: boolean) => setIsChatBusy(busy), []);

  const [editorOpenRequest, setEditorOpenRequest] = useState<EditorOpenRequest | null>(null);
  const [hostFileRequest, setHostFileRequest] = useState<HostFileRequest | null>(null);

  // A file link clicked in the chat: open it where it belongs (see
  // routeFileLink). False when there is nothing there to open.
  const navigateToFile = useCallback(async (filePath: string, line?: number, mode: 'diff' | 'full' = 'full'): Promise<boolean> => {
    const route = await routeFileLink({ projectId, taskId: task.id, isStudio, linkedProjects: linkedReviewProjects }, filePath);
    if (route.kind === 'missing') return false;
    if (route.kind === 'handled') return true;
    const seq = ++navSeqRef.current;
    const panel = route.kind;
    if (route.kind === 'file') {
      setHostFileRequest({ path: route.path, seq });
    } else if (route.kind === 'artifacts') {
      setArtifactPreviewRequest({ file: route.file, seq });
    } else if (route.kind === 'review') {
      setFileNavRequest({ file: route.file, line, mode, seq, ...(route.target ? { target: route.target } : {}) });
    } else {
      setEditorOpenRequest({ file: route.file, line, seq, ...(route.target ? { target: route.target } : {}) });
    }
    const existing = getAllTabs().find((t) => t.getComponent() === panel);
    if (existing) {
      model.doAction(Actions.selectTab(existing.getId()));
    } else {
      addPanel(panel);
    }
    return true;
  }, [model, getAllTabs, addPanel, isStudio, projectId, task.id, linkedReviewProjects]);

  // "Open in Review" from elsewhere (Orbit Dashboard, Comments panel): see
  // orbit/workspace/openReview.ts.
  const openReviewPanel = useCallback((request: OpenReviewRequest) => {
    const showPanel = () => {
      const reviewTab = getAllTabs().find((t) => t.getComponent() === 'review');
      if (reviewTab) model.doAction(Actions.selectTab(reviewTab.getId()));
      else addPanel('review');
    };
    if (!request.file || isStudio) {
      showPanel();
      return;
    }
    const mode = taskIsGitRepo === false ? 'full' : request.mode;
    void navigateToFile(request.file, request.line, mode).then((opened) => { if (!opened) showPanel(); });
  }, [isStudio, getAllTabs, model, addPanel, taskIsGitRepo, navigateToFile]);
  useOpenReviewRequests(projectId, task.id, true, openReviewPanel);

  // Expose API via ref
  useImperativeHandle(ref, () => ({
    addPanel,
    ensurePanel,
    getModel: () => model,
    selectTabByIndex,
    selectAdjacentTab,
    closeActiveTab,
    navigateToFile,
  }), [addPanel, ensurePanel, model, selectTabByIndex, selectAdjacentTab, closeActiveTab, navigateToFile]);

  // Context menu handlers
  const handleCloseTab = useCallback((tabId: string) => {
    model.doAction(Actions.deleteTab(tabId));
    setContextMenu(null);
  }, [model]);

  const closeTabById = useCallback((tabId: string) => {
    const tab = model.getNodeById(tabId);
    if (tab?.getType() === 'tab') {
      model.doAction(Actions.deleteTab(tabId));
    }
  }, [model]);

  const handleCloseOthers = useCallback((tabId: string) => {
    const allTabs = getAllTabs();
    allTabs.forEach(tab => {
      if (tab.getId() !== tabId) {
        model.doAction(Actions.deleteTab(tab.getId()));
      }
    });
    setContextMenu(null);
  }, [model, getAllTabs]);

  const handleCloseAll = useCallback(() => {
    const allTabs = getAllTabs();
    allTabs.forEach(tab => {
      model.doAction(Actions.deleteTab(tab.getId()));
    });
    setContextMenu(null);
  }, [model, getAllTabs]);

  // Generate context menu items
  const getContextMenuItems = useCallback((tabId: string): ContextMenuItem[] => {
    const allTabs = getAllTabs();
    const hasOtherTabs = allTabs.length > 1;

    return [
      {
        id: 'close',
        label: 'Close',
        icon: X,
        onClick: () => handleCloseTab(tabId),
      },
      {
        id: 'close-others',
        label: 'Close Others',
        icon: XCircle,
        onClick: () => handleCloseOthers(tabId),
        disabled: !hasOtherTabs,
      },
      {
        id: 'close-all',
        label: 'Close All',
        icon: Trash2,
        onClick: handleCloseAll,
        variant: 'danger' as const,
      },
    ];
  }, [getAllTabs, handleCloseTab, handleCloseOthers, handleCloseAll]);

  // Get panel icon and color by type
  const getPanelIconAndColor = (type: string): { icon: typeof Terminal; color: string } => {
    // All plugin tabs share the component name 'plugin' — generic puzzle icon.
    if (type === 'plugin') return { icon: Puzzle, color: 'var(--color-highlight)' };
    const d = getPanelDescriptor(type);
    return {
      icon: (d?.icon ?? Terminal) as typeof Terminal,
      color: d?.color ?? 'var(--color-text-muted)',
    };
  };

  // Custom tab rendering (supports double-click rename)
  const renameBlurTimer = useRef<ReturnType<typeof setTimeout>>(undefined);

  // Guard: if the component unmounts while a rename is in its 150ms blur
  // grace period, cancel the pending commit so it doesn't run against a
  // disposed FlexLayout model.
  useEffect(
    () => () => {
      if (renameBlurTimer.current) {
        clearTimeout(renameBlurTimer.current);
        renameBlurTimer.current = undefined;
      }
    },
    [],
  );
  const onRenderTab = useCallback((node: TabNode, renderValues: ITabRenderValues) => {
    const component = node.getComponent() || 'terminal';
    const iconAndColor = getPanelIconAndColor(component);
    // Orbit: a plugin tab shows its plugin's own icon (resolved by the id in its config).
    const pluginKey = component === 'plugin' ? `${PLUGIN_PANEL_PREFIX}${(node.getConfig() as TabNodeConfig | undefined)?.pluginId ?? ''}` : null;
    const orbitDescriptor = orbit ? (pluginKey ? getPanelDescriptor(pluginKey, plugins) : getPanelDescriptor(component)) : undefined;
    const Icon = orbitDescriptor ? panelGlyph(orbitDescriptor, true) as typeof Terminal : iconAndColor.icon;
    const color = orbit ? 'currentColor' : iconAndColor.color;
    const tabId = node.getId();
    const isEditing = editingTabId === tabId;

    renderValues.content = (
      <div
        style={{ display: 'flex', alignItems: 'center', gap: '6px' }}
        onMouseDown={(e) => {
          // Middle-click to close tab
          if (e.button === 1) {
            e.preventDefault();
            e.stopPropagation();
            model.doAction(Actions.deleteTab(tabId));
          }
        }}
        onContextMenu={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setContextMenu({
            position: { x: e.clientX, y: e.clientY },
            tabId,
          });
        }}
        onDoubleClick={(e) => {
          e.stopPropagation();
          e.preventDefault();
          setEditingTabId(tabId);
        }}
      >
        <Icon size={14} style={{ color, flexShrink: 0 }} />
        {isEditing ? (
          <input
            autoFocus
            defaultValue={node.getName()}
            style={{
              fontSize: '13px',
              width: '100px',
              padding: '0 4px',
              border: '1px solid var(--color-highlight)',
              borderRadius: '3px',
              background: 'var(--color-bg)',
              color: 'var(--color-text)',
              outline: 'none',
            }}
            onClick={(e) => e.stopPropagation()}
            onPointerDown={(e) => e.stopPropagation()}
            onMouseDown={(e) => e.stopPropagation()}
            onFocus={() => {
              // Clear blur timer to prevent immediate cancellation on focus
              if (renameBlurTimer.current) clearTimeout(renameBlurTimer.current);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                const val = (e.target as HTMLInputElement).value.trim();
                if (val) model.doAction(Actions.renameTab(tabId, val));
                setEditingTabId(null);
              } else if (e.key === 'Escape') {
                setEditingTabId(null);
              }
            }}
            onBlur={(e) => {
              const val = e.target.value.trim();
              // Delay blur handling to prevent flexlayout's internal focus stealing
              renameBlurTimer.current = setTimeout(() => {
                if (val) model.doAction(Actions.renameTab(tabId, val));
                setEditingTabId(null);
              }, 150);
            }}
          />
        ) : (
          <span style={{ fontSize: orbit ? '12.5px' : '13px' }}>{orbit ? orbitTabTitle(node.getName(), sameKindCount(node, getAllTabs())) : node.getName()}</span>
        )}
      </div>
    );
  }, [editingTabId, model, orbit, getAllTabs, plugins]);

  // Build dropdown items for [+] Add Panel button
  // Derived entirely from the shared panel catalog — adding a panel/plugin in
  // the registry makes it appear here automatically (no per-layout list).
  const addPanelItems = useCallback((): DropdownItem[] => {
    const catalog = buildPanelCatalog(plugins, { isStudio, terminalAvailable });
    const panels = catalog.filter((d) => d.key !== 'chat');
    // Orbit lists them as its toolbar does; Workbench in catalog order, by category.
    const groups = orbit
      ? [catalog.filter((d) => d.key === 'chat'), ...panelOrder.group(panelOrder.order(panels))]
      : catalog.reduce<(typeof catalog)[]>((all, d) => {
        const last = all[all.length - 1];
        if (last?.[0].category === d.category) last.push(d);
        else all.push([d]);
        return all;
      }, []);
    return groups.flatMap((group, gi) => group.map((d, i) => {
      const isPlugin = d.key.startsWith(PLUGIN_PANEL_PREFIX);
      return {
        id: d.key,
        label: d.label,
        icon: panelGlyph(d, orbit) as typeof Plus,
        shortcut: panelShortcutDisplay(d.key),
        separator: gi > 0 && i === 0,
        onClick: () => {
          if (isPlugin) {
            const plugin = plugins.find((p) => `${PLUGIN_PANEL_PREFIX}${p.id}` === d.key);
            if (plugin) addPluginPanel(plugin);
          } else {
            addPanel(d.key as PanelType);
          }
        },
      };
    }));
  }, [plugins, isStudio, terminalAvailable, addPanel, addPluginPanel, orbit, panelOrder]);

  // Custom TabSet rendering ([+] add panel + maximize button)
  // Orbit: one element per tab in its tabset's strip, where that tab's
  // PanelShell portals its actions. Only the selected tab's slot shows.
  const [tabActionSlots, setTabActionSlots] = useState<Record<string, HTMLElement>>({});
  const registerTabActionSlot = useCallback((id: string, el: HTMLElement | null) => {
    setTabActionSlots((prev) => {
      if (el ? prev[id] === el : !(id in prev)) return prev;
      const next = { ...prev };
      if (el) next[id] = el;
      else delete next[id];
      return next;
    });
  }, []);

  const onRenderTabSet = useCallback((tabSetNode: TabSetNode | BorderNode, renderValues: ITabSetRenderValues) => {
    const panelId = tabSetNode.getId();
    const isMaximized = fullscreenPanelId === panelId;

    renderValues.buttons = renderValues.buttons || [];

    if (orbit && tabSetNode.getType() === 'tabset') {
      const selectedId = (tabSetNode as TabSetNode).getSelectedNode()?.getId();
      renderValues.buttons.push(
        <span key="panel-actions" className="ofl-tab-actions">
          {tabSetNode.getChildren().map((child) => (
            <TabActionSlot key={child.getId()} id={child.getId()} visible={child.getId() === selectedId} register={registerTabActionSlot} />
          ))}
        </span>,
      );
    }

    // [+] Add Panel dropdown
    renderValues.buttons.push(
      <TabBarDropdown
        key="add-panel"
        icon={Plus}
        items={addPanelItems()}
        title="Add Panel"
      />
    );

    // Maximize this tabset (FlexLayout maximize + page-level fullscreen)
    renderValues.buttons.push(
      <button
        key="maximize-panel"
        onClick={(e) => {
          e.stopPropagation();
          model.doAction(Actions.maximizeToggle(panelId));
          if (isMaximized) {
            setFullscreenPanelId(null);
          } else {
            setFullscreenPanelId(panelId);
          }
          onToggleFullscreen?.();
        }}
        style={tabBarBtnStyle(false)}
        onMouseEnter={(e) => {
          e.currentTarget.style.background = 'var(--color-bg-tertiary)';
          e.currentTarget.style.color = 'var(--color-text)';
        }}
        onMouseLeave={(e) => {
          e.currentTarget.style.background = 'transparent';
          e.currentTarget.style.color = 'var(--color-text-muted)';
        }}
        title={isMaximized ? "Restore" : "Maximize"}
      >
        {isMaximized ? <Minimize2 size={13} /> : <Maximize size={13} />}
      </button>
    );
  }, [addPanelItems, model, fullscreenPanelId, onToggleFullscreen, orbit, registerTabActionSlot]);

  // Factory: render panel content from the shared registry (the single source
  // of truth both layouts use). Terminal is layout-specific (per-tab here), so
  // we inject it via ctx.renderTerminal; everything else comes from renderPanel.
  const factory = useCallback((node: TabNode) => {
    const component = node.getComponent() ?? '';
    const cfg = node.getConfig() as TabNodeConfig | undefined;
    const key = component === 'plugin'
      ? `${PLUGIN_PANEL_PREFIX}${cfg?.pluginId ?? ''}`
      : component;
    const ctx: PanelRenderCtx = {
      projectId,
      task,
      isStudio,
      isGitRepo: taskIsGitRepo,
      terminalAvailable,
      orbitHeader: orbit && isActive,
      onClose: () => model.doAction(Actions.deleteTab(node.getId())),
      navigateToFile,
      fileNavRequest,
      artifactPreviewRequest,
      editorOpenRequest,
      hostFileRequest,
      lastChatIdleAt,
      isChatBusy,
      onChatBecameIdle: handleChatBecameIdle,
      onUserMessageSent: handleChatBecameIdle,
      onBusyStateChange: handleBusyStateChange,
      renderTerminal: () => (
        <TaskTerminal
          projectId={projectId}
          task={task}
          hideHeader={true}
          fullscreen={true}
          onDisconnected={() => closeTabById(node.getId())}
          instanceId={node.getId()}
        />
      ),
      plugins,
      linkedReviewProjects,
    };
    if (orbit && key !== 'chat') {
      // Orbit: every panel but the Agent sits in the shared PanelShell. The tab
      // strip already shows glyph + title, so the shell is headless and puts its
      // own actions into this tab's slot in the strip (see TabActionSlot).
      return (
        <div style={{ display: 'flex', width: '100%', height: '100%' }}>
          {renderOrbitPanel(key, ctx, { headless: true, actionsTarget: tabActionSlots[node.getId()] ?? null })}
        </div>
      );
    }
    return <div style={flexWrapStyle(key)}>{renderPanel(key, ctx)}</div>;
  }, [projectId, task, model, isStudio, terminalAvailable, orbit, isActive, closeTabById, navigateToFile, fileNavRequest, artifactPreviewRequest, editorOpenRequest, hostFileRequest, lastChatIdleAt, isChatBusy, handleChatBecameIdle, handleBusyStateChange, taskIsGitRepo, plugins, linkedReviewProjects, tabActionSlots]);

  // Track empty state
  const [isEmpty, setIsEmpty] = useState(() => getAllTabs().length === 0);
  // Bumped on every model change so the Orbit toolbar reflects open tabs.
  const [modelVersion, setModelVersion] = useState(0);

  // Handle model change (for persistence). Strip maximized state from all
  // tabsets before saving — maximized is transient UI state managed by
  // fullscreenPanelId, not persisted. Optional-chain expressions are kept
  // outside the try block to satisfy React Compiler's value-blocks rule.
  const handleModelChange = useCallback((m: Model) => {
    const json = m.toJson();
    if (orbit) {
      json.global = { ...json.global, ...savedGlobals(initialLayoutJson) };
      stripTabsetMins(json.layout);
    }
    stripMaximizedNodes(json.layout);
    let serialized: string | null = null;
    try {
      serialized = JSON.stringify(json);
    } catch (error) {
      console.error('Failed to serialize layout:', error);
    }
    if (serialized !== null) {
      try {
        localStorage.setItem(layoutStorageKey, serialized);
      } catch (error) {
        console.error('Failed to save layout:', error);
      }
    }
    if (onLayoutChange) onLayoutChange(json);
    setIsEmpty(getAllTabs().length === 0);
    setModelVersion((v) => v + 1);
  }, [layoutStorageKey, onLayoutChange, getAllTabs, orbit, initialLayoutJson]);

  // Orbit: a tabset holding an Agent keeps the Agent's minimum width, wherever
  // it is dragged; the rest take the global minimum.
  useEffect(() => {
    if (!orbit) return;
    void modelVersion;
    model.visitNodes((node) => {
      if (node.getType() !== 'tabset') return;
      const tabset = node as TabSetNode;
      const want = tabsetHoldsAgent(tabset.getChildren().map((t) => ({ component: (t as TabNode).getComponent() }))) ? ORBIT_CHAT_MIN : ORBIT_FREE_MIN_WIDTH;
      if (tabset.getMinWidth() !== want) model.doAction(Actions.updateNodeAttributes(tabset.getId(), { minWidth: want }));
    });
  }, [model, orbit, modelVersion]);

  // Orbit header toolbar: a raised button for each panel with an open tab.
  // Clicking selects (or adds) that panel; clicking the selected one closes it.
  const orbitBar = (() => {
    if (!orbit || !isActive || !orbitToolbarSlot) return null;
    // The model changes in place. The compiler keeps this result until a value
    // it reads changes, so the version has to be read, not just mentioned.
    const tabs = modelVersion >= 0 ? getAllTabs() : [];
    const keyOf = (t: TabNode) => {
      const cfg = t.getConfig() as TabNodeConfig | undefined;
      return t.getComponent() === 'plugin' ? `${PLUGIN_PANEL_PREFIX}${cfg?.pluginId ?? ''}` : t.getComponent() ?? '';
    };
    const selected = new Set(tabs.filter((t) => t.isVisible()).map((t) => t.getId()));
    const catalog = buildPanelCatalog(plugins, { isStudio, terminalAvailable });
    const toolFor = (d: (typeof catalog)[number]): OrbitToolItem => {
      const open = tabs.filter((t) => keyOf(t) === d.key);
      const shown = open.find((t) => selected.has(t.getId()));
      return {
        key: d.key,
        label: d.label,
        name: panelShortLabel(d),
        icon: panelGlyph(d, true),
        shortcut: panelShortcutDisplay(d.key),
        active: open.length > 0,
        onToggle: () => {
          if (shown) { model.doAction(Actions.deleteTab(shown.getId())); return; }
          if (open[0]) { model.doAction(Actions.selectTab(open[0].getId())); focusPanelContent(); return; }
          if (d.key.startsWith(PLUGIN_PANEL_PREFIX)) {
            const plugin = plugins.find((p) => `${PLUGIN_PANEL_PREFIX}${p.id}` === d.key);
            if (plugin) addPluginPanel(plugin);
          } else {
            addPanel(d.key as PanelType);
          }
        },
      };
    };
    const agent = catalog.filter((d) => d.key === 'chat');
    const panels = catalog.filter((d) => d.key !== 'chat');
    const { shown, more } = panelOrder.split(panels);
    return createPortal(
      <OrbitWorkspaceBar
        title={writingNew ? undefined : task.name}
        branch={writingNew ? undefined : task.branch || undefined}
        state={writingNew ? undefined : isChatBusy ? 'working' : task.status === 'archived' ? 'archived' : undefined}
        leading={toolbarLeading}
        groups={[
          agent.map((d) => {
            const item = toolFor(d);
            return { ...item, label: 'Agent', name: 'Agent', primary: true, tip: item.active ? 'Agent · click to show or close' : 'Open Agent' };
          }),
          shown.map(toolFor),
        ]}
        more={panelOrder.group(more).map((group) => group.map(toolFor))}
        onMove={(move) => panelOrder.move(panels.map((d) => d.key), move)}
        trailing={writingNew ? undefined : toolbarTrailing}
        menu={[
          ...(writingNew ? [] : toolbarMenu ?? []),
        ]}
      />,
      orbitToolbarSlot,
    );
  })();

  // Fullscreen: maximize panel to fill entire container
  if (fullscreenPanelId && fullscreen) {
    const fullscreenTabSet = model.getNodeById(fullscreenPanelId);
    if (fullscreenTabSet && fullscreenTabSet.getType() === 'tabset') {
      return (
        <div className={`absolute inset-0 bg-[var(--color-bg)]${orbit ? ' orbit-free-layout' : ''}`}>
          <Layout
            model={model}
            factory={factory}
            onRenderTab={onRenderTab}
            onRenderTabSet={onRenderTabSet}
            onModelChange={handleModelChange}
          />
          {orbitBar}
        </div>
      );
    }
  }

  return (
    <>
      {orbitBar}
      <div className={`absolute inset-0${orbit ? ' orbit-free-layout' : ''}`}>
        <Layout
          model={model}
          factory={factory}
          onRenderTab={onRenderTab}
          onRenderTabSet={onRenderTabSet}
          onModelChange={handleModelChange}
        />
      </div>

      {/* Empty state overlay */}
      {isEmpty && (
        <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
          <div className="pointer-events-auto flex flex-col items-center gap-4 text-center">
            <p className="text-sm text-[var(--color-text-muted)]">
              Open a panel to get started
            </p>
            <div className="flex items-center gap-2">
              <button onClick={() => addPanel('chat')} className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border border-[var(--color-border)] text-[var(--color-text-muted)] hover:text-[var(--color-text)] hover:bg-[var(--color-bg-tertiary)] transition-colors">
                <MessageSquare size={13} /> Agent
              </button>
              {isStudio && (
                <button onClick={() => addPanel('artifacts')} className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border border-[var(--color-border)] text-[var(--color-text-muted)] hover:text-[var(--color-text)] hover:bg-[var(--color-bg-tertiary)] transition-colors">
                  <FolderOpen size={13} /> Artifacts
                </button>
              )}
              {terminalAvailable && (
                <button onClick={() => addPanel('terminal')} className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border border-[var(--color-border)] text-[var(--color-text-muted)] hover:text-[var(--color-text)] hover:bg-[var(--color-bg-tertiary)] transition-colors">
                  <Terminal size={13} /> Terminal
                </button>
              )}
              <button onClick={() => addPanel('review')} className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border border-[var(--color-border)] text-[var(--color-text-muted)] hover:text-[var(--color-text)] hover:bg-[var(--color-bg-tertiary)] transition-colors">
                <Code size={13} /> Review
              </button>
              <button onClick={() => addPanel('editor')} className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border border-[var(--color-border)] text-[var(--color-text-muted)] hover:text-[var(--color-text)] hover:bg-[var(--color-bg-tertiary)] transition-colors">
                <FileCode size={13} /> Editor
              </button>
            </div>
            <p className="text-[11px] text-[var(--color-text-muted)] opacity-60">
              <kbd className="px-1.5 py-0.5 text-[10px] font-mono rounded border border-[var(--color-border)] bg-[var(--color-bg-tertiary)]">{MOD_KEY_PREFIX}K</kbd> for all actions
            </p>
          </div>
        </div>
      )}

      {/* Context Menu */}
      {contextMenu && (
        <ContextMenu
          items={getContextMenuItems(contextMenu.tabId)}
          position={contextMenu.position}
          onClose={() => setContextMenu(null)}
        />
      )}
    </>
  );
});

FlexLayoutContainer.displayName = 'FlexLayoutContainer';
