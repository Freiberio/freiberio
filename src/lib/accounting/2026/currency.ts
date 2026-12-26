/**
 * @file DE-2026.2 recognition of GBP invoice receipts and their linked fees.
 * exchange.ts owns the rate arithmetic. This module decides which valuations
 * qualify and when the receipt, VAT and difference reach the worksheets.
 * See docs/accounting.md#confirming-a-gbp-receipt-in-2026.
 */

import { maxBankAmount } from "../../bank";
import { euros, settlement, valuationSchema } from "../../exchange";
import type { Conversion, Finance, Payment, SalesInvoice } from "../../ledger";
import { ratio } from "../calculations/rounding";
import { hold, supported, unknownYear, unsupportedSale } from "./eligibility";
import { nearBoundary } from "./euer";
import { collectedVatLine, collector } from "./forms";

/**
 * Only a fee paid from a linked GBP receipt into EUR qualifies. The euro equivalent
 * is the difference of the two rounded settlement legs, so a half-cent on the
 * principal never becomes a second exchange gain or loss.
 * @returns Eligible euro-cent amounts keyed by the generated fee expense ID.
 */
export function conversionFees({ ledger, rows }: Finance) {
  const values = new Map<string, number>();
  const accounts = new Map(rows.map((r) => [r.id, r.currencyCode]));
  const targets = new Map(
    ledger.matches.map((m) => [m.paymentId, accounts.get(m.bankId)]),
  );
  const payments = new Map(ledger.payments.map((p) => [p.id, p]));
  for (const c of ledger.conversions) {
    const p = payments.get(c.paymentId);
    if (
      c.fee === null || !c.feeExpense ||
      c.feeCurrency !== "GBP" ||
      p?.currency !== "GBP" ||
      targets.get(c.paymentId) !== "EUR"
    )
      continue;
    const { fee } = settlement(
      p.amount,
      p.currency,
      "EUR",
      c.rate,
      c.fee,
      c.feeCurrency,
    );
    if (fee > 0 && fee <= maxBankAmount) values.set(c.feeExpense, fee);
  }
  return values;
}

/**
 * Evaluate one GBP receipt converted in full. Keep receipt valuation, VAT period and
 * exchange date separate. The gain and loss mappings are product assumptions awaiting
 * independent review.
 */
export function sterlingPreview(
  invoice: SalesInvoice,
  p: Payment,
  c: Conversion,
  kind: "standard" | "reduced" | "eu" | "export" | "domestic",
) {
  const { entries, vat, euer } = collector();
  if (invoice.status !== "REGULAR") return hold(unsupportedSale);
  if (!supported(invoice.serviceDate))
    return hold(unknownYear);
  if (c.fee === null) return hold("Check the conversion fee before completing tax review.");
  if ((nearBoundary(p.date) || nearBoundary(c.date)) && !c.oneOff)
    return hold("Check whether this invoice payment was due on a regular schedule.");
  const income = c.valuations.find((v) => v.purpose === "income");
  const tax = c.valuations.find((v) => v.purpose === "vat");
  if (
    !income ||
    !valuationSchema.safeParse(income).success ||
    income.currency !== "GBP" ||
    income.date !== p.date
  )
    return hold(
      "Enter the GBP receipt rate and source for the payment date under EÜR valuation.",
    );
  if (
    !c.vatDate ||
    ![invoice.serviceDate, p.date].some(
      (day) => day.slice(0, 7) === c.vatDate!.slice(0, 7),
    ) ||
    (kind === "eu" && c.vatDate.slice(0, 7) !== invoice.serviceDate.slice(0, 7))
  )
    return hold(
      "Set the VAT reporting month for the service or, where permitted, receipt. EU B2B services use the service month.",
    );
  if (
    !tax ||
    !valuationSchema.safeParse(tax).success ||
    tax.currency !== "GBP" ||
    tax.date.slice(0, 7) !== c.vatDate.slice(0, 7)
  )
    return hold(
      "Enter the VAT rate and source for the reporting month under VAT valuation.",
    );
  let proceeds, base, before;
  const net = invoice.lines.reduce((a, l) => a + l.net, 0);
  try {
    // Keep gross value on receipt, net VAT base for the reporting month
    // (§ 16(6) UStG) and pre-fee exchange proceeds separate. The 2026
    // EÜR valuation method still needs independent review.
    proceeds = euros(p.amount, income);
    base = euros(net, tax);
    before = settlement(
      p.amount,
      "GBP",
      "EUR",
      c.rate,
      c.fee,
      c.feeCurrency,
    ).before;
  } catch {
    return hold("Check the amount and rate.");
  }
  if ([proceeds, base, before].some((v) => !v || v > maxBankAmount))
    return hold("Check the amount and rate.");
  if (!c.fxReviewed)
    return hold(
      "Verify the receipt, both valuations and attribution of the full conversion before confirming.",
    );
  if (kind === "standard" || kind === "reduced") {
    const receivedNet = ratio(proceeds, net, p.amount);
    euer(15, receivedNet, p.date);
    euer(collectedVatLine, proceeds - receivedNet, p.date);
  } else euer(16, proceeds, p.date);
  vat(kind, base, c.vatDate);
  // Compare before fees because the fee has its own expense. The 2026
  // gain/loss line choices are assumptions requiring independent review
  // (docs/accounting.md, “Confirming a GBP receipt in 2026”).
  const difference = before - proceeds;
  if (difference) {
    euer(difference > 0 ? 16 : 61, Math.abs(difference), c.date);
    entries.at(-1)!.difference = true;
  }
  return { entries, reason: null };
}
