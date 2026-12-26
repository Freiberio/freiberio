/**
 * @file The same 50-row page has two presentations. Tracker groups completed
 * entries by local start day. Reports shows a flat list including running work.
 */

import { ChevronLeft, ChevronRight, Clock3, Search } from "lucide-react";
import { formatDuration, localDate, type Data, type Entry } from "@/lib/types";
import { useLanguage } from "../language-provider";
import { EmptyState } from "./empty-state";
import { TimeEntryRow } from "./time-entry-row";
import { TimeSelection } from "./time-selection";
import type { WorkspaceView } from "./use-workspace-view";
import type { WorkspaceActions } from "./workspace-dialog";

/** Keep this page size aligned with workspaceRead in src/lib/vault/workspace.ts. */
const pageSize = 50;

function Pagination({ count, view }: { count: number; view: WorkspaceView }) {
  const { t } = useLanguage();
  const { page, changePage } = view;
  if (count <= pageSize) return null;
  return (
    <div className="pagination">
      <span>
        {t("{start}–{end} of {count} entries", {
          start: (page - 1) * pageSize + 1,
          end: Math.min(page * pageSize, count),
          count,
        })}
      </span>
      <div>
        <button
          className="icon-button"
          aria-label={t("Previous page")}
          disabled={page === 1}
          onClick={() => changePage((pageNumber) => pageNumber - 1)}
        >
          <ChevronLeft size={18} />
        </button>
        <span>{t("Page {page}", { page })}</span>
        <button
          className="icon-button"
          aria-label={t("Next page")}
          disabled={page * pageSize >= count}
          onClick={() => changePage((pageNumber) => pageNumber + 1)}
        >
          <ChevronRight size={18} />
        </button>
      </div>
    </div>
  );
}

/** A date can straddle two pages, so its subtotal covers only rows shown here. */
function TrackerDays({
  entries,
  count,
  now,
  renderEntry,
}: {
  entries: Entry[];
  count: number;
  now: number | null;
  renderEntry: (entry: Entry) => React.ReactNode;
}) {
  const { t, dateLocale } = useLanguage();
  const grouped = entries.reduce<Record<string, Entry[]>>((acc, entry) => {
    const key = localDate(new Date(entry.startedAt));
    (acc[key] ??= []).push(entry);
    return acc;
  }, {});

  const dateLabel = (iso: string) => {
    const date = new Date(iso + "T12:00:00");
    const today = localDate(new Date());
    const yesterday = new Date();
    yesterday.setDate(yesterday.getDate() - 1);
    return iso === today
      ? t("Today")
      : iso === localDate(yesterday)
        ? t("Yesterday")
        : date.toLocaleDateString(dateLocale, {
            weekday: "short",
            day: "numeric",
            month: "short",
            year:
              date.getFullYear() !== new Date().getFullYear()
                ? "numeric"
                : undefined,
          });
  };

  return Object.entries(grouped).map(([date, list]) => (
    <section className="day-group report-table" key={date}>
      <header>
        <h3>{dateLabel(date)}</h3>
        <span>
          {count > pageSize ? t("Shown") : t("Total")}{" "}
          <strong>
            {formatDuration(
              list.reduce(
                (sum, entry) =>
                  sum +
                  (entry.durationSeconds ??
                    (now
                      ? (now - new Date(entry.startedAt).getTime()) / 1000
                      : 0)),
                0,
              ),
            )}
          </strong>
        </span>
      </header>
      {list.map(renderEntry)}
    </section>
  ));
}

export function TimeEntries({
  report,
  data,
  now,
  loading,
  actions,
  view,
}: {
  report: boolean;
  data: Data | null;
  now: number | null;
  loading: boolean;
  actions: WorkspaceActions;
  view: WorkspaceView;
}) {
  const { t } = useLanguage();
  const entries = (data?.entries || []).filter(
    (entry) => report || entry.endedAt !== null,
  );
  const count = data?.count || 0;
  const selection = (
    <TimeSelection
      entries={entries}
      report={report}
      loading={loading}
      actions={actions}
      view={view}
    />
  );
  const pagination = <Pagination count={count} view={view} />;

  function renderEntry(entry: Entry) {
    return (
      <TimeEntryRow
        key={entry.id}
        entry={entry}
        report={report}
        running={!!data?.running}
        now={now}
        selected={view.selected.includes(entry.id)}
        setSelected={view.setSelected}
        actions={actions}
      />
    );
  }

  if (!report)
    return (
      <>
        <div className="section-heading">
          <h2>
            {t("Your time entries")}{" "}
            <span className="count-badge">{count}</span>
          </h2>
          <span>{loading ? t("Updating…") : t("Most recent first")}</span>
        </div>
        {selection}
        {entries.length ? (
          <TrackerDays
            entries={entries}
            count={count}
            now={now}
            renderEntry={renderEntry}
          />
        ) : (
          <EmptyState
            icon={<Clock3 size={27} />}
            title={
              loading ? t("Loading your workspace…") : t("No time entries")
            }
            text={t("Use the entry bar above to add time or start a timer.")}
          />
        )}
        {pagination}
      </>
    );

  return (
    <>
      <div className="section-heading">
        <h2>
          {t("Detailed entries")} <span className="count-badge">{count}</span>
        </h2>
        <span>
          {loading ? t("Updating…") : t("Dates follow entry start time")}
        </span>
      </div>
      <div className="report-table">
        {selection}
        {entries.length ? (
          entries.map(renderEntry)
        ) : loading ? (
          <p role="status">{t("Updating…")}</p>
        ) : (
          <EmptyState
            icon={<Search size={25} />}
            title={t("No time entries found.")}
            text={t("Try a wider date range or clear your filters.")}
          />
        )}
      </div>
      {pagination}
      <p className="field-note report-note">
        {t(
          "Totals include completed entries only. Dates and times use {zone}. CSV timestamps are UTC.",
          {
            zone: now
              ? Intl.DateTimeFormat().resolvedOptions().timeZone
              : t("your local timezone"),
          },
        )}
      </p>
    </>
  );
}
