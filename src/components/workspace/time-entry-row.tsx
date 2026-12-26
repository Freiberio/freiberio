/**
 * @file A single time entry in Tracker or Reports. Reserved time opens its
 * linked invoice. Continuing it starts a separate timer for the same work.
 */

import { Check, Pencil, Play, Square, Trash2 } from "lucide-react";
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

type RowActions = {
  entry: Entry;
  running: boolean;
  actions: WorkspaceActions;
};

function EntryActions({ entry, running, actions }: RowActions) {
  const { t } = useLanguage();
  const { busy, open, mutate } = actions;
  return (
    <div className="row-actions entry-actions">
      {entry.endedAt ? (
        <button
          className="icon-button"
          disabled={
            busy ||
            running ||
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
      ) : (
        <button
          className="icon-button stop-icon"
          disabled={busy}
          title={t("Stop timer")}
          aria-label={t("Stop this timer")}
          onClick={() => void mutate({ action: "stop", id: entry.id })}
        >
          <Square size={15} />
        </button>
      )}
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
        className="entry-secondary icon-button danger-hover"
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

/** Reports can reclassify any completed, unreserved row. Tracker selects Billable rows only. */
export function TimeEntryRow({
  entry,
  report,
  running,
  now,
  selected,
  setSelected,
  actions,
}: RowActions & {
  report: boolean;
  now: number | null;
  selected: boolean;
  setSelected: WorkspaceView["setSelected"];
}) {
  const { t, dateLocale } = useLanguage();
  const time = (iso: string) =>
    new Date(iso).toLocaleTimeString(dateLocale, {
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    });
  return (
    <div className={`entry-row ${!entry.endedAt ? "is-running" : ""}`}>
      <input
        className="row-check"
        type="checkbox"
        aria-label={t("Select {description}", {
          description: entry.description,
        })}
        disabled={
          !entry.endedAt ||
          !!entry.invoiceLine ||
          (!report && entry.status !== "UNBILLED")
        }
        checked={selected}
        onChange={(ev) =>
          setSelected((s) =>
            ev.target.checked
              ? [...s, entry.id]
              : s.filter((id) => id !== entry.id),
          )
        }
      />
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
        ) : (
          <button
            className="entry-description"
            onClick={() => actions.open({ kind: "entry", item: entry })}
          >
            {entry.description}
          </button>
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
              {t(entry.status === "BILLED" ? "Issued" : "In draft")}
            </WorkspaceLink>
          )}
        </div>
      </div>
      <button
        className={`status-badge ${entry.status.toLowerCase()}`}
        title={
          entry.invoiceLine
            ? entry.status === "BILLED"
              ? t("Linked to an issued invoice")
              : t(
                  "Remove this time from its draft to change its billing status",
                )
            : t("Edit billing status")
        }
        disabled={!!entry.invoiceLine}
        onClick={() => actions.open({ kind: "entry", item: entry })}
      >
        {entry.status === "BILLED" && <Check size={12} />}{" "}
        {t(statusLabels[entry.status])}
      </button>
      <div className="entry-times">
        {report && (
          <span className="entry-date">
            {new Date(entry.startedAt).toLocaleDateString(dateLocale, {
              day: "numeric",
              month: "short",
            })}
          </span>
        )}
        <span>
          {time(entry.startedAt)} <span className="time-dash">–</span>{" "}
          {entry.endedAt ? time(entry.endedAt) : t("Now")}
        </span>
        {entry.endedAt &&
          localDate(new Date(entry.startedAt)) !==
            localDate(new Date(entry.endedAt)) && (
            <span className="entry-date">
              {t("Ends")}{" "}
              {new Date(entry.endedAt).toLocaleDateString(dateLocale)}
            </span>
          )}
      </div>
      <strong className="duration">
        {formatDuration(
          entry.durationSeconds ??
            (now
              ? Math.max(0, (now - new Date(entry.startedAt).getTime()) / 1000)
              : 0),
        )}
      </strong>
      <EntryActions entry={entry} running={running} actions={actions} />
    </div>
  );
}
