import { useCallback, useEffect, useState } from "react";
import { Check, CircleStop, Copy, Link2, Trash2, UserCog, UserMinus } from "lucide-react";
import {
  createAppLink, deleteAppLink, listAppLinks, removeAppVisitor, setAppLinkAddress, setAppVisitorRole, stopAppLink, subscribeAppEvents,
  type AppLink, type AppLinks, type GroveApp,
} from "../../api/apps";
import { AgentAvatar } from "../../components/Review/AgentAvatar";
import { AddressFooter } from "../../components/Share/SharePopover";
import { copyText, untilText } from "../../components/Share/shareFormat";
import { Button, PanelMenuButton, Segmented } from "../ui";
import "../../components/Share/share.css";
import "./app-share.css";

const messageOf = (error: unknown) => (error as { message?: string } | null)?.message || "Something went wrong. Try again.";

type Role = { name: string; label: string };

/** Links to one App: make one, see who came in, change what they are, end it. */
export function AppSharePanel({ app }: { app: GroveApp }) {
  // Only the roles let in can be handed out. A label may be gone from a newer version.
  const roles: Role[] = app.sharing.allowed.map((name) => ({ name, label: app.sharing.roles.find((role) => role.name === name)?.label ?? name }));
  const [chosen, setChosen] = useState<string | null>(null);
  const role = roles.find(({ name }) => name === chosen)?.name ?? roles[0]?.name ?? "";
  const [who, setWho] = useState<"one" | "anyone">("one");
  const [expiry, setExpiry] = useState<"1" | "7" | "30" | "never">("7");
  const [data, setData] = useState<AppLinks | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [editingAddress, setEditingAddress] = useState(false);

  const refresh = useCallback(() => listAppLinks(app.id).then(setData, (reason) => setError(messageOf(reason))), [app.id]);
  useEffect(() => {
    void refresh();
    // Another Grove on this computer may be the one people come in through.
    const timer = window.setInterval(() => void refresh(), 5000);
    const stop = subscribeAppEvents((event) => { if (!event || (event.app === app.id && event.change === "release")) void refresh(); });
    return () => { window.clearInterval(timer); stop(); };
  }, [app.id, refresh]);

  const attempt = async (work: () => Promise<unknown>) => {
    setError(null);
    try { await work(); } catch (reason) { setError(messageOf(reason)); }
    await refresh();
  };
  const create = async () => {
    setBusy(true);
    await attempt(async () => {
      const made = createAppLink(app.id, { role, expiresInDays: expiry === "never" ? null : Number(expiry), maxPeople: who === "one" ? 1 : null });
      // Claim the clipboard during the click; the link arrives a moment later.
      const clipboard = copyText(made.then(({ url }) => url));
      await made;
      if (!(await clipboard)) throw new Error("Couldn't copy. Copy it from the list below.");
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1400);
    });
    setBusy(false);
  };

  const links = data?.links ?? [];
  return (
    <div className="oui-pop share-pop" role="dialog" aria-label={`Share ${app.name}`}>
      <div className="share-head"><b className="oui-truncate">Share {app.name}</b></div>
      <div className="share-form">
        <div className="share-row">
          <span>Role</span>
          {roles.length > 3 ? (
            <select className="oui-field" aria-label="Role" value={role} onChange={(event) => setChosen(event.target.value)}>
              {roles.map(({ name, label }) => <option key={name} value={name}>{label}</option>)}
            </select>
          ) : (
            <Segmented size="sm" ariaLabel="Role" value={role} onChange={setChosen} options={roles.map(({ name, label }) => ({ value: name, label }))} />
          )}
        </div>
        <div className="share-row">
          <span>Who</span>
          <Segmented size="sm" ariaLabel="Who can open it" value={who} onChange={setWho} options={[{ value: "one", label: "One person" }, { value: "anyone", label: "Anyone" }]} />
        </div>
        <div className="share-row">
          <span>Expires</span>
          <Segmented
            size="sm"
            ariaLabel="Expires after"
            value={expiry}
            onChange={setExpiry}
            options={[{ value: "1", label: "1 day" }, { value: "7", label: "7 days" }, { value: "30", label: "30 days" }, { value: "never", label: "Never" }]}
          />
        </div>
        <Button variant="primary" className="share-copy" disabled={busy || !role} onClick={() => void create()}>
          {copied ? <Check aria-hidden="true" /> : <Link2 aria-hidden="true" />}{busy ? "Creating…" : copied ? "Link copied" : "Create link"}
        </Button>
        {error ?? data?.problem ? <p className="share-notice is-error" role="alert">{error ?? data?.problem}</p> : null}
      </div>
      {links.length ? (
        <div className="share-links">
          <div className="share-links-title">Links · {links.length}</div>
          <div className="share-links-list">
            {links.map((link) => <AppLinkRow key={link.token} app={app.id} link={link} roles={roles} attempt={attempt} />)}
          </div>
        </div>
      ) : null}
      <AddressFooter data={data} editing={editingAddress} onEdit={setEditingAddress} onSave={(address) => { setAppLinkAddress(address); void refresh(); }} />
    </div>
  );
}

