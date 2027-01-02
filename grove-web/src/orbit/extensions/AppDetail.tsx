import { useEffect, useState } from "react";
import { ChevronRight, CloudOff, Download, ExternalLink, MonitorX, MoreHorizontal, Rocket, Share2, SlidersHorizontal, Trash2 } from "lucide-react";
import { decideAppAccess, deleteApp, stopSharingApp, type AppAccessItem, type GroveApp } from "../../api/apps";
import { ConfirmDialog } from "../../components/Dialogs/ConfirmDialog";
import { MarkdownRenderer } from "../../components/ui";
import { shortenPath } from "../../utils/path";
import { accessText } from "../apps/accessText";
import { appInstalled, installApp, uninstallApp, updateInstalled } from "../apps/appInstall";
import { AppReleaseDialog } from "../apps/AppRelease";
import { AppSharePanel } from "../apps/AppShare";
import { openApp } from "../apps/openApp";
import { Button, PopoverMenu, Toggle, usePopover } from "../ui";
import { Alert, Foot, OkLine, Section } from "./detailParts";
import { ExtIcon } from "./parts";

/** An App in Extensions: what it may use, who can use it, and everything the user does with it. */
export function AppDetail({ app, onChanged }: { app: GroveApp; onChanged: () => Promise<void> }) {
  const [confirming, setConfirming] = useState<"delete" | "stop" | null>(null);
  const [reviewing, setReviewing] = useState(false);
  const { open: linksOpen, setOpen: setSharing, toggle: toggleSharing, rootRef: shareRef } = usePopover();
  /** Null where Apps can't be installed: outside Grove's own window on a Mac. */
  const [installed, setInstalled] = useState<boolean | null>(null);
  const [justInstalled, setJustInstalled] = useState(false);
  useEffect(() => {
    let alive = true;
    void appInstalled(app.id).then((next) => { if (alive) setInstalled(next); });
    return () => { alive = false; };
  }, [app.id]);
  const { id, name, icon } = app;
  useEffect(() => { if (installed) void updateInstalled({ id, name, icon }); }, [installed, id, name, icon]);
  const [problem, setProblem] = useState<string | null>(null);
  const attempt = async (work: () => Promise<unknown>) => {
    try {
      await work();
      setProblem(null);
    } catch (error) {
      // The desktop shell rejects with plain text.
      setProblem(typeof error === "string" ? error : (error as { message?: string }).message || "Something went wrong. Try again.");
    }
    await onChanged();
  };


  const { sharing } = app;
  const shared = sharing.releasedAt !== null;
  /** Nobody else has what it is now. */
  const toRelease = !shared || sharing.unreleased;
  const asked = !sharing.unsupported && app.version !== null && sharing.requested !== null;
  const install = (on: boolean) => void attempt(async () => {
    await (on ? installApp(app) : uninstallApp(app.id));
    setInstalled(on);
    setJustInstalled(on);
  });

  return (
    <>
      <div className="oex-dbody oui-scroll">
        <div className="oex-dsec oex-ident">
          <ExtIcon kind="app" name={app.name} image={app.icon} large />
          <div className="oex-ident-copy">
            <h2><span className="oui-truncate" title={app.name}>{app.name}</span></h2>
            <p>App · {shared ? "Shared" : "Only you"}</p>
          </div>
        </div>
        {app.description ? <div className="oex-dsec"><p className="oex-desc" style={{ margin: 0 }}>{app.description}</p></div> : null}
        {problem ? <div className="oex-dsec"><Alert title="That didn’t work" detail={problem} /></div> : null}
        {app.error ? (
          <div className="oex-dsec">
            <Alert title={app.version ? "The latest change has an error. The version before it still runs." : "This app doesn’t run yet."} detail={app.error} />
          </div>
        ) : null}
        {asked || (shared && sharing.unreleased) ? (
          <div className="oex-dsec">
            <div className="oex-alert" role="status">
              <Rocket aria-hidden="true" />
              <div>
                <b>{shared ? "New version not released" : "Ready to release"}</b>
                <span>{sharing.requested || (shared ? "People you shared with still use the version before it." : "Nobody else can use it until you release it.")}</span>
              </div>
            </div>
          </div>
        ) : null}
        <Section title="Can use">
          <AppPermissions key={app.id} app={app} attempt={attempt} />
        </Section>
        {app.changelog ? <Section title="Changelog"><div className="oex-md oex-changelog oui-scroll" tabIndex={0} role="region" aria-label="Changelog"><MarkdownRenderer content={app.changelog} /></div></Section> : null}
      </div>
      <Foot note={justInstalled ? <span role="status">Installed in Applications</span> : <span className="oui-truncate" title={app.path}>{shortenPath(app.path)}</span>}>
        <PopoverMenu
          label="More"
          items={[
            ...(shared && !toRelease && !sharing.unsupported ? [{ id: "access", icon: SlidersHorizontal, title: "Shared access", description: "Roles, folders and network", onSelect: () => setReviewing(true) }] : []),
            ...(shared ? [{ id: "stop", icon: CloudOff, title: "Take down", description: "End every link; the data stays", onSelect: () => setConfirming("stop") }] : []),
            ...(installed ? [{ id: "uninstall", icon: MonitorX, title: "Remove from this Mac", description: "Remove its icon from Applications", onSelect: () => install(false) }] : []),
            { id: "delete", icon: Trash2, title: "Delete", description: "Remove the app, its code and its data", onSelect: () => setConfirming("delete") },
          ]}
          trigger={({ open, toggle }) => (
            <Button variant="ghost" size="sm" iconOnly aria-label="More" aria-haspopup="menu" aria-expanded={open} onClick={toggle}><MoreHorizontal /></Button>
          )}
        />
        {installed === false ? <Button variant="secondary" size="sm" onClick={() => install(true)}><Download />Install locally</Button> : null}
        {toRelease ? (
          <Button
            variant="secondary"
            size="sm"
            disabled={sharing.unsupported !== null || app.version === null}
            title={sharing.unsupported ?? undefined}
            onClick={() => setReviewing(true)}
          >
            <Rocket />Release
          </Button>
        ) : null}
        {shared ? (
          <span ref={shareRef} className="oui-pop-anchor">
            <Button variant="secondary" size="sm" disabled={sharing.unsupported !== null} title={sharing.unsupported ?? undefined} aria-expanded={linksOpen} onClick={toggleSharing}>
              <Share2 />Share
            </Button>
            {linksOpen ? <AppSharePanel app={app} /> : null}
          </span>
        ) : null}
        <Button variant="primary" size="sm" onClick={() => openApp(app)}><ExternalLink />Open</Button>
      </Foot>
      <ConfirmDialog
        isOpen={confirming === "stop"}
        title={`Take down ${app.name}?`}
        message="Every link ends and people lose access. What they added stays in the app."
        confirmLabel="Take down"
        onConfirm={() => { setConfirming(null); void attempt(() => stopSharingApp(app.id)); }}
        onCancel={() => setConfirming(null)}
      />
      {reviewing ? (
        <AppReleaseDialog
          app={app}
          onClose={() => { setReviewing(false); void onChanged(); }}
          onReleased={() => { setReviewing(false); void onChanged().then(() => setSharing(true)); }}
        />
      ) : null}
      <ConfirmDialog
        isOpen={confirming === "delete"}
        title={`Delete ${app.name}?`}
        message="This removes the app, its code and everything stored in it. It can’t be undone."
        confirmLabel="Delete"
        onConfirm={() => {
          setConfirming(null);
          void attempt(async () => {
            await deleteApp(app.id);
            if (installed) await uninstallApp(app.id);
          });
        }}
        onCancel={() => setConfirming(null)}
      />
    </>
  );
}

