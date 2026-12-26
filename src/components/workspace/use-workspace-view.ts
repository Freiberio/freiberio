/**
 * @file Keep report filters, page and time selection in step with the
 * local query. WorkspacePage keys the shell by route, resetting all three.
 */

import { useMemo, useState, type SetStateAction } from "react";
import type { WorkspaceSection } from "@/lib/routes";
import {
  emptyFilters,
  workspaceQuery,
  type TimeFilters,
} from "@/lib/workspace-time";

/**
 * Changing the view clears its selection. A background refresh retains
 * selected IDs, so invoice preparation must recheck the returned rows.
 */
export function useWorkspaceView(tab: WorkspaceSection) {
  const [filters, setFilters] = useState(emptyFilters);
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<string[]>([]);

  // Refreshes reuse the query. If the tab spans midnight, stored totals
  // can still include yesterday. See docs/codebase-review.md#tracker-totals-after-midnight.
  const request = useMemo(
    () => workspaceQuery(tab, page, filters),
    [tab, page, filters],
  );

  function changePage(next: SetStateAction<number>) {
    setPage(next);
    setSelected([]);
  }

  function changeFilters(next: SetStateAction<TimeFilters>) {
    setFilters(next);
    changePage(1);
  }

  return {
    ...request,
    page,
    changePage,
    filters,
    changeFilters,
    selected,
    setSelected,
  };
}

export type WorkspaceView = ReturnType<typeof useWorkspaceView>;
