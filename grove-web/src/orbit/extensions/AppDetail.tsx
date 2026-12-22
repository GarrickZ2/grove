import { useState } from "react";
import { MoreHorizontal, Trash2 } from "lucide-react";
import { decideAppAccess, deleteApp, type AppAccessItem, type GroveApp } from "../../api/apps";
import { ConfirmDialog } from "../../components/Dialogs/ConfirmDialog";
import { MarkdownRenderer } from "../../components/ui";
import { shortenPath } from "../../utils/path";
import { accessText } from "../apps/accessText";
import { changeApp, openApp } from "../apps/openApp";
import { Button, PopoverMenu, Toggle } from "../ui";
import { Alert, Foot, OkLine, Section } from "./detailParts";
import { ExtIcon } from "./parts";

/** An App in Extensions: what it may use, what changed, and opening it. */
export function AppDetail({ app, onChanged }: { app: GroveApp; onChanged: () => Promise<void> }) {
  const [confirming, setConfirming] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const attempt = async (work: () => Promise<unknown>) => {
    try {
      await work();
      setProblem(null);
    } catch (error) {
      setProblem((error as { message?: string }).message || "Something went wrong. Try again.");
    }
    await onChanged();
  };
  const allow = (item: AppAccessItem, on: boolean) => void attempt(() => decideAppAccess(app.id, [item], on));

  return (
    <>
      <div className="oex-dbody oui-scroll">
        <div className="oex-dsec oex-ident">
          <ExtIcon kind="app" name={app.name} large />
          <div className="oex-ident-copy">
            <h2><span className="oui-truncate" title={app.name}>{app.name}</span></h2>
            <p>App · only you</p>
          </div>
        </div>
        {app.description ? <div className="oex-dsec"><p className="oex-desc" style={{ margin: 0 }}>{app.description}</p></div> : null}
        {problem ? <div className="oex-dsec"><Alert title="That didn’t work" detail={problem} /></div> : null}
        {app.error ? (
          <div className="oex-dsec">
            <Alert title={app.version ? "The latest change has an error. The version before it still runs." : "This app doesn’t run yet."} detail={app.error} />
          </div>
        ) : null}
        <Section title="Can use">
          {app.access.length ? (
            <div className="oex-rows">
              {app.access.map((item) => (
                <div key={`${item.kind}:${item.name}`} className="oex-access">
                  <div>
                    <b>{accessText(item)}</b>
                    {item.problem ? <small>{item.problem}</small> : null}
                  </div>
                  {item.state === "unavailable" ? null : (
                    <Toggle checked={item.state === "allowed"} label={accessText(item)} onChange={(on) => allow(item, on)} />
                  )}
                </div>
              ))}
            </div>
          ) : <OkLine>Only its own data</OkLine>}
        </Section>
        {app.changelog ? <Section title="Changelog"><div className="oex-md"><MarkdownRenderer content={app.changelog} /></div></Section> : null}
      </div>
      <Foot note={<span className="oui-truncate" title={app.path}>{shortenPath(app.path)}</span>}>
        <PopoverMenu
          label="More"
          items={[{ id: "delete", icon: Trash2, title: "Delete", description: "Remove the app, its code and its data", onSelect: () => setConfirming(true) }]}
          trigger={({ open, toggle }) => (
            <Button variant="ghost" iconOnly aria-label="More" aria-haspopup="menu" aria-expanded={open} onClick={toggle}><MoreHorizontal /></Button>
          )}
        />
        <Button variant="secondary" onClick={() => changeApp(app)}>Change</Button>
        <Button variant="primary" onClick={() => openApp(app)}>Open</Button>
      </Foot>
      <ConfirmDialog
        isOpen={confirming}
        title={`Delete ${app.name}?`}
        message="This removes the app, its code and everything stored in it. It can’t be undone."
        confirmLabel="Delete"
        onConfirm={() => { setConfirming(false); void attempt(() => deleteApp(app.id)); }}
        onCancel={() => setConfirming(false)}
      />
    </>
  );
}
