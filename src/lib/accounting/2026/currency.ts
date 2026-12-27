/**
 * @file DE-2026.5 recognition of foreign invoice receipts and their linked fees.
 * exchange.ts owns the rate arithmetic. This module decides which valuations
 * qualify and when the receipt, VAT and difference reach the worksheets.
 * See docs/accounting.md#settlement-currencies-in-2026.
 */

import { maxBankAmount } from "../../bank";
import type { CurrencyCode } from "../../billing";
import type { ReviewRevision } from "../../tax-rules";
import { euros, settlement, valuationSchema } from "../../exchange";
import type { Conversion, Finance, Payment, SalesInvoice } from "../../ledger";
import { ratio } from "../calculations/rounding";
import { hold, supported, unknownYear, unsupportedSale } from "./eligibility";
import { nearBoundary } from "./euer";
import { collectedVatLine, collector } from "./forms";
import { rules2026 } from "./rules";

// The 2026 BMF table covers twelve invoice currencies. Decide the evidence
// required for a new currency before enabling it in the preview. See
// docs/accounting.md#settlement-currencies-in-2026 for the source and limits.
const vatRates = {
  GBP: "monthly", USD: "monthly", CHF: "monthly", CAD: "monthly",
  AUD: "monthly", NZD: "monthly", DKK: "monthly", SEK: "monthly",
  NOK: "monthly", PLN: "monthly", CZK: "monthly", JPY: "monthly",
  KWD: "daily", BHD: "daily", OMR: "daily", TND: "daily",
} as const satisfies Record<Exclude<CurrencyCode, "EUR">, "monthly" | "daily">;

/** Missing a particular month's publication does not change the currency's method. */
export function requiresDailyVatRate(currency: CurrencyCode) {
  return currency !== "EUR" && vatRates[currency] === "daily";
}

/** A monthly valuation can use a representative day. A daily quote needs the exact date. */
export function matchesVatQuoteDate(currency: CurrencyCode, date: string, vatDate: string) {
  return requiresDailyVatRate(currency)
    ? date === vatDate
    : date.slice(0, 7) === vatDate.slice(0, 7);
}

/**
 * Only validation of a historical decision supplies a revision. Revisions
 * 2 and 3 allowed EUR invoices into any balance. Revision 4 closed that gap.
 * Revision 5 extends the sterling calculation to all reviewed currencies.
 */
export function supportsSettlement(
  invoice: CurrencyCode,
  bank: CurrencyCode,
  revision: ReviewRevision = rules2026.id,
) {
  if (bank !== "EUR")
    return invoice === "EUR" && (revision === "DE-2026.2" || revision === "DE-2026.3");
  if (invoice === "EUR") return true;
  return revision === "DE-2026.5" ? Object.hasOwn(vatRates, invoice) : invoice === "GBP";
}

/**
 * Value only a source-currency charge on an eligible receipt into EUR. The euro equivalent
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
    const bank = targets.get(conversion.paymentId);
    if (
      !payment || !bank ||
      !conversion.fee || !conversion.feeExpense ||
      payment.currency === "EUR" ||
      conversion.feeCurrency !== payment.currency ||
      !supportsSettlement(payment.currency, bank)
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
 * Evaluate one foreign receipt converted in full. Keep receipt valuation, VAT period and
 * exchange date separate. The gain and loss mappings are product assumptions awaiting
 * independent review.
 */
export function foreignSalePreview(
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
    incomeValuation.currency !== payment.currency ||
    incomeValuation.date !== payment.date
  )
    return hold(
      "Enter the exchange rate and source for the payment date under EÜR valuation.",
    );
  // An old period marker such as the first of a month is insufficient
  // evidence for a daily quote, even if both saved dates use that marker.
  const daily = requiresDailyVatRate(payment.currency);
  const vatDate = conversion.vatDate;
  const events = kind === "eu" ? [invoice.serviceDate] : [invoice.serviceDate, payment.date];
  if (!vatDate || !events.some((day) => matchesVatQuoteDate(payment.currency, day, vatDate)))
    return hold(daily
      ? "Use the service date or the applicable receipt date for the daily VAT rate."
      : "Set the VAT reporting month for the service or, where permitted, receipt. EU B2B services use the service month.");

  if (
    !vatValuation ||
    !valuationSchema.safeParse(vatValuation).success ||
    vatValuation.currency !== payment.currency ||
    !matchesVatQuoteDate(payment.currency, vatValuation.date, vatDate)
  )
    return hold(daily
      ? "Enter the documented exchange rate and source for the VAT date under VAT valuation."
      : "Enter the VAT rate and source for the reporting month under VAT valuation.");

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
      payment.currency,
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
  vat(kind, vatBase, vatDate);
  // Compare before fees because the fee has its own expense. The 2026
  // gain/loss line choices are assumptions requiring independent review
  // (docs/accounting.md, “Settlement currencies in 2026”).
  const difference = proceedsBeforeFee - receiptValue;
  if (difference) {
    euer(difference > 0 ? 16 : 61, Math.abs(difference), conversion.date);
    entries.at(-1)!.difference = true;
  }
  return { entries, reason: null };
}
