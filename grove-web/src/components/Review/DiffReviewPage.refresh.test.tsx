import { act, useId } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getDiffStats, getFileContent, getSingleFileDiff, type DiffFile, type DiffStatsResult } from '../../api/review';
import { getCommits, getReviewComments, getTask, getTaskDirEntries, getTaskFiles } from '../../api/tasks';
import { DiffReviewPage } from './DiffReviewPage';

vi.mock('../../api/review', () => ({ getDiffStats: vi.fn(), getFileContent: vi.fn(), getSingleFileDiff: vi.fn() }));
vi.mock('../../api/tasks', () => ({
  getCommits: vi.fn(), getReviewComments: vi.fn(), getTask: vi.fn(), getTaskFiles: vi.fn(), getTaskDirEntries: vi.fn(),
}));
vi.mock('../../hooks', () => ({ useIsMobile: () => ({ isMobile: false }) }));
vi.mock('../../keyboard', () => ({ useKeyboardScope: () => {}, useCommand: () => {}, useContextKey: () => {} }));
vi.mock('./FileTreeSidebar', () => ({
  FileTreeSidebar: ({ files, onSelectFile }: { files: DiffFile[]; onSelectFile: (path: string) => void }) => (
    <>{files.map((f) => <button key={f.new_path} data-pick={f.new_path} onClick={() => onSelectFile(f.new_path)}>+{f.additions}</button>)}</>
  ),
}));
vi.mock('./DiffFileView', () => ({
  resetGlobalMatchIndex: () => {},
  DiffFileView: function View({ file, fullFileContent, onRequestFullFile }: { file: DiffFile; fullFileContent?: string; onRequestFullFile: (path: string) => void }) {
    const mount = useId();
    return (
      <div data-file={file.new_path} data-mount={mount} id={`diff-file-${encodeURIComponent(file.new_path)}`}>
        <button data-load onClick={() => onRequestFullFile(file.new_path)} />
        <span data-lines>{fullFileContent ?? file.hunks.flatMap((h) => h.lines.map((l) => l.content)).join('|')}</span>
      </div>
    );
  },
}));
vi.mock('./ConversationSidebar', () => ({ ConversationSidebar: () => null }));
vi.mock('./CodeSearchBar', () => ({ CodeSearchBar: () => null }));
vi.mock('./VersionSelector', () => ({ VersionSelector: () => null }));
vi.mock('./previewRenderers', () => ({ getPreviewRenderer: () => null }));

const stats = (additions: number, ...paths: string[]): DiffStatsResult => ({
  files: paths.map((path) => ({ path, old_path: path, status: 'M', additions, deletions: 0, is_binary: false })),
  total_additions: additions * paths.length, total_deletions: 0,
});
const diff = (path: string, line: string, additions: number): DiffFile => ({
  old_path: path, new_path: path, change_type: 'modified', is_binary: false, additions, deletions: 0,
  hunks: [{ old_start: 1, old_lines: 0, new_start: 1, new_lines: 1, header: '', lines: [{ line_type: 'insert', old_line: null, new_line: 1, content: line }] }],
});
function later<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
}

describe('Refreshing the review', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    for (const key of ['localStorage', 'sessionStorage']) {
      const values = new Map<string, string>();
      vi.stubGlobal(key, {
        getItem: (name: string) => values.get(name) ?? null,
        setItem: (name: string, value: string) => values.set(name, value),
        removeItem: (name: string) => values.delete(name),
      });
    }
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    vi.mocked(getTask).mockRejectedValue(new Error('No task metadata needed'));
    vi.mocked(getCommits).mockResolvedValue({ commits: [], total: 0, skip_versions: 0 });
    vi.mocked(getReviewComments).mockResolvedValue({ comments: [], open_count: 0, resolved_count: 0, outdated_count: 0 });
    vi.mocked(getTaskFiles).mockResolvedValue({ files: ['a.ts', 'b.ts'] });
    vi.mocked(getTaskDirEntries).mockResolvedValue({ entries: [{ path: 'a.ts', is_dir: false }] } as never);
    vi.mocked(getDiffStats).mockResolvedValue(stats(1, 'a.ts', 'b.ts'));
    vi.mocked(getSingleFileDiff).mockImplementation(async (_p, _t, path) => diff(path, `${path} old`, 1));
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.resetAllMocks();
    vi.unstubAllGlobals();
  });

  const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
  const render = async (isChatBusy = false) => {
    await act(async () => root.render(<DiffReviewPage projectId="project" taskId="task" isChatBusy={isChatBusy} />));
    await settle();
  };
  const click = async (selector: string) => {
    await act(async () => container.querySelector<HTMLButtonElement>(selector)!.click());
    await settle();
  };
  const shown = () => container.querySelector('[data-file]');
  const lines = () => shown()?.querySelector('[data-lines]')?.textContent;

  it('keeps the page until the new diff arrives, then swaps the lines in place', async () => {
    await render();
    expect(lines()).toBe('a.ts old');
    const view = shown();

    const nextStats = later<DiffStatsResult>();
    const nextDiff = later<DiffFile>();
    vi.mocked(getDiffStats).mockReturnValue(nextStats.promise);
    vi.mocked(getSingleFileDiff).mockReturnValue(nextDiff.promise);
    await click('[title*="efresh"]');
    expect(shown()).toBe(view);
    expect(lines()).toBe('a.ts old');
    expect(container.textContent).not.toContain('Loading...');

    nextStats.resolve(stats(2, 'a.ts', 'b.ts'));
    await settle();
    expect(lines()).toBe('a.ts old');
    expect(container.querySelector('[data-pick="a.ts"]')?.textContent).toBe('+2');

    nextDiff.resolve(diff('a.ts', 'a.ts new', 2));
    await settle();
    expect(shown()).toBe(view);
    expect(lines()).toBe('a.ts new');
  });

  it('loads every opened file again, also after an Agent turn', async () => {
    await render();
    await click('[data-pick="b.ts"]');
    expect(lines()).toBe('b.ts old');

    await render(true);
    vi.mocked(getSingleFileDiff).mockImplementation(async (_p, _t, path) => diff(path, `${path} new`, 1));
    await render(false);
    expect(lines()).toBe('b.ts new');
    await click('[data-pick="a.ts"]');
    expect(lines()).toBe('a.ts new');
  });

  it('drops a diff asked for before the refresh', async () => {
    const slow = later<DiffFile>();
    vi.mocked(getSingleFileDiff).mockReturnValueOnce(slow.promise);
    await render();
    vi.mocked(getSingleFileDiff).mockImplementation(async (_p, _t, path) => diff(path, `${path} new`, 1));
    await click('[title*="efresh"]');
    expect(lines()).toBe('a.ts new');
    slow.resolve(diff('a.ts', 'a.ts old', 1));
    await settle();
    expect(lines()).toBe('a.ts new');
  });

  it('swaps the content of a whole file in place', async () => {
    sessionStorage.setItem('grove:review-mode:project:task', 'full');
    vi.mocked(getFileContent).mockResolvedValue('whole old');
    await render();
    await click('[data-load]');
    expect(lines()).toBe('whole old');
    const view = shown();

    const next = later<string>();
    vi.mocked(getFileContent).mockReturnValue(next.promise);
    await click('[title*="efresh"]');
    expect(shown()).toBe(view);
    expect(lines()).toBe('whole old');
    next.resolve('whole new');
    await settle();
    expect(lines()).toBe('whole new');
  });
});
