/**
 * Homepage comments pagination math (pure, unit-testable).
 *
 * Historical bug (2026-12-26, de8d55ec): the list endpoint fetched exactly
 * `limit` rows and inferred `hasMore = rows.length === limit`,
 * `total = page * limit + 1`. On page 1 with limit 20 that fabricated
 * total=21 / totalPages=2 even though 993 approved comments existed —
 * the homepage read it as "only 21 messages". Fetching limit+1 rows
 * (probe) plus a short-cached exact COUNT fixes both the inference and
 * the exact-multiple edge case (e.g. total=40, limit=20, page 2 fills
 * the page exactly but there is no next page).
 */

export interface PaginationResult {
  /** Row offset for this page. */
  offset: number;
  /** Whether a page after this one exists. */
  hasMore: boolean;
  /** Total approved comments (exact when exactTotal is supplied). */
  total: number;
  totalPages: number;
  /** Rows to return to the caller (drops the +1 probe row). */
  pageRows: number;
}

export function probeLimit(limit: number): number {
  return limit + 1;
}

export function slicePage<T>(rows: T[], limit: number): T[] {
  return rows.slice(0, limit);
}

export function computePagination(input: {
  page: number;
  limit: number;
  /** Rows actually received from D1 (may include the +1 probe row). */
  rowsReceived: number;
  /** Exact COUNT(*) when available (short-cached); null/undefined to infer. */
  exactTotal?: number | null;
}): PaginationResult {
  const { page, limit, rowsReceived, exactTotal } = input;
  const offset = (page - 1) * limit;

  if (exactTotal != null) {
    const total = exactTotal;
    return {
      offset,
      hasMore: offset + limit < total,
      total,
      totalPages: total === 0 ? 0 : Math.ceil(total / limit),
      pageRows: Math.min(limit, rowsReceived),
    };
  }

  // Fallback inference from the probe row: rowsReceived === limit + 1
  // proves another page exists; otherwise this is the last page.
  const hasMore = rowsReceived > limit;
  const total = hasMore ? offset + limit + 1 : offset + rowsReceived;
  return {
    offset,
    hasMore,
    total,
    totalPages: total === 0 ? 0 : Math.ceil(total / limit),
    pageRows: Math.min(limit, rowsReceived),
  };
}
