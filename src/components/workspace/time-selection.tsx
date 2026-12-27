/**
 * @file Tracker selection and bulk commands for one page of completed work.
 * Billing changes can span clients. Only eligible time can start an invoice.
 */

import { Check, ReceiptText } from "lucide-react";
import { useRouter } from "next/navigation";
import type { Entry, Status } from "@/lib/types";
import { stageInvoiceEntries } from "@/lib/vault/client";
import { invoiceSelectionClient } from "@/lib/workspace-time";
import { useLanguage } from "../language-provider";
import { useNavigationGuard } from "../navigation";
import type { WorkspaceView } from "./use-workspace-view";
import type { WorkspaceActions } from "./workspace-dialog";

export function TimeSelection({
  count,
  entries,
  loading,
  actions,
  view,
}: {
  count: number;
  entries: Entry[];
  loading: boolean;
  actions: WorkspaceActions;
  view: WorkspaceView;
}) {
  const { t } = useLanguage();
  const router = useRouter();
  const navigation = useNavigationGuard();
  const { selected, setSelected } = view;
  const { busy, mutate } = actions;
  const available = entries
    .filter((entry) => !entry.invoiceLine)
    .map((entry) => entry.id);
  const clientId = invoiceSelectionClient(entries, selected);

  // A refresh can move a row off this page or link it to an invoice.
  // Never update a hidden entry or silently apply just part of a selection.
  const stale = selected.some((id) => !available.includes(id));
  const disabled = busy || loading || stale;

  async function mark(status: Status) {
    if (await mutate({ action: "set-status", ids: selected, status }))
      setSelected([]);
  }

  return (
    <>
      <div className="section-heading tracker-entries-heading">
        <h2>
          {t("Your time entries")} <span className="count-badge">{count}</span>
        </h2>
        {loading || !available.length ? (
          <span>{loading ? t("Updating…") : t("Most recent first")}</span>
        ) : (
          <label className="check-label">
            <input
              type="checkbox"
              aria-label={t("Select all completed entries on this page")}
              disabled={busy}
              checked={!stale && selected.length === available.length}
              onChange={(event) =>
                setSelected(event.target.checked ? available : [])
              }
            />
            {t("Select all")}
          </label>
        )}
      </div>
      {!!selected.length && (
        <div className="bulk-toolbar">
          <button
            className="button secondary small"
            disabled={busy}
            onClick={() => setSelected([])}
          >
            {t("Clear selection ({count})", { count: selected.length })}
          </button>
          <div>
            <button
              className="button small secondary"
              disabled={disabled}
              onClick={() => void mark("BILLED")}
            >
              <Check size={14} />
              {t("Mark billed")}
            </button>
            <button
              className="button small secondary"
              disabled={disabled}
              onClick={() => void mark("UNBILLED")}
            >
              {t("Mark billable")}
            </button>
            <button
              className="button small secondary"
              disabled={disabled}
              onClick={() => void mark("NON_BILLABLE")}
            >
              {t("Non-billable")}
            </button>
            <button
              className="button primary small"
              disabled={disabled || !clientId}
              onClick={() => {
                if (!clientId || !navigation.confirmLeave()) return;
                stageInvoiceEntries(clientId, selected);
                router.push("/invoices/new");
              }}
            >
              <ReceiptText size={15} />
              {t("Create invoice")}
            </button>
          </div>
          {!clientId && (
            <span className="field-note">
              {stale
                ? t("The selected time changed. Select the entries again.")
                : t(
                    "Select completed Billable entries for one client and one currency.",
                  )}
            </span>
          )}
        </div>
      )}
    </>
  );
}
