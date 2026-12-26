/**
 * @file Client cards with contact details, matching-currency rates and
 * archive actions. Directory supplies the clients in the current scope.
 */

import { Archive, Pencil, Plus, RotateCcw, Users } from "lucide-react";
import { effectiveRate } from "@/lib/billing";
import type { Client } from "@/lib/types";
import { useLanguage } from "../language-provider";
import type { BusinessRate } from "./directory";
import { EmptyState } from "./empty-state";
import type { WorkspaceActions } from "./workspace-dialog";

type ClientCardProps = {
  client: Client;
  business: BusinessRate;
  actions: WorkspaceActions;
};

/** A zero client rate overrides the business rate just like any other saved rate. */
function ClientCard({ client, business, actions }: ClientCardProps) {
  const { t, formatRate } = useLanguage();
  const { open, mutate, busy } = actions;
  const rate = effectiveRate(client.billingCurrency, {
    client: {
      amount: client.hourlyRateMinor,
      currency: client.billingCurrency,
    },
    business,
  });

  return (
    <article className={`client-card ${client.archived ? "archived" : ""}`}>
      <span className="client-avatar">
        {client.name.slice(0, 2).toUpperCase()}
      </span>
      <div className="client-main">
        <h2>
          {client.name}
          {client.archived && (
            <span className="status-badge non_billable">{t("Archived")}</span>
          )}
        </h2>
        <p>
          {rate
            ? t("{rate} / hour", {
                rate: formatRate(rate.amount, client.billingCurrency),
              })
            : t("{currency} · Rate not set", {
                currency: client.billingCurrency,
              })}
        </p>
        <details>
          <summary>{t("Contact and rate details")}</summary>
          {rate && (
            <p>
              {t("{source} · excluding VAT", {
                source: t(
                  rate.source === "client" ? "Client rate" : "Business default",
                ),
              })}
            </p>
          )}
          {client.email && <p>{client.email}</p>}
          <p>
            {[
              client.billingName,
              client.addressLine1,
              client.addressLine2,
              client.postalCode,
              client.city,
              client.countryCode,
            ]
              .filter(Boolean)
              .join(" · ")}
          </p>
          {client.notes && <p className="client-notes">{client.notes}</p>}
        </details>
      </div>
      <span className="project-count">
        {t(
          client._count.projects === 1 ? "{count} project" : "{count} projects",
          { count: client._count.projects },
        )}
      </span>
      <div className="row-actions">
        <button
          className="icon-button"
          aria-label={t("Edit client {name}", {
            name: client.name,
          })}
          onClick={() => open({ kind: "client", item: client })}
        >
          <Pencil size={17} />
        </button>
        <button
          className="icon-button"
          disabled={busy}
          aria-label={t(
            client.archived ? "Restore client {name}" : "Archive client {name}",
            { name: client.name },
          )}
          title={client.archived ? t("Restore client") : t("Archive client")}
          onClick={() =>
            client.archived
              ? void mutate({
                  action: "archive-client",
                  id: client.id,
                  archived: false,
                })
              : open({
                  kind: "archive",
                  action: "archive-client",
                  item: client,
                })
          }
        >
          {client.archived ? <RotateCcw size={17} /> : <Archive size={17} />}
        </button>
      </div>
    </article>
  );
}

export function ClientList({
  clients,
  search,
  business,
  actions,
}: {
  clients: Client[];
  search: string;
  business: BusinessRate;
  actions: WorkspaceActions;
}) {
  const { t } = useLanguage();
  const query = search.toLowerCase();
  const visible = clients.filter((client) =>
    client.name.toLowerCase().includes(query),
  );

  return (
    <div className="client-list">
      {visible.map((client) => (
        <ClientCard
          key={client.id}
          client={client}
          business={business}
          actions={actions}
        />
      ))}
      {!visible.length && (
        <EmptyState
          icon={<Users size={27} />}
          title={search ? t("No matching clients.") : t("No clients")}
          text={
            search
              ? t("Try a different client name.")
              : t("Add a client before creating projects.")
          }
          action={
            !search ? (
              <button
                className="button primary"
                onClick={() => actions.open({ kind: "client" })}
              >
                <Plus size={16} />
                {t("Add a client")}
              </button>
            ) : undefined
          }
        />
      )}
    </div>
  );
}
