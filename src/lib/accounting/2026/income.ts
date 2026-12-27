/**
 * @file DE-2026.4 direct bank classifications and invoice receipts. EUR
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
import { sterlingPreview, supportsSettlement } from "./currency";
import {
  checkTreatment,
  hold,
  supported,
  unknownYear,
  unsupportedCurrency,
  unsupportedSettlement,
  unsupportedSale,
  yearEndReview,
} from "./eligibility";
import { nearBoundary } from "./euer";
import { cashSale, invoiceTiming, matchesVatDate } from "./sale-timing";
import { collectedVatLine, collector, type Field } from "./forms";
import { rules2026 as rules } from "./rules";

type DirectSale = Pick<
  Classification,
  "kind" | "amount" | "reference" | "vatDate" | "vatMinor"
>;
type StatementRow = Pick<BankTransaction, "date" | "currencyCode" | "amountMinor">;

/**
 * Translate a direct classification into 2026 form contributions or a blocking
 * reason. A transfer can reconcile a statement row without posting income or cost.
 */
export function previousDirectPreview(
  classification: DirectSale,
  row: StatementRow,
  status: Expense["status"],
) {
  const { euer, vat, entries } = collector();
  if (
    !supported(row.date) ||
    (classification.vatDate && !supported(classification.vatDate))
  )
    return hold(unknownYear);
  if (classification.kind === "transfer") return { entries, reason: null };
  if (row.currencyCode !== "EUR") return hold(unsupportedCurrency);
  if (
    classification.kind === "personal" ||
    classification.kind === "personalTax"
  )
    euer(row.amountMinor > 0 ? 108 : 107, classification.amount, row.date);
  else if (classification.kind === "tax") {
    if (nearBoundary(row.date)) return hold(yearEndReview);
    if (!classification.reference)
      return hold(
        "Enter the supporting document reference for this transaction.",
      );
    euer(row.amountMinor < 0 ? 59 : 18, classification.amount, row.date);
  } else if (classification.kind === "small") {
    if (
      row.amountMinor < 0 ||
      status !== "SMALL_BUSINESS" ||
      classification.vatMinor
    )
      return hold(checkTreatment);
    if (nearBoundary(row.date)) return hold(yearEndReview);
    if (!classification.reference.trim())
      return hold(
        "Enter the supporting document reference for this transaction.",
      );
    euer(12, classification.amount, row.date);
  } else if (
    classification.kind === "other" ||
    classification.kind === "refund" ||
    row.amountMinor < 0 ||
    status !== "REGULAR"
  )
    return hold(checkTreatment);
  else {
    // DE-2026.2 accepted a manually chosen period. Keep that check for
    // restoration. Current confirmations pass the source-date checks below.
    if (!classification.reference || !classification.vatDate)
      return hold("Check the document and VAT reporting period.");
    if (nearBoundary(row.date)) return hold(yearEndReview);
    if (
      classification.kind === "standard" ||
      classification.kind === "reduced"
    ) {
      const rate = rules[classification.kind];
      // The 2026 preview accepts a one-cent difference from VAT calculated on the
      // full gross amount. Treat this tolerance as an application rule pending
      // independent review.
      if (
        !classification.vatMinor ||
        classification.vatMinor >= classification.amount ||
        Math.abs(
          ratio(classification.amount, rate, 10000 + rate) -
            classification.vatMinor,
        ) > 1
      )
        return hold("Check the VAT amount and category.");
      euer(15, classification.amount - classification.vatMinor, row.date);
      euer(collectedVatLine, classification.vatMinor, row.date);
      vat(
        classification.kind,
        classification.amount - classification.vatMinor,
        classification.vatDate,
      );
    } else {
      if (classification.vatMinor) return hold(checkTreatment);
      euer(16, classification.amount, row.date);
      vat(classification.kind, classification.amount, classification.vatDate);
    }
  }
  return { entries, reason: null };
}

/**
 * Translate an issued line into the treatment used by the direct entries. A saved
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
 * @param amountPreviouslyPaid - Minor units allocated to this invoice before the current
 *   payment. The order determines which share receives a rounding cent.
 */
