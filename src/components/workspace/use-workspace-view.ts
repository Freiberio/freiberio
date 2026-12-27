/**
 * @file Keep report filters, page and Tracker selection in step with the
 * local query. WorkspacePage keys the shell by route, resetting all three.
 */

import { useMemo, useState, type SetStateAction } from "react";
import type { WorkspaceSection } from "@/lib/routes";
import {
  emptyFilters,
  localMidnight,
  workspaceQuery,
  type TimeFilters,
} from "@/lib/workspace-time";

/**
 * Changing the view clears its selection. A background refresh retains
 * selected IDs, so bulk edits and invoice preparation recheck the returned rows.
 */
export function useWorkspaceView(tab: WorkspaceSection, now: number | null) {
  const [filters, setFilters] = useState(emptyFilters);
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<string[]>([]);

  // Only Tracker follows the clock. Key its read by local day so a tick
  // can advance both totals without polling the vault every second.
  const trackerDay =
    tab === "tracker" && now !== null ? localMidnight(now) : undefined;
  const request = useMemo(
    () => workspaceQuery(tab, page, filters, trackerDay),
    [tab, page, filters, trackerDay],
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
