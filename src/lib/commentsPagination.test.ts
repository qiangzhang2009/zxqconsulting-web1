import { describe, it, expect } from 'vitest';
// Kept outside tsconfig.app include (src only type-checks via src paths but tsc -b also checks tests under src).
// Import the pure helper the Pages Function uses, so the contract is tested against production code.
import { computePagination, probeLimit, slicePage } from '../../functions/_lib/commentsPagination';

describe('homepage comments pagination — regression for "only 21 comments" incident', () => {
  it('page 1 with 993 approved comments reports the exact total, not 21', () => {
    const r = computePagination({ page: 1, limit: 20, rowsReceived: 21, exactTotal: 993 });
    expect(r.total).toBe(993);
    expect(r.totalPages).toBe(50);
    expect(r.hasMore).toBe(true);
    expect(r.pageRows).toBe(20);
    expect(probeLimit(20)).toBe(21);
    expect(slicePage(Array.from({ length: 21 }), 20)).toHaveLength(20);
  });

  it('last page (page 50, 13 rows) has no more pages', () => {
    const r = computePagination({ page: 50, limit: 20, rowsReceived: 13, exactTotal: 993 });
    expect(r.total).toBe(993);
    expect(r.totalPages).toBe(50);
    expect(r.hasMore).toBe(false);
    expect(r.offset).toBe(980);
  });

  it('exact multiple: total=40 limit=20 page2 is full but hasMore=false', () => {
    const r = computePagination({ page: 2, limit: 20, rowsReceived: 20, exactTotal: 40 });
    expect(r.hasMore).toBe(false);
    expect(r.totalPages).toBe(2);
  });

  it('fallback inference without COUNT uses the +1 probe row', () => {
    const more = computePagination({ page: 1, limit: 20, rowsReceived: 21, exactTotal: null });
    expect(more.hasMore).toBe(true);
    expect(more.pageRows).toBe(20);
    const last = computePagination({ page: 1, limit: 20, rowsReceived: 5, exactTotal: null });
    expect(last.hasMore).toBe(false);
    expect(last.total).toBe(5);
    expect(last.totalPages).toBe(1);
  });

  it('empty table yields total 0 / totalPages 0', () => {
    const r = computePagination({ page: 1, limit: 20, rowsReceived: 0, exactTotal: 0 });
    expect(r.total).toBe(0);
    expect(r.totalPages).toBe(0);
    expect(r.hasMore).toBe(false);
  });
});