function AppLinkRow({ app, link, roles, attempt }: {
  app: string;
  link: AppLink;
  roles: Role[];
  attempt: (work: () => Promise<unknown>) => Promise<void>;
}) {
  const [expanded, setExpanded] = useState(false);
  const [copied, setCopied] = useState(false);
  const labelOf = (name: string) => roles.find((role) => role.name === name)?.label ?? name;
  const ended = link.state === "expired" ? "Expired" : link.state === "revoked" ? "Stopped" : null;
  const facts = [
    labelOf(link.role),
    link.maxPeople === 1 ? "One person" : null,
    ended ?? (link.expiresAt ? `Expires ${untilText(link.expiresAt)}` : "Never expires"),
  ].filter(Boolean).join(" · ");
  const copy = async () => {
    if (!(await copyText(link.url))) return;
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1400);
  };
  return (
    <div className={`share-link${ended ? " is-ended" : ""}`}>
      <div className="share-link-main">
        <button type="button" className="share-link-body" aria-expanded={expanded} disabled={!link.visitors.length} onClick={() => setExpanded((value) => !value)}>
          <span className="share-avatars" aria-hidden="true">
            {link.visitors.slice(0, 3).map((visitor) => <AgentAvatar key={visitor.id} agent={visitor.name} size={22} person className="share-avatar" />)}
            {link.visitors.length ? null : <span className="share-avatar is-empty">?</span>}
          </span>
          <span className="share-link-text">
            <b>{link.visitors.length ? link.visitors.map((visitor) => visitor.name).join(", ") : link.people ? "Nobody left" : "Not opened yet"}</b>
            <span>{facts}</span>
          </span>
        </button>
        {ended ? null : (
          <button type="button" className="share-icon" title="Copy link" aria-label="Copy link" onClick={() => void copy()}>
            {copied ? <Check size={14} /> : <Copy size={14} />}
          </button>
        )}
        <PanelMenuButton
          portal
          label="Link actions"
          items={[
            ...(ended ? [] : [{ id: "stop", label: "Stop link", icon: CircleStop, onSelect: () => void attempt(() => stopAppLink(app, link.token)) }]),
            { id: "delete", label: "Delete", icon: Trash2, danger: true, onSelect: () => void attempt(() => deleteAppLink(app, link.token)) },
          ]}
        />
      </div>
      {expanded && link.visitors.length ? (
        <ul className="share-visitors">
          {link.visitors.map((visitor) => (
            <li key={visitor.id} className="share-visitor">
              <AgentAvatar agent={visitor.name} size={22} person className="share-avatar" />
              <span className="share-visitor-name"><b>{visitor.name}</b><span>{labelOf(visitor.role)}</span></span>
              <PanelMenuButton
                portal
                label={`${visitor.name}: role and access`}
                items={[
                  ...roles.filter((role) => role.name !== visitor.role).map((role) => ({
                    id: `role:${role.name}`, label: `Change to ${role.label}`, icon: UserCog, onSelect: () => void attempt(() => setAppVisitorRole(app, visitor.id, role.name)),
                  })),
                  { id: "remove", label: "Remove", icon: UserMinus, danger: true, onSelect: () => void attempt(() => removeAppVisitor(app, visitor.id)) },
                ]}
              />
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
