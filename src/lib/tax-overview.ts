/**
 * @file Build the Taxes view from accounting.summary, outstanding invoices and dated
 * profile settings. Totals can coexist with unresolved work. See
 * docs/accounting.md#taxes.
 */

import {
  calculatorFor,
  inVatPeriod,
  isReverse,
  summary,
  supported,
  type TaxReview,
} from "./accounting";
import { invoiceTiming } from "./accounting/2026/sale-timing";
import { invoicePath } from "./routes";
import { parseInteractiveAmount } from "./bank";
import { invoiceBalances, type Finance } from "./ledger";
import { settingsInYear } from "./profile-history";
import { reportingRules, supportedYears } from "./tax-rules";

export type TaxFields = ReturnType<typeof summary>["fields"];

/**
 * Ordinary cash VAT is assessed per receipt. Only special treatments can
 * still need review of an unpaid balance before a payment is linked.
 */
export function invoiceChecks(data: Finance) {
  const { balance } = invoiceBalances(data.ledger);
  return data.invoices.filter(
    (invoice) =>
      invoice.status === "REGULAR" &&
      invoiceTiming(invoice) !== "receipt" &&
      (supported(invoice.date) || supported(invoice.serviceDate)) &&
      balance(invoice.id, invoice.total).outstanding > 0,
  );
}

/** Count the same candidates used by the invoice review links. */
export function invoiceCheckCount(data: Finance) {
  return invoiceChecks(data).length;
}

/**
 * Open a single affected invoice directly, otherwise point to the filtered review
 * list.
 */
export function invoiceCheckPath(checks: Finance["invoices"]) {
  return checks.length === 1
    ? invoicePath(checks[0].id)
    : "/invoices#invoice-checks";
}

/**
 * Collect pending work reachable from one bank row, including a generated fee that
 * has no separate bank match.
 */
export function transactionReviewItems(
  data: Finance,
  pending: TaxReview[],
  bankId: string,
) {
  const payments = new Set(
    data.ledger.matches
      .filter((match) => match.bankId === bankId)
      .map((match) => match.paymentId),
  );
  const expenses = new Set<string>();
  for (const allocation of data.ledger.allocations) {
    if (allocation.kind === "expense" && payments.has(allocation.paymentId))
      expenses.add(allocation.target);
  }
  for (const conversion of data.ledger.conversions) {
    if (conversion.feeExpense && payments.has(conversion.paymentId))
      expenses.add(conversion.feeExpense);
  }
  return pending.filter((item) => item.kind === "bank" ? item.id === bankId : expenses.has(item.id));
}

/**
 * Assemble the EÜR, periodic VAT and annual VAT views and indicate whether the
 * estimate is incomplete. Keep cross-year pending items available for navigation.
 */
export function taxOverview(data: Finance, period: string, year: number = reportingRules.year) {
  const calculator = calculatorFor(year);
  const { fields, pending, toClassify, rentYears } = summary(data, period, year);
  const years = new Set<number>([...supportedYears, ...rentYears]);
  for (const item of pending) for (const year of item.years) years.add(year);
  for (const row of data.rows) years.add(Number(row.date.slice(0, 4)));
  for (const invoice of data.invoices)
    years.add(Number(invoice.date.slice(0, 4)));
  // A correction can be the only document in a later year. Make that
  // year selectable without assigning the correction to a tax period.
  for (const adjustment of data.ledger.adjustments ?? [])
    years.add(Number(adjustment.date.slice(0, 4)));

  const income = fields.filter((field) => field.form === "EÜR");
  const advances = fields.filter((field) => field.form === "UStVA");
  const annual = fields.filter((field) => field.form === "USt 2 A");
  // Compare VAT received in cash with the advance return for the same
  // period. The 2026 EÜR contribution uses payment day, so it can fall
  // in a different month from the sale's selected VAT period.
  const receipts =
    income.find((field) => field.line === calculator?.collectedVatLine)
      ?.contributions ?? [];
  const collected = receipts.reduce(
    (sum, contribution) =>
      inVatPeriod(contribution.date, period, year)
        ? sum + contribution.amount
        : sum,
    0,
  );
  const checks = invoiceChecks(data).filter((invoice) =>
    [invoice.date, invoice.serviceDate].some((date) =>
      date.startsWith(year + "-"),
    ),
  );
  const unmatchedSales = checks.length > 0;
  const settings = settingsInYear(data, year);
  const showVat =
    !!calculator &&
    (settings.some((setting) => setting.vatStatus === "REGULAR") ||
      !!annual.length ||
      unmatchedSales ||
      data.ledger.expenses.some(
        (expense) =>
          (expense.vatDate ?? expense.date).startsWith(year + "-") &&
          expense.items.some((item) => isReverse(item.vat)),
      ));
  // A details document changes only the buyer's street. Cancellations and
  // replacements still need a separate decision about the affected returns,
  // even when a bank debit accounts for the entire customer credit.
  const financialAdjustments = (data.ledger.adjustments ?? []).filter(
    (adjustment) => adjustment.kind !== "details",
  );
  const incomplete =
    !calculator ||
    financialAdjustments.length > 0 ||
    unmatchedSales ||
    toClassify.some((row) => row.date.startsWith(year + "-")) ||
    pending.some((review) => review.years.includes(year));

  return {
    years: [...years].sort((a, b) => b - a),
    pending,
    toClassify,
    financialAdjustments,
    incomplete,
    invoiceChecks: checks.length,
    invoiceHref: invoiceCheckPath(checks),
    unmatchedSales,
    income: { fields: income, totals: calculator?.businessTotals(income) ?? null },
    period:
      showVat && settings.some((setting) => setting.vatFrequency !== "YEARLY")
        ? {
            fields: advances,
            totals: calculator.vatTotals(advances, 0),
            collected,
          }
        : null,
    annual: showVat ? { fields: annual, totals: calculator.vatTotals(annual, 1) } : null,
  };
}

/**
 * A bank payment to the tax office cannot establish the declared amount. This
 * optional, signed worksheet input never becomes a ledger posting.
 */
export function annualBalance(
  report: ReturnType<typeof taxOverview>,
  text: string,
) {
  const declared = parseInteractiveAmount(text, "EUR", "signed");
  const net = report.annual?.totals?.net;
  return {
    declared,
    balance:
      report.incomplete || net == null || declared === null
        ? null
        : net - declared,
  };
}
