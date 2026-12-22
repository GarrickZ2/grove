import { describe, expect, it } from 'vitest';
import type { DiffFile } from '../../api/review';
import { ancestorDirs, buildTree, flattenTree } from './fileTree';

const file = (path: string) => ({ new_path: path, old_path: path }) as DiffFile;
const lines = (rows: ReturnType<typeof flattenTree>) =>
  rows.map((row) => `${' '.repeat(row.depth)}${row.kind === 'input' ? '+' : row.node.name}`);

describe('review file tree', () => {
  const tree = buildTree(['z.ts', 'src/b.ts', 'src/a/deep/x.ts', 'src/a.ts', 'lazy/'].map(file));

  it('lists folders first and merges single-folder chains', () => {
    expect(lines(flattenTree(tree, () => true))).toEqual(['lazy', 'src', ' a/deep', '  x.ts', ' a.ts', ' b.ts', 'z.ts']);
  });

  it('leaves out what is under a closed folder', () => {
    expect(lines(flattenTree(tree, (path) => path !== 'src'))).toEqual(['lazy', 'src', 'z.ts']);
  });

  it('puts the new-file box under its folder, or at the top for the root', () => {
    expect(lines(flattenTree(tree, () => true, { type: 'file', parentPath: 'src/a/deep', depth: 3 }))[3]).toBe('   +');
    expect(lines(flattenTree(tree, () => false, { type: 'file', parentPath: '', depth: 1 }))[0]).toBe('+');
  });

  it('names the folders above a file', () => {
    expect(ancestorDirs('a/b/c.ts')).toEqual(['a', 'a/b']);
    expect(ancestorDirs('c.ts')).toEqual([]);
    expect(ancestorDirs(null)).toEqual([]);
  });
});
