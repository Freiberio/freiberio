/**
 * @file Record external sends from the invoice list or a numbered document.
 * The local invoice writer keeps the history outside the issued PDF snapshot.
 * This component never contacts a recipient.
 */

import { useState } from "react";
import type { ManualDelivery } from "@/lib/invoice-delivery";
import type { Issued, ReviewContext } from "@/lib/invoice-issue";
import { berlinDay } from "@/lib/invoice-number";
import type { DraftInvoice } from "@/lib/invoices";
import { writeLocal } from "@/lib/vault/local";
import { Dialog } from "./dialog";
import { useLanguage } from "./language-provider";

type DeliveryProps = {
  invoice: DraftInvoice;
  document: Pick<Issued, "number" | "date">;
  onSaved: (view: { invoice: DraftInvoice; context: ReviewContext }) => void;
};

/** Capture the last record when opening the form, even if the tab refreshes later. */
function SendDialog({
  invoice,
  document,
  previous,
  onSaved,
  close,
}: DeliveryProps & { previous?: ManualDelivery; close: () => void }) {
  const { t, errorText } = useLanguage();
  const [original] = useState(previous);
  const [sentOn, setSentOn] = useState(() => original?.sentOn ?? berlinDay());
  const [recipient, setRecipient] = useState(original?.recipient ?? "");
  const [clear, setClear] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const editing = !!original?.sentOn;
  const unchanged =
    !clear &&
    sentOn === original?.sentOn &&
    recipient.trim() === (original.recipient ?? "");
  const saveLabel = clear
    ? t("Clear sent status")
    : t(editing ? "Save changes" : "Mark as sent");

  async function save() {
    if (busy || unchanged) return;
    setBusy(true);
    setError("");
    try {
      const response = await writeLocal("invoices", {
        action: "delivery",
        invoiceId: invoice.id,
        number: document.number,
        previousId: original?.id ?? null,
        sentOn: clear ? null : sentOn,
        recipient: clear ? undefined : recipient.trim() || undefined,
      });
      const view = await response.json();
      if (!response.ok) throw new Error(view.error);
      close();
      onSaved(view);
    } catch (error) {
      setError((error as Error).message);
      setBusy(false);
    }
  }

  return (
    <Dialog
      title={t(editing ? "Edit send record" : "Mark as sent")}
      onClose={() => {
        if (!busy) close();
      }}
    >
      <form
        className="finance-stack"
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <strong>
          {invoice.issued!.buyer.name} · {document.number}
        </strong>
        <p>
          {t("Record a document you sent outside Freiberio. This does not send an email.")}
        </p>
        {!clear && (
          <>
            <label>
              {t("Sent on")}
              <input
                type="date"
                required
                min={document.date}
                max={berlinDay()}
                value={sentOn}
                onChange={(event) => setSentOn(event.target.value)}
                disabled={busy}
                data-initial-focus
              />
            </label>
            <label>
              {t("Recipient (optional)")}
              <input
                type="text"
                autoComplete="off"
                maxLength={254}
                placeholder={t("Name or email address")}
                value={recipient}
                onChange={(event) => setRecipient(event.target.value)}
                disabled={busy}
              />
            </label>
          </>
        )}
        {editing && (
          <label className="inline-check">
            <input
              type="checkbox"
              checked={clear}
              onChange={(event) => setClear(event.target.checked)}
              disabled={busy}
            />
            {t("Marked as sent by mistake")}
          </label>
        )}
        <small>
          {t("Changes keep earlier dates and recipients in the send history.")}
        </small>
        {error && <p role="alert">{errorText(error)}</p>}
        <div className="modal-footer">
          <button
            type="button"
            className="button secondary"
            onClick={close}
            disabled={busy}
          >
            {t("Cancel")}
          </button>
          <button className="button primary" disabled={busy || unchanged}>
            {busy ? t("Saving…") : saveLabel}
          </button>
        </div>
      </form>
    </Dialog>
  );
}

/** The list only needs the latest mark. Detail views also show earlier corrections. */
export function InvoiceDelivery({
  compact = false,
  ...props
}: DeliveryProps & { compact?: boolean }) {
  const { t, formatDay, dateLocale } = useLanguage();
  const [open, setOpen] = useState(false);
  const history =
    props.invoice.deliveries?.filter(
      (item) => item.number === props.document.number,
    ) ?? [];
  const latest = history.at(-1);
  const sentLabel = (date: string) => t("Sent manually") + " · " + formatDay(date);

  return (
    <div
      className={compact ? "invoice-send compact" : "invoice-send"}
      role="group"
      aria-label={t("Invoice number") + " · " + props.document.number}
    >
      <div className="invoice-send-line">
        <span role="status">
          {latest?.sentOn ? sentLabel(latest.sentOn) : t("No send recorded")}
          {!compact && latest?.recipient && " · " + latest.recipient}
        </span>
        <button
          type="button"
          className={compact ? "text-button" : "button small secondary"}
          onClick={() => setOpen(true)}
        >
          {t(latest?.sentOn ? "Edit send record" : "Mark as sent")}
        </button>
      </div>
      {!compact && history.length > 1 && (
        <details>
          <summary>{t("Send history")}</summary>
          {history.map((item) => (
            <p key={item.id}>
              <small>{new Date(item.recordedAt).toLocaleString(dateLocale)}</small>
              <br />
              {item.sentOn ? sentLabel(item.sentOn) : t("Sent status cleared")}
              {item.recipient && " · " + item.recipient}
            </p>
          ))}
        </details>
      )}
      {open && (
        <SendDialog {...props} previous={latest} close={() => setOpen(false)} />
      )}
    </div>
  );
}
