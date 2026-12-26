/**
 * @file Project cards, client and name matching, and project creation
 * prompts. An archived client hides its projects from the active list.
 */

import { Archive, FolderKanban, Pencil, Plus, RotateCcw } from "lucide-react";
import { effectiveRate } from "@/lib/billing";
import { projectColorCss } from "@/lib/project-colors";
import type { Client, Project } from "@/lib/types";
import { useLanguage } from "../language-provider";
import type { BusinessRate } from "./directory";
import { EmptyState } from "./empty-state";
import type { WorkspaceActions } from "./workspace-dialog";

/** Only the project's own archive flag controls its restore action. */
function ProjectCard({
  project,
  business,
  actions,
}: {
  project: Project;
  business: BusinessRate;
  actions: WorkspaceActions;
}) {
  const { t, formatRate } = useLanguage();
  const { open, mutate, busy } = actions;
  const rate = effectiveRate(project.currencyCode, {
    project: project.hourlyRateMinor,
    client: {
      amount: project.client.hourlyRateMinor,
      currency: project.client.billingCurrency,
    },
    business,
  });

  return (
    <article
      className={`project-card ${project.archived || project.client.archived ? "archived" : ""}`}
    >
      <div className="project-card-header">
        <span
          className="project-symbol project-color-label"
          style={
            {
              "--project-color": projectColorCss(project.color),
              background:
                "color-mix(in srgb, var(--project-color) 8%, transparent)",
            } as React.CSSProperties
          }
        >
          <FolderKanban size={22} />
        </span>
        <div className="row-actions">
          <button
            className="icon-button"
            aria-label={t("Edit project {name}", {
              name: project.name,
            })}
            onClick={() => open({ kind: "project", item: project })}
          >
            <Pencil size={16} />
          </button>
          <button
            className="icon-button"
            disabled={busy}
            aria-label={t(
              project.archived
                ? "Restore project {name}"
                : "Archive project {name}",
              { name: project.name },
            )}
            title={
              project.archived ? t("Restore project") : t("Archive project")
            }
            onClick={() =>
              project.archived
                ? void mutate({
                    action: "archive-project",
                    id: project.id,
                    archived: false,
                  })
                : open({
                    kind: "archive",
                    action: "archive-project",
                    item: project,
                  })
            }
          >
            {project.archived ? <RotateCcw size={16} /> : <Archive size={16} />}
          </button>
        </div>
      </div>
      <h2>{project.name}</h2>
      <p>{project.client.name}</p>
      <div className="project-rate">
        <strong>
          {rate == null
            ? t("{currency} · Rate not set", {
                currency: project.currencyCode,
              })
            : t("{rate} / hour", {
                rate: formatRate(rate.amount, project.currencyCode),
              })}
        </strong>
        <details>
          <summary>{t("Rate details")}</summary>
          <small>
            {rate == null
              ? t("Add a rate to prepare for invoicing")
              : t("{source} · excluding VAT", {
                  source: t(
                    rate.source === "project"
                      ? "Project rate"
                      : rate.source === "client"
                        ? "Client rate"
                        : "Business default",
                  ),
                })}
          </small>
        </details>
      </div>
      <footer>
        <span
          className={`status-badge ${project.billable ? "unbilled" : "non_billable"}`}
        >
          {project.archived || project.client.archived
            ? t("Archived")
            : project.billable
              ? t("Billable")
              : t("Non-billable")}
        </span>
        <span>
          {t(
            project._count.entries === 1 ? "{count} entry" : "{count} entries",
            { count: project._count.entries },
          )}
        </span>
      </footer>
    </article>
  );
}

export function ProjectList({
  projects,
  search,
  selectedClient,
  canCreateProject,
  clearFilters,
  business,
  actions,
}: {
  projects: Project[];
  search: string;
  selectedClient?: Client;
  canCreateProject: boolean;
  clearFilters: () => void;
  business: BusinessRate;
  actions: WorkspaceActions;
}) {
  const { t } = useLanguage();
  const query = search.toLowerCase();
  const filtered = !!search || !!selectedClient;
  const visible = projects.filter(
    (project) =>
      (!selectedClient || project.clientId === selectedClient.id) &&
      (project.name + " " + project.client.name).toLowerCase().includes(query),
  );

  return (
    <div className="project-grid">
      {visible.map((project) => (
        <ProjectCard
          key={project.id}
          project={project}
          business={business}
          actions={actions}
        />
      ))}
      {!visible.length && (
        <EmptyState
          icon={<FolderKanban size={27} />}
          title={filtered ? t("No matching projects.") : t("No projects")}
          text={
            filtered
              ? t("Try another client or project name.")
              : canCreateProject
                ? t("Add a project and assign it to a client.")
                : t("Add a client before creating projects.")
          }
          action={
            filtered ? (
              <button className="button secondary" onClick={clearFilters}>
                {t("Clear filters")}
              </button>
            ) : (
              <button
                className="button primary"
                onClick={() =>
                  actions.open({
                    kind: canCreateProject ? "project" : "client",
                  })
                }
              >
                <Plus size={16} />
                {canCreateProject ? t("Add a project") : t("Add a client")}
              </button>
            )
          }
        />
      )}
    </div>
  );
}
