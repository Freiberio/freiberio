/**
 * @file Read-only time row with optional Tracker controls. Both screens
 * link to the invoice that reserves or bills the entry.
 */

import { Check, Pencil, Play, Trash2 } from "lucide-react";
import { projectColorCss } from "@/lib/project-colors";
import { invoicePath } from "@/lib/routes";
import {
  type Entry,
  statusLabels,
  localDate,
  formatDuration,
} from "@/lib/types";
import { ActionMenu } from "../action-menu";
import { useLanguage } from "../language-provider";
import { WorkspaceLink } from "../navigation";
import type { WorkspaceView } from "./use-workspace-view";
import type { WorkspaceActions } from "./workspace-dialog";

export type TrackerControls = {
  view: Pick<WorkspaceView, "selected" | "setSelected">;
  loading: boolean;
  running: boolean;
  actions: WorkspaceActions;
};

/** Continue starts a separate timer. Even billed work starts fresh as Billable. */
function EntryActions({
  entry,
  tracker,
}: {
  entry: Entry;
  tracker: TrackerControls;
}) {
  const { t } = useLanguage();
  const { busy, open, mutate } = tracker.actions;
  return (
    <div className="row-actions entry-actions">
      <button
        className="icon-button"
        disabled={
          busy ||
          tracker.running ||
          entry.project.archived ||
          entry.project.client.archived
        }
        title={t("Start a new timer for this work")}
        aria-label={t("Continue {description}", {
          description: entry.description,
        })}
        onClick={() =>
          void mutate({
            action: "start",
            description: entry.description,
            projectId: entry.projectId,
            status:
              entry.status === "NON_BILLABLE" ? "NON_BILLABLE" : "UNBILLED",
          })
        }
      >
        <Play size={16} />
      </button>
      {!entry.invoiceLine && (
        <ActionMenu
          className="icon-button entry-menu"
          label={t("More actions for {name}", { name: entry.description })}
          items={[
            {
              label: t("Edit entry"),
              run: () => open({ kind: "entry", item: entry }),
            },
            {
              label: t("Delete entry"),
              danger: true,
              run: () => open({ kind: "delete", item: entry }),
            },
          ]}
        />
      )}
      <button
        className="entry-secondary icon-button"
        title={
          entry.invoiceLine
            ? entry.status === "BILLED"
              ? t("Linked to an issued invoice")
              : t("Remove this time from its draft before editing")
            : t("Edit entry")
        }
        disabled={!!entry.invoiceLine}
        aria-label={t("Edit {description}", { description: entry.description })}
        onClick={() => open({ kind: "entry", item: entry })}
      >
        <Pencil size={15} />
      </button>
      <button
        className="entry-secondary icon-button danger"
        title={
          entry.invoiceLine
            ? entry.status === "BILLED"
              ? t("Linked to an issued invoice")
              : t("Remove this time from its draft before deleting")
            : t("Delete entry")
        }
        disabled={!!entry.invoiceLine}
        aria-label={t("Delete {description}", {
          description: entry.description,
        })}
        onClick={() => open({ kind: "delete", item: entry })}
      >
        <Trash2 size={15} />
      </button>
    </div>
  );
}

/** Tracker groups by start day. Report rows need both dates across midnight. */
function EntryTiming({
  entry,
  now,
  report,
}: {
  entry: Entry;
  now: number | null;
  report: boolean;
}) {
  const { t, dateLocale } = useLanguage();
  const start = new Date(entry.startedAt);
  const end = entry.endedAt ? new Date(entry.endedAt) : null;
  const crossesDay = end && localDate(start) !== localDate(end);
  const time = (date: Date) =>
    date.toLocaleTimeString(dateLocale, {
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    });
  const duration =
    entry.durationSeconds ??
    (now ? Math.max(0, (now - start.getTime()) / 1000) : 0);

  return (
    <>
      <div className="entry-times">
        {report && (
          <span className="entry-date">
            {start.toLocaleDateString(
              dateLocale,
              crossesDay
                ? { dateStyle: "short" }
                : { day: "numeric", month: "short" },
            )}
          </span>
        )}
        <span>
          {time(start)} <span className="time-dash">–</span>{" "}
          {report && crossesDay && (
            <span className="entry-date">
              {end.toLocaleDateString(dateLocale, { dateStyle: "short" })}{" "}
            </span>
          )}
          {end ? time(end) : t("Now")}
        </span>
        {!report && crossesDay && (
          <span className="entry-date">
            {t("Ends")} {end.toLocaleDateString(dateLocale)}
          </span>
        )}
      </div>
      <strong className="duration">{formatDuration(duration)}</strong>
    </>
  );
}

