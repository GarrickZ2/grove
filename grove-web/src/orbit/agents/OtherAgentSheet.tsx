import { useState } from "react";
import type { CustomAgentServer } from "../../api/config";
import { Block, Button, Group, Row, Sheet, Toggle } from "../ui";
import { ConfirmButton } from "./AgentSheet";
import { parseWhere, slugFor, whereOf } from "./agentWallModel";

interface Form {
  name: string;
  where: string;
  auth: string;
}

/** An agent Grove's catalog doesn't have: started by a command, or reached at a URL. */
export function OtherAgentSheet({ open, server, servers, isDefault, onMakeDefault, onSave, onClose }: {
  open: boolean;
  server: CustomAgentServer | null;
  servers: CustomAgentServer[];
  isDefault: boolean;
  onMakeDefault: (id: string) => void;
  onSave: (next: CustomAgentServer[]) => Promise<void>;
  onClose: () => void;
}) {
  const [form, setForm] = useState<Form | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [openKey, setOpenKey] = useState<string | null>(null);
  const key = open ? (server?.id ?? "new") : null;
  if (key !== openKey) {
    setOpenKey(key);
    setError(null);
    if (key) setForm({ name: server?.name ?? "", where: server ? whereOf(server) : "", auth: server?.auth_header ?? "" });
  }
  const remote = form ? parseWhere(form.where).type === "remote" : false;

  const save = async () => {
    if (!form) return;
    const name = form.name.trim();
    const where = parseWhere(form.where);
    if (!name) { setError("Give it a name."); return; }
    if (where.type === "remote" ? !where.url : !where.command) { setError("Enter the command that starts it, or its URL."); return; }
    const id = server?.id ?? slugFor(name, servers.map(item => item.id));
    const next: CustomAgentServer = {
      id,
      name,
      type: where.type,
      ...(where.type === "remote"
        ? { url: where.url, auth_header: form.auth.trim() || undefined }
        : { command: where.command, args: where.args }),
      acp_protocol_version: server?.acp_protocol_version,
      hidden: server?.hidden,
    };
    setSaving(true);
    try {
      await onSave(server ? servers.map(item => (item.id === server.id ? next : item)) : [...servers, next]);
      onClose();
    } finally {
      setSaving(false);
    }
  };

  if (server?.plugin) {
    return (
      <Sheet open={open} onClose={onClose} label={server.name} title={server.name} description={server.description}>
        <div className="oui-sheet-body oui-scroll oaw-sheet">
          <Group>
            <Row title="Default for new chats">
              {isDefault ? <span className="oaw-chip">Default</span> : <Button size="sm" onClick={() => onMakeDefault(server.id)}>Make default</Button>}
            </Row>
          </Group>
          <Group>
            <Row title={server.type === "remote" ? "Connects to" : "Runs"} description={whereOf(server)} mono />
            <Row title="Added by" description="Turning the plugin off removes it. Its sign-in, if any, comes from the plugin."><span className="oaw-value">{server.plugin.name} plugin</span></Row>
          </Group>
          <div className="oaw-foot">
            <span className="oaw-spacer" />
            <Button variant="ghost" onClick={onClose}>Close</Button>
          </div>
        </div>
      </Sheet>
    );
  }

  return (
    <Sheet open={open} onClose={onClose} label={server ? server.name : "Other agent"} title={server ? server.name : "Other agent"}>
      {form ? (
        <div className="oui-sheet-body oui-scroll oaw-sheet">
          {server ? (
            <Group>
              <Row title="Default for new chats">
                {isDefault ? <span className="oaw-chip">Default</span> : <Button size="sm" onClick={() => onMakeDefault(server.id)}>Make default</Button>}
              </Row>
              <Row title="Show in agent menus">
                <Toggle
                  label="Show in agent menus"
                  checked={!server.hidden}
                  disabled={isDefault}
                  onChange={on => void onSave(servers.map(item => (item.id === server.id ? { ...item, hidden: !on } : item)))}
                />
              </Row>
            </Group>
          ) : null}
          <Group>
            <Block>
              <label className="oaw-field">
                <span>Name</span>
                <input className="oui-field" value={form.name} placeholder="Acme internal" autoFocus={!server} onChange={event => setForm({ ...form, name: event.target.value })} />
              </label>
              <label className="oaw-field">
                <span>Command or URL</span>
                <input className="oui-field oaw-mono" value={form.where} placeholder="my-agent --acp, or wss://agent.example.com/acp" onChange={event => setForm({ ...form, where: event.target.value })} />
              </label>
              {remote ? (
                <label className="oaw-field">
                  <span>Sign-in header</span>
                  <input className="oui-field oaw-mono" value={form.auth} placeholder="Bearer …" onChange={event => setForm({ ...form, auth: event.target.value })} />
                </label>
              ) : null}
            </Block>
          </Group>
          {error ? <p className="oaw-error" role="alert">{error}</p> : null}
          <div className="oaw-foot">
            {server ? (
              <ConfirmButton
                label="Remove"
                confirmLabel="Click again to remove"
                disabled={saving || isDefault}
                onConfirm={() => void onSave(servers.filter(item => item.id !== server.id)).then(onClose)}
              />
            ) : null}
            <span className="oaw-spacer" />
            <Button variant="ghost" onClick={onClose}>Cancel</Button>
            <Button variant="primary" disabled={saving} onClick={() => void save()}>{server ? "Save" : "Add"}</Button>
          </div>
        </div>
      ) : null}
    </Sheet>
  );
}
