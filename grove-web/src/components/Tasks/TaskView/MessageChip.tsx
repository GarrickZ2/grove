import { useTheme } from "../../../context";
import { openExternalUrl } from "../../../utils/openExternal";
import { ChipContent } from "./ChipContent";
import type { ChipSpec } from "./chipSpec";

/** An inline chip in a sent message. */
export function MessageChip({ spec }: { spec: ChipSpec }) {
  const { theme } = useTheme();
  const content = <ChipContent spec={spec} accentPalette={theme.accentPalette} />;
  return spec.url
    ? <button type="button" className="message-chip" title={spec.title} onClick={() => openExternalUrl(spec.url!)}>{content}</button>
    : <span className="message-chip" title={spec.title}>{content}</span>;
}
