import { useCallback, useEffect, useMemo, useState } from "react";
import { AppWindow, Blocks, FolderGit2, PackagePlus, Plus, Server } from "lucide-react";
import type { ExtensionArtifact, ManagedMcpServer } from "../../api/extensions";
import { listPlugins, type Plugin } from "../../api/plugins";
import { useProject } from "../../context";
import { useCommand } from "../../keyboard";
import { useExtensionsData } from "../../components/Skills/useExtensionsData";
import { useExtensionCatalog } from "../../components/Skills/useExtensionCatalog";
import { useMcpBuddyTargets } from "../../components/Skills/useMcpBuddyTargets";
import { AddSourceDialog } from "../../components/Skills/AddSourceDialog";
import { AddMcpDialog, McpManagementDrawer } from "../../components/Skills/McpManagement";
import { AddPluginDialog } from "../../components/Config/AddPluginDialog";
import { PluginDetailDialog } from "../../components/Config/PluginDetailDialog";
import { Button, OrbitPage, OrbitPageHeader, PopoverMenu, Segmented, useNow, type PageHue } from "../ui";
import { CatalogView } from "./CatalogView";
import { SourcesView } from "./SourcesView";
import { AgentsView } from "./AgentsView";
import { OWN_APP_PROMPT } from "../apps/appStarters";
import { startApp } from "../apps/openApp";
import { useApps } from "../apps/useApps";
import type { DetailContext } from "./ExtensionDetail";
import "./orbit-extensions.css";

type ViewId = "catalog" | "sources" | "agents";

/** At most one of these. */
interface Focus { recordKey?: string; pluginId?: string; source?: string }

/** Relative "synced" times re-render on this cadence. */
const CLOCK_MS = 60_000;
/** Set by "Open in Extensions" on a chat's MCP warning. */
const WARNING_SEARCH_KEY = "grove:mcp-warning-search";

const HUE: PageHue = {
  from: "#a5b4fc",
  to: "#4338ca",
  strong: "rgb(67 56 202 / 75%)",
  glow: "color-mix(in oklab, #6366f1 13%, transparent)",
};