export function previousInvoicePreview(
  invoice: SalesInvoice,
  payment: Payment,
  conversion: Conversion,
  bankCurrency: BankTransaction["currencyCode"],
  amountPreviouslyPaid = 0,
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
  // Revisions 2 and 3 allowed any destination for a EUR invoice. Keep
  // this check for restore. Current reports check both currencies first.
  if (
    payment.currency !== "EUR" &&
    (payment.currency !== "GBP" || bankCurrency !== "EUR")
  )
    return hold(unsupportedCurrency);
  if (payment.date < invoice.date)
    return hold("Check advance payments separately.");
  if (
    invoice.currency !== payment.currency ||
    amountPreviouslyPaid < 0 ||
    payment.amount <= 0 ||
    amountPreviouslyPaid + payment.amount > invoice.total ||
    (payment.currency !== "EUR" && payment.amount !== invoice.total) ||
    !invoice.lines.length ||
    invoice.lines.reduce((sum, line) => sum + line.net + line.vat, 0) !==
      invoice.total
  )
    return hold(checkTreatment);

  // Difference of cumulative shares conserves every line and VAT cent.
  const weights = invoice.lines.map((line) => ({ gross: line.net + line.vat }));
  const sharesBefore = distribute(weights, amountPreviouslyPaid),
    sharesAfter = distribute(weights, amountPreviouslyPaid + payment.amount);
  for (const [index, line] of invoice.lines.entries()) {
    const kind = invoiceTreatment(line, invoice.country);
    if (payment.currency === "GBP") {
      if (
        !kind ||
        kind === "small" ||
        invoice.lines.some(
          (otherLine) =>
            otherLine.reason !== line.reason ||
            otherLine.rate !== line.rate ||
            otherLine.net <= 0,
        )
      )
        return hold(unsupportedSale);
      return sterlingPreview(invoice, payment, conversion, kind);
    }

    if (!kind || line.net <= 0) return hold(checkTreatment);
    const preview = previousDirectPreview(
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

    const gross = sharesAfter[index] - sharesBefore[index];
    if (!gross) continue;
    // Apportion the issued VAT itself. Recomputing VAT on each small
    // receipt can make the settled invoice differ from its frozen total.
    const tax =
      ratio(sharesAfter[index], line.vat, weights[index].gross) -
      ratio(sharesBefore[index], line.vat, weights[index].gross);
    // The shared calculation validates the original line. Only the receipt share is posted.
    for (const entry of preview.entries)
      entries.push({
        ...entry,
        amount:
          entry.form === "EÜR" && entry.line === collectedVatLine ? tax : gross - tax,
      });
  }
  return { entries, reason: null };
}

/**
 * Keep the original bank row for reconciliation. Only a documented receipt
 * correction on an ordinary sale changes the cash date used for both forms.
 */
export function directPreview(
  classification: DirectSale &
    Pick<Classification, "receivedOn" | "serviceDate" | "rule"> & { confirmed?: boolean },
  row: StatementRow,
  status: Expense["status"],
) {
  const cash = cashSale(classification.kind);
  const eu = classification.kind === "eu";
  const received = classification.receivedOn ?? row.date;
  if ((classification.receivedOn && !cash) || (classification.serviceDate && !eu))
    return hold(checkTreatment);
  if (cash && !matchesVatDate(classification, received))
    return hold("Review the VAT date against the original payment date.");
  if (eu && (!classification.serviceDate ||
      !matchesVatDate(classification, classification.serviceDate)))
    return hold("Check the service completion date for this EU B2B sale.");
  if (!supported(row.date)) return hold(unknownYear);
  return previousDirectPreview(classification, { ...row, date: received }, status);
}

/** Revision 3 added source dates. Its saved decisions still validate here. */
export function timedInvoicePreview(
  invoice: SalesInvoice,
  payment: Payment,
  conversion: Conversion,
  bankCurrency: BankTransaction["currencyCode"],
  amountPreviouslyPaid = 0,
) {
  if (!supported(payment.date) || !supported(invoice.date) || !supported(conversion.date))
    return hold(unknownYear);
  const timing = invoiceTiming(invoice);
  if (timing === "mixed")
    return hold("Review invoice lines with different VAT timing separately.");
  if (timing === "receipt" && !matchesVatDate(conversion, payment.date))
    return hold("Review the VAT date against the original payment date.");
  if (timing === "service" && !matchesVatDate(conversion, invoice.serviceDate))
    return hold("Check the service completion date for this EU B2B sale.");
  return previousInvoicePreview(invoice, payment, conversion, bankCurrency, amountPreviouslyPaid);
}

/** Hold unsupported pairs even if an earlier review accepted the sale. */
export function invoicePreview(
  invoice: SalesInvoice,
  payment: Payment,
  conversion: Conversion,
  bankCurrency: BankTransaction["currencyCode"],
  amountPreviouslyPaid = 0,
) {
  if (!supportsSettlement(invoice.currency, bankCurrency))
    return hold(unsupportedSettlement);
  return timedInvoicePreview(invoice, payment, conversion, bankCurrency, amountPreviouslyPaid);
}
