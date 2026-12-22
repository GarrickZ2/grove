import { describe, expect, it } from "vitest";
import { fitSheet } from "./blitzSheetFit";

const columns = [0, 1, 2, 3, 4].map((n) => ({ left: 16 + n * 312, right: 316 + n * 312 }));

describe("fitSheet", () => {
  it("starts the workspace in the gap after a whole column, without moving the board", () => {
    const fit = fitSheet({ columns, open: 0, board: 1400, scroll: 0, want: 780 })!;
    expect(fit.scroll).toBe(0);
    expect(1400 - 16 - fit.width).toBe(columns[1].right + 12);
  });
  it("brings a covered column out, still on a column's edge", () => {
    const fit = fitSheet({ columns, open: 4, board: 1400, scroll: 0, want: 780 })!;
    const left = fit.scroll + 1400 - 16 - fit.width;
    expect(left).toBe(columns[4].right + 12);
    expect(fit.scroll).toBe(columns[3].left - 16);
  });
  it("says so when no column fits beside it", () => {
    expect(fitSheet({ columns, open: 0, board: 800, scroll: 0, want: 520 })).toBeNull();
  });
});