export function OrbitExtensionsPage() {
  const { selectedProject } = useProject();
  const projectPath = selectedProject?.path ?? null;
  const data = useExtensionsData();
  const catalog = useExtensionCatalog({ sources: data.sources, refreshToken: data.refreshToken });
  const buddies = useMcpBuddyTargets();
  const apps = useApps();
  const now = useNow(CLOCK_MS);
  const [view, setView] = useState<ViewId>("catalog");
  const [initialSearch] = useState(() => sessionStorage.getItem(WARNING_SEARCH_KEY) ?? "");
  useEffect(() => { sessionStorage.removeItem(WARNING_SEARCH_KEY); }, []);

  const [sourceDialog, setSourceDialog] = useState<"git" | "local" | null>(null);
  const [showAddPlugin, setShowAddPlugin] = useState(false);
  const [showAddMcp, setShowAddMcp] = useState(false);
  const [mcpSetup, setMcpSetup] = useState<ExtensionArtifact | null>(null);
  const [managedPlugin, setManagedPlugin] = useState<Plugin | null>(null);
  const [detailRevision, setDetailRevision] = useState(0);
  const [searchConsumed, setSearchConsumed] = useState(false);
  // What to open: an item just added, or one picked in a source's "Provides"
  // list. Each new focus starts its view afresh, without old filters.
  const [focus, setFocus] = useState<Focus & { seq: number }>({ seq: 0 });
  const show = useCallback((next: ViewId, target: Focus) => {
    setFocus((current) => ({ ...target, seq: current.seq + 1 }));
    setSearchConsumed(true);
    setView(next);
  }, []);

  useCommand("skills.tab.explore", () => setView("catalog"), []);
  useCommand("skills.tab.sources", () => setView("sources"), []);
  useCommand("skills.tab.agents", () => setView("agents"), []);
  useCommand("skills.source.add", () => setSourceDialog("git"), []);

  const { reload, installPlugin } = catalog;
  const openPluginReview = useCallback(async (id: string) => {
    const plugin = (await listPlugins().catch(() => [])).find((p) => p.id === id);
    if (plugin) setManagedPlugin(plugin);
  }, []);
  const { refreshSources, refreshAfterInstall, refreshAgents, bumpCatalog } = data;
  const silentReload = useCallback(() => { void reload({ silent: true }); }, [reload]);
  const sourcesChanged = useCallback(async () => { await refreshSources(); bumpCatalog(); }, [refreshSources, bumpCatalog]);

  const mcpAdded = useCallback(async (server?: ManagedMcpServer) => {
    setShowAddMcp(false);
    if (server) show("catalog", { recordKey: `mcp/${server.repo_key}/${server.repo_path}` });
    await sourcesChanged();
  }, [show, sourcesChanged]);

  const context = useMemo<DetailContext>(() => ({
    enabledAgents: data.enabledAgents,
    agentOptions: catalog.agentOptions,
    buddies,
    installed: data.installed,
    projectPath,
    sourcesByName: catalog.sourcesByName,
    now,
    onCatalogChanged: silentReload,
    onSkillsChanged: refreshAfterInstall,
    onOpenMcpSetup: setMcpSetup,
    onManagePlugin: setManagedPlugin,
    onInstallPlugin: (item) => { void installPlugin(item).then((id) => { if (id) void openPluginReview(id); }); },
    installingKey: catalog.busyKey,
    revision: detailRevision,
  }), [detailRevision, buddies, catalog.agentOptions, catalog.busyKey, catalog.sourcesByName, data.enabledAgents, data.installed, installPlugin, now, openPluginReview, projectPath, refreshAfterInstall, silentReload]);

  const enabledCount = data.enabledAgents.length;

  return (
    <OrbitPage
      className="oex"
      hue={HUE}
      overlays={(
        <>
          {/* Legacy dialogs, reused as they are. */}
          <AddSourceDialog isOpen={sourceDialog !== null} editingSource={null} initialSourceType={sourceDialog ?? "git"} onClose={() => setSourceDialog(null)} onSaved={async (name) => { setSourceDialog(null); await sourcesChanged(); show("sources", { source: name }); }} />
          {showAddPlugin && <AddPluginDialog onClose={(id) => { setShowAddPlugin(false); bumpCatalog(); if (id) show("catalog", { pluginId: id }); }} onReview={(id) => { setShowAddPlugin(false); bumpCatalog(); show("catalog", { pluginId: id }); void openPluginReview(id); }} />}
          {showAddMcp && <AddMcpDialog projectPath={projectPath} onClose={mcpAdded} onCreated={mcpAdded} />}
          {mcpSetup && <McpManagementDrawer artifact={mcpSetup} agents={catalog.agentOptions} projectPath={projectPath} onClose={() => { setMcpSetup(null); setDetailRevision((value) => value + 1); silentReload(); }} onSaved={silentReload} />}
          {managedPlugin && <PluginDetailDialog plugin={managedPlugin} onClose={() => { setManagedPlugin(null); setDetailRevision((value) => value + 1); silentReload(); }} onDeleted={async () => { setManagedPlugin(null); await refreshAfterInstall(); silentReload(); }} />}
        </>
      )}
    >
      <OrbitPageHeader
        raised
        icon={Blocks}
        title="Extensions"
        actions={(
          <>
            <Segmented
              ariaLabel="View"
              value={view}
              onChange={(next) => { setView(next); setFocus((current) => ({ seq: current.seq })); setSearchConsumed(true); }}
              options={[
                { value: "catalog", label: "Catalog", count: data.isLoading || catalog.loading || apps.loading ? undefined : catalog.records.length + apps.apps.length },
                { value: "sources", label: "Sources", count: data.isLoading ? undefined : data.sources.length },
                { value: "agents", label: "Agents", count: data.isLoading ? undefined : enabledCount },
              ]}
            />
            <PopoverMenu
              label="Add"
              items={[
                { id: "app", icon: AppWindow, title: "App", description: "Ask an agent to make a small tool for you", onSelect: () => startApp(OWN_APP_PROMPT) },
                { id: "source", icon: FolderGit2, title: "Source", description: "Scan a Git repo or folder for skills and plugins", onSelect: () => setSourceDialog("git") },
                { id: "mcp", icon: Server, title: "MCP server", description: "Connect a local command or remote URL", onSelect: () => setShowAddMcp(true) },
                { id: "plugin", icon: PackagePlus, title: "Plugin", description: "Install a Grove plugin or load one in development", onSelect: () => setShowAddPlugin(true) },
              ]}
              trigger={({ open, toggle }) => (
                <Button variant="primary" aria-haspopup="menu" aria-expanded={open} onClick={toggle}><Plus />Add</Button>
              )}
            />
          </>
        )}
      />

      {view === "catalog" ? (
        <CatalogView
          key={focus.seq}
          records={catalog.records}
          apps={apps.apps}
          appsLoading={apps.loading}
          appsError={apps.error}
          onAppsChanged={apps.reload}
          loading={catalog.loading}
          error={catalog.error}
          onRetry={() => { void reload(); void apps.reload(); }}
          agents={data.agents}
          buddies={buddies}
          context={context}
          initialSearch={searchConsumed ? "" : initialSearch}
          initialSelectedKey={focus.recordKey ?? null}
          initialPluginId={focus.pluginId ?? null}
          onAddSource={() => setSourceDialog("git")}
        />
      ) : view === "sources" ? (
        <SourcesView
          key={focus.seq}
          sources={data.sources}
          records={catalog.records}
          recordsLoading={catalog.loading}
          now={now}
          onRefresh={sourcesChanged}
          onAddSource={() => setSourceDialog("git")}
          initialSelectedName={focus.source ?? null}
          onOpenRecord={(key) => show("catalog", { recordKey: key })}
        />
      ) : (
        <AgentsView agents={data.agents} installed={data.installed} onRefresh={refreshAgents} />
      )}
    </OrbitPage>
  );
}
