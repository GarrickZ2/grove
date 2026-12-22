// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LineChunks, LineTable } from './LineTable';
import type { LineInfo, LinePins } from './lineChunks';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let report: (entries: { target: Element; isIntersecting: boolean }[]) => void;
class FakeIntersectionObserver {
  constructor(callback: typeof report) { report = callback; }
  observe() {}
  unobserve() {}
  disconnect() {}
}

const describeLine = (line: LineInfo) => line;
const makeLines = (count: number): LineInfo[] => Array.from({ length: count }, (_, i) => ({ newLine: i + 1, texts: [`line ${i + 1}`] }));

describe('LineTable', () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.stubGlobal('IntersectionObserver', FakeIntersectionObserver);
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    // Chunks are 2000px tall and follow each other; the window shows the first.
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      const index = this.tagName === 'TBODY' ? [...this.parentElement!.children].indexOf(this) : 0;
      return new DOMRect(0, index * 2000, 100, 2000);
    });
    host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  const render = (lines: LineInfo[], pins: Partial<LinePins> = {}) => act(async () => root.render(
    <LineTable className="t" lineCount={lines.length}>
      <LineChunks items={lines} describe={describeLine} columns={1} pins={{ filePath: 'a', ...pins }}>
        {(line) => <tr key={line.newLine} data-line={line.newLine}><td>{line.texts[0]}</td></tr>}
      </LineChunks>
    </LineTable>,
  ));
  const drawn = (line: number) => !!host.querySelector(`tr[data-line="${line}"]`);
  const chunk = (index: number) => host.querySelectorAll('tbody')[index];

  it('draws a short file in full', async () => {
    await render(makeLines(300));
    expect(host.querySelectorAll('tr[data-line]')).toHaveLength(300);
  });

  it('draws only the chunks near the view, and leaves the height of the rest', async () => {
    await render(makeLines(1000));
    expect(drawn(1)).toBe(true);
    expect(drawn(900)).toBe(false);
    expect(chunk(8).querySelector('td')!.style.height).toBe('2000px');

    await act(async () => report([{ target: chunk(8), isIntersecting: true }, { target: chunk(0), isIntersecting: false }]));
    expect(drawn(900)).toBe(true);
    expect(drawn(1)).toBe(false);
  });

  it('draws a line to jump to and keeps it once the jump is done', async () => {
    const lines = makeLines(1000);
    await render(lines, { revealLine: 850 });
    expect(drawn(850)).toBe(true);
    await render(lines);
    expect(drawn(850)).toBe(true);
  });

  it('keeps a chunk with an open form while it is scrolled away', async () => {
    await render(makeLines(1000), { commentFormAnchor: { filePath: 'a', side: 'ADD', startLine: 5, endLine: 5 } });
    await act(async () => report([{ target: chunk(0), isIntersecting: false }]));
    expect(drawn(5)).toBe(true);
  });

  it('draws every chunk a selection spans', async () => {
    await render(makeLines(1000));
    const range = document.createRange();
    range.setStart(chunk(0), 0);
    range.setEnd(chunk(5), 0);
    window.getSelection()!.addRange(range);
    await act(async () => document.dispatchEvent(new Event('selectionchange')));
    expect(drawn(350)).toBe(true);
    await act(async () => report([{ target: chunk(3), isIntersecting: false }]));
    expect(drawn(350)).toBe(true);
    window.getSelection()!.removeAllRanges();
  });
});
