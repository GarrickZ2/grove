import type { DiffFile } from '../../api/review';

export interface DirNode {
  name: string;
  path: string;
  children: (DirNode | FileNode)[];
}

export interface FileNode {
  name: string;
  path: string;
  file: DiffFile;
}

/** One line of the file tree. `input` is the box that names a new planned file. */
export type TreeRow =
  | { kind: 'dir'; node: DirNode; depth: number; expanded: boolean }
  | { kind: 'file'; node: FileNode; depth: number }
  | { kind: 'input'; type: 'file' | 'directory'; depth: number };

function isDirNode(n: DirNode | FileNode): n is DirNode {
  return 'children' in n;
}

/** `a/b/c.ts` → `a`, `a/b`. */
export function ancestorDirs(path: string | null): string[] {
  if (!path) return [];
  const parts = path.split('/').slice(0, -1);
  return parts.map((_, i) => parts.slice(0, i + 1).join('/'));
}

/** The lines the tree shows, in order: children of closed folders are left out. */
export function flattenTree(
  tree: (DirNode | FileNode)[],
  isExpanded: (dirPath: string) => boolean,
  creating: { type: 'file' | 'directory'; parentPath: string; depth: number } | null = null,
): TreeRow[] {
  const rows: TreeRow[] = [];
  if (creating?.parentPath === '') rows.push({ kind: 'input', type: creating.type, depth: 0 });
  const walk = (nodes: (DirNode | FileNode)[], depth: number) => {
    for (const node of nodes) {
      if (!isDirNode(node)) {
        rows.push({ kind: 'file', node, depth });
        continue;
      }
      const expanded = isExpanded(node.path);
      rows.push({ kind: 'dir', node, depth, expanded });
      if (!expanded) continue;
      if (creating?.parentPath === node.path) {
        rows.push({ kind: 'input', type: creating.type, depth: creating.depth });
      }
      walk(node.children, depth + 1);
    }
  };
  walk(tree, 0);
  return rows;
}

/** Build a tree of directories and files from flat DiffFile list */
export function buildTree(files: DiffFile[]): (DirNode | FileNode)[] {
  const root: DirNode = { name: '', path: '', children: [] };
  const dirs = new Map<string, DirNode>();

  for (const file of files) {
    const rawPath = file.new_path;
    const isDirPlaceholder = rawPath.endsWith('/');
    const parts = rawPath.replace(/\/$/, '').split('/');
    let current = root;

    for (let i = 0; i < parts.length - 1; i++) {
      const dirName = parts[i];
      const dirPath = parts.slice(0, i + 1).join('/');
      let existing = dirs.get(dirPath);
      if (!existing) {
        existing = { name: dirName, path: dirPath, children: [] };
        dirs.set(dirPath, existing);
        current.children.push(existing);
      }
      current = existing;
    }

    if (isDirPlaceholder) {
      const dirName = parts[parts.length - 1];
      const dirPath = parts.join('/');
      if (!dirs.has(dirPath)) {
        const dir: DirNode = { name: dirName, path: dirPath, children: [] };
        dirs.set(dirPath, dir);
        current.children.push(dir);
      }
    } else {
      current.children.push({
        name: parts[parts.length - 1],
        path: file.new_path,
        file,
      });
    }
  }

  // Sort: dirs first, then files, alphabetically
  const sortNodes = (nodes: (DirNode | FileNode)[]) => {
    nodes.sort((a, b) => {
      const aIsDir = isDirNode(a) ? 0 : 1;
      const bIsDir = isDirNode(b) ? 0 : 1;
      if (aIsDir !== bIsDir) return aIsDir - bIsDir;
      return a.name.localeCompare(b.name);
    });
    for (const n of nodes) {
      if (isDirNode(n)) sortNodes(n.children);
    }
  };
  sortNodes(root.children);

  // Collapse single-child directories
  const collapse = (nodes: (DirNode | FileNode)[]): (DirNode | FileNode)[] => {
    return nodes.map((n) => {
      if (!isDirNode(n)) return n;
      n.children = collapse(n.children);
      // If this dir has exactly one child which is also a dir, merge them
      if (n.children.length === 1 && isDirNode(n.children[0])) {
        const child = n.children[0];
        return { ...child, name: `${n.name}/${child.name}` };
      }
      return n;
    });
  };

  return collapse(root.children);
}
