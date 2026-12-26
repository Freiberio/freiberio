/**
 * @file Tracker and report totals. workspaceRead supplies completed seconds
 * across pages. HomeDashboard separately loads estimates for the chosen period.
 */

import { FolderKanban, Plus } from "lucide-react";
import { projectColorCss } from "@/lib/project-colors";
import { localDate, type Data } from "@/lib/types";
import { useLanguage } from "../language-provider";
import type { WorkspaceActions } from "./workspace-dialog";

/** Assign the full running interval to its start day and week, like completed time. */
export function TrackerSummary({
  data,
  now,
  runningSeconds,
  weekStart,
}: {
  data: Data | null;
  now: number | null;
  runningSeconds: number;
  weekStart: number;
}) {
  const { t, hours } = useLanguage();
  const started = data?.running && new Date(data.running.startedAt);
  const startedToday =
    started && now && localDate(started) === localDate(new Date(now));
  const startedThisWeek = started && now && started.getTime() >= weekStart;
  return (
    <div className="tracker-summary">
      <div>
        <span>{t("Today")}</span>
        <strong>
          {hours(
            (data?.todaySeconds || 0) + (startedToday ? runningSeconds : 0),
          )}
        </strong>
      </div>
      <div>
        <span>{t("This week")}</span>
        <strong>
          {hours(
            (data?.weekSeconds || 0) + (startedThisWeek ? runningSeconds : 0),
          )}
        </strong>
      </div>
    </div>
  );
}

export function TrackerOnboarding({
  hasClients,
  open,
}: {
  hasClients: boolean;
  open: WorkspaceActions["open"];
}) {
  const { t } = useLanguage();
  return (
    <section className="onboarding">
      <span className="empty-icon">
        <FolderKanban size={25} />
      </span>
      <div>
        <h2>
          {!hasClients
            ? t("Add your first client")
            : t("Add your first project")}
        </h2>
        <p>
          {!hasClients
            ? t("Create a client and project before adding time.")
            : t("Time entries must be assigned to a project.")}
        </p>
      </div>
      <button
        className="button primary"
        onClick={() =>
          open({
            kind: !hasClients ? "client" : "project",
          })
        }
      >
        <Plus size={17} />
        {!hasClients ? t("Add a client") : t("Add a project")}
      </button>
    </section>
  );
}

function Metric({
  label,
  value,
  note,
  accent = false,
}: {
  label: string;
  value: string;
  note: string;
  accent?: boolean;
}) {
  return (
    <div className={`metric ${accent ? "metric-accent" : ""}`}>
      <span>{label}</span>
      <strong>{value}</strong>
      <small>{note}</small>
    </div>
  );
}

/** Reserved draft time remains in UNBILLED until issue. Show its share separately. */
export function ReportSummary({ data }: { data: Data }) {
  const { t, hours } = useLanguage();
  const { projects } = data;
  const totals = Object.fromEntries(
    data.groups.map((group) => [group.status, group._sum.durationSeconds || 0]),
  );
  const total =
    (totals.NON_BILLABLE || 0) + (totals.UNBILLED || 0) + (totals.BILLED || 0);

  return (
    <>
      <div className="report-cards">
        <Metric
          label={t("Total tracked")}
          value={hours(total)}
          note={t("Completed time")}
        />
        <Metric
          label={t("Billable")}
          value={hours((totals.UNBILLED || 0) + (totals.BILLED || 0))}
          note={t("Includes billed time")}
        />
        <Metric
          label={t("Unbilled, including drafts")}
          value={hours(totals.UNBILLED || 0)}
          note={t("{time} in drafts", {
            time: hours(data.draftSeconds),
          })}
          accent
        />
        <Metric
          label={t("Already billed")}
          value={hours(totals.BILLED || 0)}
          note={t("Marked as billed")}
        />
      </div>
      {!!data.projectTotals.length && (
        <details className="project-breakdown">
          <summary>
            {t("Time by project")} · {t("Top 5 · completed time")}
          </summary>
          {data.projectTotals.slice(0, 5).map((group) => {
            const project = projects.find(
              (project) => project.id === group.projectId,
            );
            return (
              <div className="bar-row" key={group.projectId}>
                <span>{project?.name}</span>
                <div className="bar-track">
                  <div
                    style={{
                      width: `${total ? ((group._sum.durationSeconds || 0) / total) * 100 : 0}%`,
                      background: project
                        ? projectColorCss(project.color)
                        : undefined,
                    }}
                  />
                </div>
                <strong>{hours(group._sum.durationSeconds || 0)}</strong>
              </div>
            );
          })}
        </details>
      )}
    </>
  );
}
