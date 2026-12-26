/**
 * @file DE-2026.2 direct bank classifications and invoice receipts. EUR
 * payments reuse the checks for direct entries before apportioning the frozen
 * invoice lines. A full GBP settlement goes through currency.ts instead.
 * See docs/accounting.md#amounts-and-instalments.
 */

import type { BankTransaction } from "../../bank";
import type {
  Classification,
  Conversion,
  Expense,
  Payment,
  SalesInvoice,
} from "../../ledger";
import { distribute } from "../calculations/allocation";
import { ratio } from "../calculations/rounding";
import { sterlingPreview } from "./currency";
import {
  checkTreatment,
  hold,
  supported,
  unknownYear,
  unsupportedCurrency,
  unsupportedSale,
  yearEndReview,
} from "./eligibility";
import { nearBoundary } from "./euer";
import { collectedVatLine, collector, type Field } from "./forms";
import { rules2026 as rules } from "./rules";

/**
 * Translate a direct classification into 2026 form contributions or a blocking
 * reason. A transfer can reconcile a statement row without posting income or cost.
 */
export function directPreview(
  c: Pick<
    Classification,
    "kind" | "amount" | "reference" | "vatDate" | "vatMinor"
  >,
  r: Pick<BankTransaction, "date" | "currencyCode" | "amountMinor">,
  status: Expense["status"],
) {
  const { euer, vat, entries } = collector();
  if (!supported(r.date) || (c.vatDate && !supported(c.vatDate)))
    return hold(unknownYear);
  if (c.kind === "transfer") return { entries, reason: null };
  if (r.currencyCode !== "EUR") return hold(unsupportedCurrency);
  if (c.kind === "personal" || c.kind === "personalTax")
    euer(r.amountMinor > 0 ? 108 : 107, c.amount, r.date);
  else if (c.kind === "tax") {
    if (nearBoundary(r.date)) return hold(yearEndReview);
    if (!c.reference)
      return hold(
        "Enter the supporting document reference for this transaction.",
      );
    euer(r.amountMinor < 0 ? 59 : 18, c.amount, r.date);
  } else if (c.kind === "small") {
    if (r.amountMinor < 0 || status !== "SMALL_BUSINESS" || c.vatMinor)
      return hold(checkTreatment);
    if (nearBoundary(r.date)) return hold(yearEndReview);
    if (!c.reference.trim())
      return hold(
        "Enter the supporting document reference for this transaction.",
      );
    euer(12, c.amount, r.date);
  } else if (
    c.kind === "other" ||
    c.kind === "refund" ||
    r.amountMinor < 0 ||
    status !== "REGULAR"
  )
    return hold(checkTreatment);
  else {
    // The 2026 EUR path accepts a manually chosen period within the year.
    // It does not check the month against service or payment as the GBP
    // path does. See docs/codebase-review.md#financial-decisions.
    if (!c.reference || !c.vatDate)
      return hold("Check the document and VAT reporting period.");
    if (nearBoundary(r.date)) return hold(yearEndReview);
    if (c.kind === "standard" || c.kind === "reduced") {
      const rate = rules[c.kind];
      // The 2026 preview accepts a one-cent difference from VAT calculated on the
      // full gross amount. Treat this tolerance as an application rule pending
      // independent review.
      if (
        !c.vatMinor ||
        c.vatMinor >= c.amount ||
        Math.abs(ratio(c.amount, rate, 10000 + rate) - c.vatMinor) > 1
      )
        return hold("Check the VAT amount and category.");
      euer(15, c.amount - c.vatMinor, r.date);
      euer(collectedVatLine, c.vatMinor, r.date);
      vat(c.kind, c.amount - c.vatMinor, c.vatDate);
    } else {
      if (c.vatMinor) return hold(checkTreatment);
      euer(16, c.amount, r.date);
      vat(c.kind, c.amount, c.vatDate);
    }
  }
  return { entries, reason: null };
}

