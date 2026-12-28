import type { ReactNode } from "react";
import { AlertTriangle } from "lucide-react";
import { StatusDot } from "../ui";

/* Pieces every Extensions detail pane is built from. */

export function Alert({ title, detail, action }: { title: string; detail: string; action?: ReactNode }) {
  return (
    <div className="oex-alert" role="status">
      <AlertTriangle aria-hidden="true" />
      <div><b>{title}</b><span>{detail}</span></div>
      {action}
    </div>
  );
}

export function OkLine({ children, off = false }: { children: ReactNode; off?: boolean }) {
  return <div className="oex-okline"><StatusDot tone={off ? "off" : "live"} ring={!off} />{children}</div>;
}

export function Section({ title, aside, fill = false, children }: { title: ReactNode; aside?: ReactNode; /** Take the pane's remaining height; the content scrolls by itself. */ fill?: boolean; children: ReactNode }) {
  return (
    <div className={`oex-dsec${fill ? " is-fill" : ""}`}>
      <div className="oex-shead"><h3>{title}</h3>{aside}</div>
      {children}
    </div>
  );
}

export function Foot({ note, children }: { note?: ReactNode; children: ReactNode }) {
  return <div className="oex-dfoot"><span className="oex-dfoot-note">{note}</span>{children}</div>;
}
