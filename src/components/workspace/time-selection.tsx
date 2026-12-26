/**
 * @file Page-level selection and bulk commands. Reports can update billing
 * statuses. Both lists stage eligible time in the unlocked tab for a new draft.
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
  report,
  entries,
  loading,
  actions,
  view,
}: {
  report: boolean;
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
  const clientId = invoiceSelectionClient(entries, selected);
  const createInvoice = selected.length > 0 && (
    <>
      <button
        className="button primary small"
        disabled={busy || loading || !clientId}
        onClick={() => {
          if (!clientId || !navigation.confirmLeave()) return;
          stageInvoiceEntries(clientId, selected);
          router.push("/invoices/new");
        }}
      >
        <ReceiptText size={15} />
        {t("Create invoice")}
      </button>
      {!clientId && (
        <span className="field-note">
          {t(
            "Select completed Billable entries for one client and one currency.",
          )}
        </span>
      )}
    </>
  );

  if (!report) {
    if (!selected.length) return null;
    return (
      <div className="bulk-toolbar">
        <button
          className="button secondary small"
          onClick={() => setSelected([])}
        >
          {t("Clear selection ({count})", { count: selected.length })}
        </button>
        {createInvoice}
      </div>
    );
  }

  const visibleCompleted = entries
    .filter((entry) => entry.endedAt && !entry.invoiceLine)
    .map((entry) => entry.id);

  async function mark(status: Status) {
    if (await mutate({ action: "set-status", ids: selected, status }))
      setSelected([]);
  }

  return (
    <div className="bulk-toolbar">
      <label className="check-label">
        <input
          type="checkbox"
          aria-label={t("Select all completed entries on this page")}
          checked={
            !!visibleCompleted.length &&
            visibleCompleted.every((id) => selected.includes(id))
          }
          onChange={(event) =>
            setSelected(event.target.checked ? visibleCompleted : [])
          }
        />
        {selected.length
          ? t("{count} selected", { count: selected.length })
          : t("Select entries")}
      </label>
      {!!selected.length && (
        <div>
          {createInvoice}
          <button
            className="button small secondary"
            disabled={busy}
            onClick={() => void mark("BILLED")}
          >
            <Check size={14} />
            {t("Mark billed")}
          </button>
          <button
            className="button small secondary"
            disabled={busy}
            onClick={() => void mark("UNBILLED")}
          >
            {t("Mark billable")}
          </button>
          <button
            className="button small secondary"
            disabled={busy}
            onClick={() => void mark("NON_BILLABLE")}
          >
            {t("Non-billable")}
          </button>
        </div>
      )}
    </div>
  );
}