/** Only Tracker supplies controls. Report rows also show the date and any running time. */
export function TimeEntryRow({
  entry,
  now,
  tracker,
}: {
  entry: Entry;
  now: number | null;
  tracker?: TrackerControls;
}) {
  const { t } = useLanguage();
  const statusClass = `status-badge ${entry.status.toLowerCase()}`;
  const status = (
    <>
      {entry.status === "BILLED" && <Check size={12} />}{" "}
      {t(statusLabels[entry.status])}
    </>
  );
  const timing = <EntryTiming entry={entry} now={now} report={!tracker} />;

  return (
    <div className={`entry-row ${!entry.endedAt ? "is-running" : ""}`}>
      {tracker && (
        <input
          className="row-check"
          type="checkbox"
          aria-label={t("Select {description}", {
            description: entry.description,
          })}
          disabled={tracker.loading || tracker.actions.busy || !!entry.invoiceLine}
          checked={tracker.view.selected.includes(entry.id)}
          onChange={(ev) => {
            const checked = ev.target.checked;
            tracker.view.setSelected((ids) =>
              checked ? [...ids, entry.id] : ids.filter((id) => id !== entry.id),
            );
          }}
        />
      )}
      <span
        className="project-stripe"
        style={{ background: projectColorCss(entry.project.color) }}
      />
      <div className="entry-work">
        {entry.invoiceLine ? (
          <WorkspaceLink
            className="entry-description"
            href={invoicePath(entry.invoiceLine.invoiceId)}
          >
            {entry.description}
          </WorkspaceLink>
        ) : tracker ? (
          <button
            className="entry-description"
            onClick={() => tracker.actions.open({ kind: "entry", item: entry })}
          >
            {entry.description}
          </button>
        ) : (
          <span className="entry-description">{entry.description}</span>
        )}
        <div className="entry-project">
          <span
            className="project-color-label"
            style={
              {
                "--project-color": projectColorCss(entry.project.color),
              } as React.CSSProperties
            }
          >
            {entry.project.name}
          </span>
          <span className="dot-separator">·</span>
          <span>{entry.project.client.name}</span>
          {entry.invoiceLine && (
            <WorkspaceLink
              className="invoice-entry-link"
              title={t("Open linked invoice")}
              href={invoicePath(entry.invoiceLine.invoiceId)}
            >
              {t(
                entry.status === "BILLED"
                  ? "Issued"
                  : tracker ? "In draft" : "In draft invoice",
              )}
            </WorkspaceLink>
          )}
        </div>
      </div>
      {tracker ? (
        <>
          <button
            className={statusClass}
            title={
              entry.invoiceLine
                ? entry.status === "BILLED"
                  ? t("Linked to an issued invoice")
                  : t("Remove this time from its draft to change its billing status")
                : t("Edit billing status")
            }
            disabled={!!entry.invoiceLine}
            onClick={() => tracker.actions.open({ kind: "entry", item: entry })}
          >
            {status}
          </button>
          {timing}
          <EntryActions entry={entry} tracker={tracker} />
        </>
      ) : (
        <div className="report-entry-details">
          <span className={statusClass}>{status}</span>
          <div className="report-entry-timing">{timing}</div>
        </div>
      )}
    </div>
  );
}
