/**
 * @file Which event determines the VAT period for a sale under DE-2026.4.
 * Filing frequency only groups that date. Keep the receipt, service, bank
 * booking and exchange dates distinct. See docs/accounting.md#vat-reporting-period.
 */

import type { Classification, SalesInvoice } from "../../ledger";
import { rules2026 } from "./rules";

/** Ordinary domestic sales use each receipt under § 13(1) no. 1(b) UStG. */
export function cashSale(kind: Classification["kind"]) {
  return kind === "standard" || kind === "reduced";
}

/**
 * A payment has one VAT date. Mixed rates are fine, but a combination of
 * different timing rules needs separate review. Preserve the existing review
 * path for other treatments such as sales outside Germany.
 */
export function invoiceTiming(invoice: SalesInvoice) {
  if (invoice.status !== "REGULAR" || !invoice.lines.length) return "none";
  const methods = new Set(invoice.lines.map((line) => {
    if (line.reason === "REVERSE_CHARGE_EU") return "service";
    if (!line.reason && (line.rate === rules2026.standard || line.rate === rules2026.reduced))
      return "receipt";
    return "manual";
  }));
  if (methods.size > 1) return "mixed";
  if (methods.has("service")) return "service";
  return methods.has("receipt") ? "receipt" : "manual";
}

/** Qualifying EU B2B services use the service period under § 18b UStG in every currency. */
export function invoiceVatDate(
  timing: ReturnType<typeof invoiceTiming>,
  serviceDate: string,
  received: string,
  selected: string | null,
) {
  switch (timing) {
    case "receipt": return received;
    case "service": return serviceDate;
    case "manual": return selected ?? serviceDate;
    default: return null;
  }
}

/**
 * Earlier selectors saved a representative day. Keep a compatible month
 * intact, but never treat a quarter marker as evidence for another month.
 * New confirmations must use the exact source day.
 */
export function matchesVatDate(
  record: { vatDate: string | null; confirmed?: boolean; rule?: string | null },
  expected: string,
) {
  if (record.vatDate === expected) return true;
  return !!record.confirmed &&
    (record.rule === "DE-2026.2" || record.rule === undefined) &&
    record.vatDate?.slice(0, 7) === expected.slice(0, 7);
}
