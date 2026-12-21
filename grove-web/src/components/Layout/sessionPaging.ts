/** Rows a Session list starts with, in the sidebar and in Blitz's list. */
export const SESSIONS_FIRST = 5;
/** Rows each "Show more" adds. */
export const SESSIONS_STEP = 8;

/** The first `limit` rows, plus later ones that must stay in view. Order is kept. */
export function pageRows<T>(rows: T[], limit: number, mustShow: (row: T) => boolean): T[] {
  return rows.filter((row, index) => index < limit || mustShow(row));
}
