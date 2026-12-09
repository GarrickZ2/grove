import { createContext } from "react";

/** File links inside this subtree open through this handler when a Markdown
 *  renderer is given none of its own (e.g. a Buddy conversation's messages).
 *  Resolves whether the file was opened. */
export const FileLinkContext = createContext<((filePath: string, line?: number) => Promise<boolean>) | undefined>(undefined);
