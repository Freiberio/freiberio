/**
 * @file DE-2026.4 recognition of GBP invoice receipts and their linked fees.
 * exchange.ts owns the rate arithmetic. This module decides which valuations
 * qualify and when the receipt, VAT and difference reach the worksheets.
 * See docs/accounting.md#confirming-a-gbp-receipt-in-2026.
 */

import { maxBankAmount } from "../../bank";
import type { CurrencyCode } from "../../billing";
import { euros, settlement, valuationSchema } from "../../exchange";
import type { Conversion, Finance, Payment, SalesInvoice } from "../../ledger";
import { ratio } from "../calculations/rounding";
import { hold, supported, unknownYear, unsupportedSale } from "./eligibility";
import { nearBoundary } from "./euer";
import { collectedVatLine, collector } from "./forms";

/**
 * Matching the net credit does not value a retained foreign balance. The
 * only foreign receipt we can value is a full GBP settlement into EUR.
 * The invoice preview checks the amounts and evidence separately.
 */
export function supportsSettlement(invoice: CurrencyCode, bank: CurrencyCode) {
  return bank === "EUR" && (invoice === "EUR" || invoice === "GBP");
}

/**
 * Only a fee paid from a linked GBP receipt into EUR qualifies. The euro equivalent
 * is the difference of the two rounded settlement legs, so a half-cent on the
 * principal never becomes a second exchange gain or loss.
 * @returns Eligible euro-cent amounts keyed by the generated fee expense ID.
 */
export function conversionFees({ ledger, rows }: Finance) {
  const values = new Map<string, number>();
  const accounts = new Map(rows.map((row) => [row.id, row.currencyCode]));
  const targets = new Map(
    ledger.matches.map((match) => [
      match.paymentId,
      accounts.get(match.bankId),
    ]),
  );
  const payments = new Map(
    ledger.payments.map((payment) => [payment.id, payment]),
  );
  for (const conversion of ledger.conversions) {
    const payment = payments.get(conversion.paymentId);
    if (
      conversion.fee === null ||
      !conversion.feeExpense ||
      conversion.feeCurrency !== "GBP" ||
      payment?.currency !== "GBP" ||
      targets.get(conversion.paymentId) !== "EUR"
    )
      continue;
    const { fee } = settlement(
      payment.amount,
      payment.currency,
      "EUR",
      conversion.rate,
      conversion.fee,
      conversion.feeCurrency,
    );
    if (fee > 0 && fee <= maxBankAmount) values.set(conversion.feeExpense, fee);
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
  payment: Payment,
  conversion: Conversion,
  kind: "standard" | "reduced" | "eu" | "export" | "domestic",
) {
  const { entries, vat, euer } = collector();
  if (invoice.status !== "REGULAR") return hold(unsupportedSale);
  if (!supported(invoice.serviceDate)) return hold(unknownYear);
  if (conversion.fee === null)
    return hold("Check the conversion fee before completing tax review.");
  if (
    (nearBoundary(payment.date) || nearBoundary(conversion.date)) &&
    !conversion.oneOff
  )
    return hold(
      "Check whether this invoice payment was due on a regular schedule.",
    );
  const incomeValuation = conversion.valuations.find(
    (valuation) => valuation.purpose === "income",
  );
  const vatValuation = conversion.valuations.find(
    (valuation) => valuation.purpose === "vat",
  );
  if (
    !incomeValuation ||
    !valuationSchema.safeParse(incomeValuation).success ||
    incomeValuation.currency !== "GBP" ||
    incomeValuation.date !== payment.date
  )
    return hold(
      "Enter the GBP receipt rate and source for the payment date under EÜR valuation.",
    );
  if (
    !conversion.vatDate ||
    ![invoice.serviceDate, payment.date].some(
      (day) => day.slice(0, 7) === conversion.vatDate!.slice(0, 7),
    ) ||
    (kind === "eu" &&
      conversion.vatDate.slice(0, 7) !== invoice.serviceDate.slice(0, 7))
  )
    return hold(
      "Set the VAT reporting month for the service or, where permitted, receipt. EU B2B services use the service month.",
    );
  if (
    !vatValuation ||
    !valuationSchema.safeParse(vatValuation).success ||
    vatValuation.currency !== "GBP" ||
    vatValuation.date.slice(0, 7) !== conversion.vatDate.slice(0, 7)
  )
    return hold(
      "Enter the VAT rate and source for the reporting month under VAT valuation.",
    );
  let receiptValue, vatBase, proceedsBeforeFee;
  const invoiceNet = invoice.lines.reduce((sum, line) => sum + line.net, 0);
  try {
    // Keep gross value on receipt, net VAT base for the reporting month
    // (§ 16(6) UStG) and pre-fee exchange proceeds separate. The 2026
    // EÜR valuation method still needs independent review.
    receiptValue = euros(payment.amount, incomeValuation);
    vatBase = euros(invoiceNet, vatValuation);
    proceedsBeforeFee = settlement(
      payment.amount,
      "GBP",
      "EUR",
      conversion.rate,
      conversion.fee,
      conversion.feeCurrency,
    ).before;
  } catch {
    return hold("Check the amount and rate.");
  }
  if (
    [receiptValue, vatBase, proceedsBeforeFee].some(
      (amount) => !amount || amount > maxBankAmount,
    )
  )
    return hold("Check the amount and rate.");
  if (!conversion.fxReviewed)
    return hold(
      "Verify the receipt, both valuations and attribution of the full conversion before confirming.",
    );
  if (kind === "standard" || kind === "reduced") {
    const receivedNet = ratio(receiptValue, invoiceNet, payment.amount);
    euer(15, receivedNet, payment.date);
    euer(collectedVatLine, receiptValue - receivedNet, payment.date);
  } else euer(16, receiptValue, payment.date);
  vat(kind, vatBase, conversion.vatDate);
  // Compare before fees because the fee has its own expense. The 2026
  // gain/loss line choices are assumptions requiring independent review
  // (docs/accounting.md, “Confirming a GBP receipt in 2026”).
  const difference = proceedsBeforeFee - receiptValue;
  if (difference) {
    euer(difference > 0 ? 16 : 61, Math.abs(difference), conversion.date);
    entries.at(-1)!.difference = true;
  }
  return { entries, reason: null };
}
