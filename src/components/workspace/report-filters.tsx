/**
 * @file Read-only report filters and CSV download. The parent returns
 * to page one when the filters change.
 */

import type { SetStateAction } from "react";
import { Download, RotateCcw, Search, SlidersHorizontal } from "lucide-react";
import {
  type Client,
  type Project,
  type Status,
  statusLabels,
} from "@/lib/types";
import {
  emptyFilters,
  reportDates,
  type ReportRange,
  type TimeFilters,
} from "@/lib/workspace-time";
import { downloadFile } from "@/lib/vault/client";
import { readLocal } from "@/lib/vault/local";
import { useLanguage } from "../language-provider";
import { SelectField } from "../select-field";

/** Export the full filtered result, including entries outside the current page. */
export function ReportExport({
  query,
  onError,
}: {
  query: string;
  onError: (message: string) => void;
}) {
  const { t } = useLanguage();
  return (
    <button
      className="button secondary"
      onClick={async () => {
        try {
          const response = await readLocal("workspace", query + "&export=csv");
          if (!response.ok) throw new Error((await response.json()).error);
          downloadFile(
            await response.text(),
            "freiberio-report.csv",
            "text/csv;charset=utf-8",
          );
        } catch (error) {
          onError(
            error instanceof Error
              ? error.message
              : "Something went wrong. Please try again.",
          );
        }
      }}
    >
      <Download size={17} />
      {t("Export CSV")}
    </button>
  );
}

export function ReportFilters({
  filters,
  clients,
  projects,
  onChange,
}: {
  filters: TimeFilters;
  clients: Client[];
  projects: Project[];
  onChange: (next: SetStateAction<TimeFilters>) => void;
}) {
  const { t, dateLocale } = useLanguage();

  function updateFilter(key: keyof TimeFilters, value: string) {
    // The previous project may belong to a different client.
    onChange((previous) => ({
      ...previous,
      [key]: value,
      ...(key === "client" ? { project: "" } : {}),
    }));
  }

  function quickRange(range: ReportRange) {
    const dates = reportDates(range);
    onChange((previous) => ({ ...previous, ...dates }));
  }

  return (
    <section className="report-filters">
      <div className="filter-top">
        <span>
          <SlidersHorizontal size={17} />
          {t("Filter your time")}
        </span>
        <div>
          <button onClick={() => quickRange("week")}>{t("This week")}</button>
          <button onClick={() => quickRange("month")}>{t("This month")}</button>
          <button onClick={() => quickRange("all")}>{t("All time")}</button>
        </div>
      </div>
      <details className="report-extra">
        <summary>
          {t("Filters")} ·{" "}
          {[
            !filters.from && !filters.to ? t("All time") : null,
            filters.from &&
              t("From") +
                " " +
                new Date(filters.from + "T12:00").toLocaleDateString(
                  dateLocale,
                ),
            filters.to &&
              t("To") +
                " " +
                new Date(filters.to + "T12:00").toLocaleDateString(dateLocale),
            filters.q,
            clients.find((client) => client.id === filters.client)?.name,
            projects.find((project) => project.id === filters.project)?.name,
            filters.status && t(statusLabels[filters.status as Status]),
          ]
            .filter(Boolean)
            .join(" · ")}
        </summary>
        <div className="filter-grid">
          <label className="search-label">
            {t("Description")}
            <div className="search-input">
              <Search size={16} />
              <input
                placeholder={t("Search descriptions")}
                value={filters.q}
                onChange={(event) => updateFilter("q", event.target.value)}
              />
            </div>
          </label>
          <label>
            {t("Client")}
            <SelectField
              aria-label={t("Client")}
              searchable
              value={filters.client}
              onChange={(value) => updateFilter("client", value)}
              options={[
                { value: "", label: t("All clients") },
                ...clients.map((client) => ({
                  value: client.id,
                  label: client.name,
                })),
              ]}
            />
          </label>
          <label>
            {t("Project")}
            <SelectField
              aria-label={t("Project")}
              searchable
              value={filters.project}
              onChange={(value) => updateFilter("project", value)}
              options={[
                { value: "", label: t("All projects") },
                ...projects
                  .filter(
                    (project) =>
                      !filters.client || project.clientId === filters.client,
                  )
                  .map((project) => ({
                    value: project.id,
                    label: project.name,
                  })),
              ]}
            />
          </label>
          <label>
            {t("Billing status")}
            <SelectField
              aria-label={t("Billing status")}
              value={filters.status}
              onChange={(value) => updateFilter("status", value)}
              options={[
                { value: "", label: t("Any status") },
                {
                  value: "UNBILLED",
                  label: t(statusLabels.UNBILLED),
                },
                {
                  value: "NON_BILLABLE",
                  label: t(statusLabels.NON_BILLABLE),
                },
                { value: "BILLED", label: t(statusLabels.BILLED) },
              ]}
            />
          </label>
          <label>
            {t("From")}
            <input
              type="date"
              value={filters.from}
              onChange={(event) => updateFilter("from", event.target.value)}
            />
          </label>
          <label>
            {t("To")}
            <input
              type="date"
              value={filters.to}
              onChange={(event) => updateFilter("to", event.target.value)}
            />
          </label>
          <button
            type="button"
            className="button secondary clear-filters"
            onClick={() => onChange(emptyFilters)}
          >
            <RotateCcw size={16} aria-hidden="true" />
            {t("Clear filters")}
          </button>
        </div>
      </details>
    </section>
  );
}
