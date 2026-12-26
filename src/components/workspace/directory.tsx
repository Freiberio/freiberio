/**
 * @file Shared Projects and Clients toolbar. The selected client ID also
 * supplies the default for a new project opened from the page heading.
 */

import { useState } from "react";
import { Plus, Search } from "lucide-react";
import type { CurrencyCode } from "@/lib/billing";
import type { Client, Data, Project } from "@/lib/types";
import { useLanguage } from "../language-provider";
import { SelectField } from "../select-field";
import { ClientList } from "./client-list";
import { ProjectList } from "./project-list";
import type { WorkspaceActions } from "./workspace-dialog";

export type BusinessRate = { amount: number | null; currency: CurrencyCode };

export function AddDirectoryItem({
  tab,
  canCreateProject,
  open,
}: {
  tab: "projects" | "clients";
  canCreateProject: boolean;
  open: WorkspaceActions["open"];
}) {
  const { t } = useLanguage();
  return (
    <button
      className="button primary"
      disabled={tab === "projects" && !canCreateProject}
      onClick={() => open({ kind: tab === "projects" ? "project" : "client" })}
    >
      <Plus size={17} />
      {t(tab === "projects" ? "Add project" : "Add client")}
    </button>
  );
}

export function Directory({
  tab,
  data,
  activeClients,
  activeProjects,
  clientFilter,
  setClientFilter,
  actions,
}: {
  tab: "projects" | "clients";
  data: Data;
  activeClients: Client[];
  activeProjects: Project[];
  clientFilter: string;
  setClientFilter: (clientId: string) => void;
  actions: WorkspaceActions;
}) {
  const { t } = useLanguage();
  const [archived, setArchived] = useState(false);
  const [search, setSearch] = useState("");
  const filterClients = archived ? data.clients : activeClients;
  const selectedClient = filterClients.find(
    (client) => client.id === clientFilter,
  );
  const business = {
    amount: data.defaultHourlyRateMinor ?? null,
    currency: data.defaultCurrencyCode ?? "GBP",
  };

  return (
    <>
      <div className="management-toolbar">
        <div className="search-input">
          <Search size={17} />
          <input
            aria-label={t(
              tab === "projects" ? "Search projects" : "Search clients",
            )}
            placeholder={t(
              tab === "projects" ? "Search projects…" : "Search clients…",
            )}
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
        </div>
        {tab === "projects" && (
          <SelectField
            className="project-client-filter"
            aria-label={t("Filter projects by client")}
            searchable
            singleLine
            maxMenuWidth={440}
            value={selectedClient?.id ?? ""}
            onChange={setClientFilter}
            options={[
              { value: "", label: t("All clients") },
              ...filterClients.map((client) => ({
                value: client.id,
                label: client.name + (client.archived ? t(" (archived)") : ""),
              })),
            ]}
          />
        )}
        <label className="check-label">
          <input
            type="checkbox"
            checked={archived}
            onChange={(event) => {
              if (!event.target.checked && selectedClient?.archived)
                setClientFilter("");
              setArchived(event.target.checked);
            }}
          />
          {t("Show archived")}
        </label>
      </div>
      {tab === "clients" ? (
        <ClientList
          clients={filterClients}
          search={search}
          business={business}
          actions={actions}
        />
      ) : (
        <ProjectList
          projects={archived ? data.projects : activeProjects}
          search={search}
          selectedClient={selectedClient}
          canCreateProject={!!activeClients.length}
          clearFilters={() => {
            setSearch("");
            setClientFilter("");
          }}
          business={business}
          actions={actions}
        />
      )}
    </>
  );
}
