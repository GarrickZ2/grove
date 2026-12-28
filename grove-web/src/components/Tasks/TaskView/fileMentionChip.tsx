import { createComposerChip } from "./composerChip";
import { fileChipSpec } from "./chipSpec";

/** Create a non-editable file chip DOM element */
export function createFileChip(
  filePath: string,
  isDir = false,
  displayLabel?: string,
  category?: string,
  favIconUrl?: string,
  projectId?: string,
  accentPalette?: string[],
): HTMLSpanElement {
  return createComposerChip(
    fileChipSpec({ path: filePath, isDir, label: displayLabel, category, favIconUrl, projectId }),
    {
      file: filePath,
      label: displayLabel || undefined,
      category: category || undefined,
      isDir: isDir ? "true" : undefined,
      projectId: category === "Project Root" ? projectId : undefined,
      favIcon: favIconUrl,
    },
    { accentPalette },
  );
}
