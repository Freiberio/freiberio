/**
 * @file Sales VAT source dates and the first cash VAT acknowledgement.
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

/**
 * Only for treatments with a manual period and a daily quote. A month
 * selector cannot distinguish two eligible events in the same month.
 */
export function DailyVatDate({
  data, service, receipt, value, change,
}: {
  data: Finance;
  service: string;
  receipt: string;
  value: string | null;
  change: (date: string) => void;
}) {
  const { t, formatDay, dateLocale } = useLanguage();
  if (service === receipt && value === service)
    return <SaleVatPeriod data={data} date={service} service />;
  const dates = service === receipt ? [service] : [service, receipt];
  const selected = value && dates.includes(value) ? value : "";
  return (
    <label>
      {t("VAT valuation date")}
      <select value={selected} required onChange={(event) => change(event.target.value)}>
        {!selected && <option value="" disabled>{t("Select…")}</option>}
        {dates.map((day) => (
          <option key={day} value={day}>
            {t(day === service ? "VAT period based on service on {date}" : "VAT period based on payment on {date}", {
              date: formatDay(day),
            })} · {formatVatPeriod(day, taxSettingsOn(data, day).vatFrequency, dateLocale)}
          </option>
        ))}
      </select>
    </label>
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
