import { describe, expect, it } from 'vitest';
import { chunkLines, estimateHeight, linePinned, type LinePins } from './lineChunks';

describe('chunkLines', () => {
  it('covers every line once', () => {
    expect(chunkLines(250, 0)).toEqual([
      { key: 0, start: 0, end: 100 },
      { key: 1, start: 100, end: 200 },
      { key: 2, start: 200, end: 250 },
    ]);
    expect(chunkLines(0, 0)).toEqual([]);
  });

  it('keeps lines in their chunk when a run grows at its start', () => {
    const chunkOf = (line: number, firstLine: number, count: number) =>
      chunkLines(count, firstLine).find(({ start, end }) => line - firstLine >= start && line - firstLine < end)?.key;
    expect(chunkOf(480, 470, 31)).toBe(chunkOf(480, 450, 51));
  });
});

describe('estimateHeight', () => {
  const metrics = { width: 80, charWidth: 8, wideCharWidth: 16, lineHeight: 20 };
  const height = (...texts: string[]) => estimateHeight([{ texts }], metrics);

  it('counts wrapped rows, tabs and wide characters', () => {
    expect(height('')).toBe(20);
    expect(height('a'.repeat(10))).toBe(20);
    expect(height('a'.repeat(11))).toBe(40);
    expect(height('中'.repeat(6))).toBe(40);
    expect(height('\tab')).toBe(20);
    expect(height('\tabc')).toBe(40);
  });

  it('uses the taller side of a split row', () => {
    expect(height('a', 'a'.repeat(25))).toBe(60);
  });
});

describe('linePinned', () => {
  const pinned = (pins: Partial<LinePins>, line = { oldLine: 3, newLine: 5, texts: ['const Value = 1'] }) =>
    linePinned({ filePath: 'a.ts', ...pins })?.(line) ?? false;

  it('keeps lines with a comment, an open form, a jump or a search match', () => {
    expect(pinned({})).toBe(false);
    expect(pinned({ commentsByKey: new Map([['ADD:5', [{}]]]) })).toBe(true);
    expect(pinned({ commentsByKey: new Map([['DELETE:5', [{}]]]) })).toBe(false);
    const form = { filePath: 'a.ts', side: 'DELETE' as const, startLine: 1, endLine: 3 };
    expect(pinned({ commentFormAnchor: form })).toBe(true);
    expect(pinned({ commentFormAnchor: { ...form, filePath: 'b.ts' } })).toBe(false);
    expect(pinned({ revealLine: 5 })).toBe(true);
    expect(pinned({ codeSearchQuery: 'value' })).toBe(true);
    expect(pinned({ codeSearchQuery: 'value', codeSearchCaseSensitive: true })).toBe(false);
  });
});