/**
 * Translate an issued line into the treatment used by directPreview. A saved
 * reason takes precedence over its rate, including when the reason is unsupported.
 */
function invoiceTreatment(line: SalesInvoice["lines"][number], country: string) {
  if (line.reason === "REVERSE_CHARGE_EU") return "eu";
  if (line.reason === "REVERSE_CHARGE_DOMESTIC") return "domestic";
  if (line.reason === "OUTSIDE_GERMANY") return "export";
  if (line.reason === "SMALL_BUSINESS" && country === "DE") return "small";
  if (!line.reason && line.rate === rules.standard) return "standard";
  if (!line.reason && line.rate === rules.reduced) return "reduced";
  return null;
}

/**
 * Matching proves payment, while posting needs a separately reviewed tax date. Use
 * the original invoice lines, never the post-fee bank credit.
 * @param before - Cumulative minor units allocated to this invoice before this
 *   payment. The order determines which share receives a rounding cent.
 */
export function invoicePreview(
  invoice: SalesInvoice,
  payment: Payment,
  conversion: Conversion,
  bankCurrency: BankTransaction["currencyCode"],
  before = 0,
) {
  const entries: Field[] = [];
  if (
    !supported(invoice.date) ||
    !supported(payment.date) ||
    !supported(conversion.date)
  )
    return hold(unknownYear);
  if (conversion.vatDate && !supported(conversion.vatDate)) return hold(unknownYear);
  if (conversion.fee === null) return hold("Check the conversion fee before completing tax review.");
  // This gate uses the invoice payment currency. An EUR invoice credited
  // to a foreign bank balance still takes the ordinary EUR path below.
  if (
    payment.currency !== "EUR" &&
    (payment.currency !== "GBP" || bankCurrency !== "EUR")
  )
    return hold(unsupportedCurrency);
  if (payment.date < invoice.date)
    return hold("Check advance payments separately.");
  if (
    invoice.currency !== payment.currency ||
    before < 0 ||
    payment.amount <= 0 ||
    before + payment.amount > invoice.total ||
    (payment.currency !== "EUR" && payment.amount !== invoice.total) ||
    !invoice.lines.length ||
    invoice.lines.reduce((a, l) => a + l.net + l.vat, 0) !== invoice.total
  )
    return hold(checkTreatment);

  // Difference of cumulative shares conserves every line and VAT cent.
  const weights = invoice.lines.map((l) => ({ gross: l.net + l.vat }));
  const start = distribute(weights, before),
    end = distribute(weights, before + payment.amount);
  for (const [k, line] of invoice.lines.entries()) {
    const kind = invoiceTreatment(line, invoice.country);
    if (payment.currency === "GBP") {
      if (
        !kind ||
        kind === "small" ||
        invoice.lines.some(
          (l) => l.reason !== line.reason || l.rate !== line.rate || l.net <= 0,
        )
      )
        return hold(unsupportedSale);
      return sterlingPreview(invoice, payment, conversion, kind);
    }

    if (!kind || line.net <= 0) return hold(checkTreatment);
    const preview = directPreview(
      {
        kind,
        amount: line.net + line.vat,
        reference: invoice.number,
        vatDate: conversion.vatDate,
        vatMinor: line.vat,
      },
      {
        date: payment.date,
        currencyCode: payment.currency,
        amountMinor: payment.amount,
      },
      invoice.status,
    );
    if (preview.reason) return hold(preview.reason);

    const gross = end[k] - start[k];
    if (!gross) continue;
    // Apportion the issued VAT itself. Recomputing VAT on each small
    // receipt can make the settled invoice differ from its frozen total.
    const tax =
      ratio(end[k], line.vat, weights[k].gross) -
      ratio(start[k], line.vat, weights[k].gross);
    // directPreview validates the original line. Only the receipt share is posted.
    for (const entry of preview.entries)
      entries.push({
        ...entry,
        amount:
          entry.form === "EÜR" && entry.line === collectedVatLine ? tax : gross - tax,
      });
  }
  return { entries, reason: null };
}
