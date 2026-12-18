import type { ReactNode } from 'react';
import './diffTheme.css';
import './orbit-review.css';
import './review-comments.css';

/** Code Review's comment list and cards, outside the Review page. */
export function ReviewComments({ children }: { children: ReactNode }) {
  return <div className="review-comments is-orbit orbit-ui">{children}</div>;
}