const permissionGroups: Record<AppAccessItem["kind"], string> = {
  network: "Web access",
  microphone: "System permissions",
  folder: "Files and folders",
  command: "Command execution",
  schedule: "Background schedules",
};

function AppPermissions({ app, attempt }: {
  app: GroveApp;
  attempt: (work: () => Promise<unknown>) => Promise<void>;
}) {
  const [expanded, setExpanded] = useState<AppAccessItem["kind"] | null>(
    app.access.find(item => item.kind === "command")?.kind ?? app.access[0]?.kind ?? null,
  );
  const [saving, setSaving] = useState(false);
  const save = async (work: () => Promise<unknown>) => {
    setSaving(true);
    try {
      await attempt(work);
    } finally {
      setSaving(false);
    }
  };

  const groups = Object.entries(permissionGroups).map(([key, title]) => {
    const kind = key as AppAccessItem["kind"];
    const items = app.access.filter(item => item.kind === kind);
    const automatic = app.accessGroups?.[kind] === true;
    if (!items.length && !automatic) return null;
    const available = items.filter(item => item.state !== "unavailable");
    const allowed = items.filter(item => item.state === "allowed").length;
    const open = expanded === kind;
    const decide = (allow: boolean, future: boolean) =>
      save(() => decideAppAccess(app.id, allow ? available : [], allow, { kind, future }));

    return (
      <section key={kind} aria-label={title} className="oex-permission-group">
        <div className="oex-permission-head">
          <button type="button" className="oex-permission-title" aria-expanded={open}
            onClick={() => setExpanded(open ? null : kind)}>
            <ChevronRight size={15} aria-hidden="true" />
            {title}
            <span>{allowed}/{items.length} allowed</span>
            {automatic && <span>New items allowed</span>}
          </button>
          <div className="oex-permission-actions">
            <Button size="sm" disabled={saving || !available.length} onClick={() => decide(true, false)}>Allow current</Button>
            <Button size="sm" disabled={saving || !available.length} onClick={() => decide(true, true)}>Always allow</Button>
            <Button size="sm" variant="ghost" disabled={saving} onClick={() => decide(false, false)}>Revoke all</Button>
          </div>
        </div>
        {open && (
          <>
            {kind === "command" && <p className="oex-desc">
              Commands run as you. They can access files, connect to the network and start other programs.
            </p>}
            {items.length > 0 && (
              <div className="oex-permissions oui-scroll" role="region" aria-label={title} tabIndex={0}>
                {items.map(item => (
                  <div key={item.name} className="oex-access">
                    <div>
                      <b>{accessText(item)}</b>
                      {item.kind === "command" && item.state !== "unavailable" && (
                        <small className="oex-command-path" title={item.value}>{item.value}</small>
                      )}
                      {item.problem && <small>{item.problem}</small>}
                    </div>
                    {item.state !== "unavailable" && (
                      <Toggle checked={item.state === "allowed"} disabled={saving}
                        label={item.kind === "command" ? `Run ${item.value}` : accessText(item)}
                        onChange={on => save(() => decideAppAccess(app.id, [item], on))} />
                    )}
                  </div>
                ))}
              </div>
            )}
          </>
        )}
      </section>
    );
  });
  if (!groups.some(Boolean)) return <OkLine>Only its own data</OkLine>;
  return (
    <>
      <p className="oex-desc">Allow current requires approval for new items. Always allow includes future requests in this group.</p>
      <div className="oex-rows">{groups}</div>
    </>
  );
}
