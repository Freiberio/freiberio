/**
 * @file Translate tracker and report controls into a local workspaceRead query.
 * The same filters drive the list, complete-period totals and CSV export.
 * See src/lib/vault/workspace.ts for filtering and pagination.
 */

import type { WorkspaceSection } from "./routes";
import { localDate, type Entry } from "./types";

export const emptyFilters = {
  q: "",
  project: "",
  client: "",
  status: "",
  from: "",
  to: "",
};

export type TimeFilters = typeof emptyFilters;
export type ReportRange = "week" | "month" | "all";

/** A stable key in milliseconds for a local calendar day, including 23- and 25-hour days. */
export function localMidnight(instant: Date | number) {
  return new Date(instant).setHours(0, 0, 0, 0);
}

/** Return the Monday of the local calendar week, retaining the time of day. */
function monday(date: Date) {
  const start = new Date(date);
  start.setDate(start.getDate() - ((start.getDay() + 6) % 7));
  return start;
}

/** Presets change only the two inclusive date fields. */
export function reportDates(range: ReportRange, now = new Date()) {
  if (range === "all") return { from: "", to: "" };
  const start = range === "week" ? monday(now) : new Date(now);
  if (range === "month") start.setDate(1);
  return { from: localDate(start), to: localDate(now) };
}

/** Convert the inclusive picker dates to [from, to) in the device timezone. */
function addReportFilters(params: URLSearchParams, filters: TimeFilters) {
  for (const [key, value] of Object.entries(filters)) {
    if (!value) continue;
    if (key !== "from" && key !== "to") {
      params.set(key, value);
      continue;
    }

    // The next local midnight can be 23 or 25 hours away.
    const date = new Date(value + "T00:00:00");
    if (key === "to") date.setDate(date.getDate() + 1);
    if (Number.isFinite(date.getTime())) params.set(key, date.toISOString());
  }
}

/**
 * Use one Monday boundary for the stored totals and the running timer.
 * The query stays inside the unlocked browser, including search text and IDs.
 */
export function workspaceQuery(
  tab: WorkspaceSection,
  page: number,
  filters: TimeFilters,
  now: Date | number = new Date(),
) {
  const params = new URLSearchParams({ page: String(page) });
  const financePage = tab === "bank" || tab === "expenses" || tab === "taxes";
  if (financePage) params.set("bank", "true");
  if (tab === "tracker") params.set("completed", "true");
  if (tab === "reports") addReportFilters(params, filters);

  const today = new Date(localMidnight(now));
  const week = monday(today);
  params.set("today", today.toISOString());
  params.set("week", week.toISOString());
  return { query: params.toString(), weekStart: week.getTime(), financePage };
}

/**
 * A refresh may have removed, reserved or reclassified a selected entry.
 * Stage only a complete selection for one client and one invoice currency.
 * Saving the invoice independently validates its sources against the vault.
 */
export function invoiceSelectionClient(entries: Entry[], selected: string[]) {
  const picked = entries.filter((entry) => selected.includes(entry.id));
  const project = picked[0]?.project;
  if (!project || picked.length !== selected.length) return;
  const eligible = picked.every(
    (entry) =>
      entry.status === "UNBILLED" &&
      entry.endedAt &&
      !entry.invoiceLine &&
      entry.project.clientId === project.clientId &&
      entry.project.currencyCode === project.currencyCode,
  );
  return eligible ? project.clientId : undefined;
}
