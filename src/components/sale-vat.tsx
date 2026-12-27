/**
 * @file Read-only sales VAT period and the first cash VAT acknowledgement.
 * Reviewers correct dates at source. The vault persists the acknowledgement
 * only when a qualifying sale is actually confirmed.
 */

"use client";

import type { Finance } from "@/lib/ledger";
import { taxSettingsOn } from "@/lib/profile-history";
import { formatVatPeriod } from "@/lib/vat-period";
import { useLanguage } from "./language-provider";

/** Show both the event and the period, including before a filing frequency is known. */
export function SaleVatPeriod({
  data, date, service = false, previous,
}: {
  data: Finance;
  date: string | null;
  service?: boolean;
  previous?: string | null;
}) {
  const { t, dateLocale, formatDay } = useLanguage();
  const frequency = date && taxSettingsOn(data, date).vatFrequency;
  return (
    <div className="finance-stack sale-vat-period">
      {date && frequency && (
        <div className="finance-total">
          <span>{t(service ? "VAT period based on service on {date}" : "VAT period based on payment on {date}", {
            date: formatDay(date),
          })}</span>
          <strong>{formatVatPeriod(date, frequency, dateLocale)}</strong>
        </div>
      )}
      {frequency === "NOT_SET" && <small>{t("Check your VAT filing frequency in Tax details.")}</small>}
      {previous && previous.slice(0, 7) !== date?.slice(0, 7) && (
        <small className="posting-warning" role="status">
          {t("Saved VAT date {date}. Review the source date before confirming again.", {
            date: formatDay(previous),
          })}
        </small>
      )}
    </div>
  );
}

/** Leave saving a draft available while the business checks its eligibility. */
export function CashVatAcknowledgement({
  checked, change,
}: {
  checked: boolean;
  change: (checked: boolean) => void;
}) {
  const { t } = useLanguage();
  return (
    <label className="inline-check cash-vat">
      <input type="checkbox" checked={checked} onChange={(event) => change(event.target.checked)} />
      {t("I use cash-based VAT accounting (Istversteuerung) for these sales.")}
    </label>
  );
}
