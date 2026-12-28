import { createElement, useState } from "react";
import { ListChecks, Palette, Paperclip } from "lucide-react";
import { agentIconComponent } from "../../../utils/agentIcon";
import { getProjectStyle } from "../../../utils/projectStyle";
import { iconUrlForFile } from "../../ui/iconUrl";
import { clipChipLabel, type ChipIcon, type ChipSpec } from "./chipSpec";

function faviconOf(url: string): string {
  try {
    return `https://www.google.com/s2/favicons?sz=32&domain=${new URL(url).hostname}`;
  } catch {
    return "";
  }
}

/** The first of `sources` that loads; nothing when none does (offline). */
function IconImage({ sources }: { sources: string[] }) {
  const [index, setIndex] = useState(0);
  const src = sources[index];
  return src ? <img src={src} alt="" width={13} height={13} onError={() => setIndex(index + 1)} /> : null;
}

function Icon({ icon, accentPalette }: { icon: ChipIcon; accentPalette?: string[] }) {
  switch (icon.kind) {
    case "agent":
      return createElement(agentIconComponent(icon.agent), { size: 13 });
    case "file":
      return <IconImage sources={[icon.favIconUrl ?? "", iconUrlForFile(icon.name, { isFolder: icon.isDir })].filter(Boolean)} />;
    case "favicon":
      return <IconImage sources={[faviconOf(icon.url)].filter(Boolean)} />;
    case "project": {
      const { color, Icon: ProjectIcon } = getProjectStyle(icon.id, accentPalette);
      return <span className="message-chip-project" style={{ background: color.bg, color: color.fg }}><ProjectIcon width={9} height={9} /></span>;
    }
    case "task":
      return <ListChecks size={13} aria-hidden="true" />;
    case "sketch":
      return <Palette size={13} aria-hidden="true" />;
    case "attachment":
      return <Paperclip size={12} aria-hidden="true" />;
  }
}

/** The inside of every inline chip: an optional verb, an icon and a name. */
export function ChipContent({ spec, accentPalette }: { spec: ChipSpec; accentPalette?: string[] }) {
  return (
    <>
      {spec.verb && <span className="message-chip-verb">{spec.verb}</span>}
      {spec.icon && <Icon icon={spec.icon} accentPalette={accentPalette} />}
      <span className="message-chip-label">{clipChipLabel(spec.label)}</span>
    </>
  );
}
