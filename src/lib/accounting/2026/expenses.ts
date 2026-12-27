/**
 * @file DE-2026.5 purchase preview and compatibility with earlier confirmations.
 * Review the bill as a whole before releasing its VAT, asset and cash entries.
 * See docs/accounting.md#tax-rule-revisions.
 */

import type { BankTransaction } from "../../bank";
import type { Message } from "../../i18n";
import { expenseValidationRules } from "../../tax-rules";
import { evidence, exemptFee, progress, type ExpenseDraft } from "../../ledger";
import { assetDeduction } from "./depreciation";
import {
  checkTreatment,
  revision,
  supported,
  unknownYear,
  yearEndReview,
} from "./eligibility";
import {
  nearBoundary,
  postExpensePayments,
  rentEuerYear,
  yearEndConversionFee,
} from "./euer";
import { collector } from "./forms";
import { impact, inputVatApplies, isReverse, type Impact } from "./items";
import { category2026, rules2026 as rules } from "./rules";
import { expenseVatDay } from "./vat";

const unsupportedPurchase =
  "Foreign purchases are for reconciliation only. EUR valuations cannot enable reporting.";
const assetReview = "Review the asset, business use and depreciation.";

/**
 * Collect provisional postings and reasons in item order. An earlier issue
 * must not hide a later line's review reason or its rent recognition year.
 */
function reviewItems(
  draft: ExpenseDraft,
  items: Impact[],
  { vat, euer }: ReturnType<typeof collector>,
  add: (reason: Message) => void,
) {
  const { expense, payments } = draft;
  const rentYears = new Set<number>();
  for (const [index, item] of expense.items.entries()) {
    const line = category2026[item.category],
      amounts = items[index],
      reverseCharge = isReverse(item.vat);
    if (item.vat === "foreign" && !item.foreignRate)
      add("Enter the foreign VAT rate to save this purchase.");
    if (item.vat === "pending") add("Choose a VAT treatment for each item.");
    if (item.vat === "import")
      add("Check the reason for no VAT. Freiberio can’t complete tax review for imports or other special cases.");
    if (item.vat === "foreign")
      add("Check the foreign VAT on the invoice. Freiberio can’t include purchases with foreign VAT in the tax preview.");
    if (item.vat === "domestic")
      add("Check the reverse charge treatment. Freiberio can’t include domestic reverse charge purchases in the tax preview.");
    if (item.category === "homeRent") {
      for (const payment of payments) {
        const year = rentEuerYear(item, payment.date);
        if (year === null) add("Enter the rent period and due date to determine the EÜR year.");
        else rentYears.add(year);
      }
    }
    if (item.category === "homeRent" && !item.business)
      add("Enter the business-use percentage of your rent.");
    if (item.deduction !== 10000)
      add("Check the income tax deduction limit in advanced settings. Restricted deductions require separate reporting.");
    if (!item.business && item.category !== "homeRent")
      add("Enter the share you use for work. If the purchase is entirely private, classify it as personal in Bank.");
    if (line === "review")
      add("Check the expense category. Freiberio can’t include this category in the tax preview.");
    if (
      (amounts.vat || reverseCharge) &&
      inputVatApplies(item, expense.status) &&
      item.input !== 0 &&
      item.input !== 10000
    )
      add("Check partial input VAT entitlement.");
    if (reverseCharge || amounts.input) {
      if (
        !expense.invoiceChecked ||
        !expense.serviceDate ||
        !expense.received ||
        !expense.vatDate ||
        expense.received < expense.date
      )
        add("Check the document, supply date, receipt date and VAT period.");
      else if (reverseCharge) {
        if (
          item.business !== 10000 ||
          (item.vat === "outside" && expense.date < expense.serviceDate)
        )
          add(checkTreatment);
        const expected = expenseVatDay(expense, item.vat);
        if (!expected) {
          add(unknownYear);
          continue;
        }
        if (expense.vatDate.slice(0, 7) !== expected.slice(0, 7))
          add("Check the VAT reporting period.");
        vat(
          item.vat === "eu" ? "euBase" : "otherBase",
          amounts.net,
          expense.vatDate,
        );
        vat(
          item.vat === "eu" ? "euTax" : "otherTax",
          amounts.reverse,
          expense.vatDate,
        );
        vat("reverseInput", amounts.input, expense.vatDate);
      } else {
        if (
          expense.vatDate.slice(0, 7) !==
          expenseVatDay(expense, item.vat)?.slice(0, 7)
        )
          add("Check the VAT reporting period.");
        vat("input", amounts.input, expense.vatDate);
      }
      if (
        expense.serviceDate &&
        payments.some((payment) => payment.date < expense.serviceDate!)
      )
        add("Check advance payments separately.");
    }

    const deduction = assetDeduction(draft, item, amounts.cost);
    if (deduction === "review") add(assetReview);
    else if (deduction) euer(deduction.line, deduction.amount, deduction.date);
  }
  return rentYears;
}

/**
 * Evaluate the entire draft, including evidence, dated payments and assets.
 * @param feeValue - Euro cents established by conversionFees for a linked charge.
 * @param statement - Qualifying proof from feeStatementIndex, when available.
 * @returns Totals and review reasons even when an issue suppresses all postings.
 */
export function expensePreview(
  expenseDraft: ExpenseDraft,
  feeValue?: number,
  statement?: BankTransaction,
) {
  const { expense, payments } = expenseDraft;
  const items = expense.items.map((item) => impact(item, expense.status));
  const vatDates = items.some(
    (amounts, index) =>
      isReverse(expense.items[index].vat) || amounts.input > 0,
  )
    ? [expense.serviceDate, expense.received, expense.vatDate]
    : [];
  const total = items.reduce(
    (sum, amounts) => ({
      gross: sum.gross + amounts.gross,
      net: sum.net + amounts.net,
      vat: sum.vat + amounts.vat,
    }),
    { gross: 0, net: 0, vat: 0 },
  );

  const postings = collector();
  const reasons = new Set<Message>();
  const add = (reason: Message) => reasons.add(reason);
  const rentOnly = expense.items.every((item) => item.category === "homeRent");
  // A monthly rent bill in scope can have instalments in either year. Confirm
  // their allocation together, then post only the shares belonging to 2026.
  const inRentScope =
    rentOnly &&
    payments.length > 0 &&
    (payments.some((payment) => supported(payment.date)) ||
      expense.items.some(
        (item) => item.rentPeriod?.slice(0, 4) === String(rules.year),
      ));
  if (
    !inRentScope &&
    (!supported(expense.date) ||
      payments.some((payment) => !supported(payment.date)) ||
      vatDates.some((date) => date && !supported(date)))
  )
    add(unknownYear);
  if (
    !expense.supplier.trim() ||
    total.gross !== expense.total ||
    !expense.total
  )
    add("Check the supplier and item total.");
  if (evidence(expense, statement) === "Missing evidence")
    add(
      exemptFee(expense)
        ? "Confirm that you kept the fee statement or add evidence."
        : "Missing evidence",
    );
  if (expense.status !== "REGULAR" && expense.status !== "SMALL_BUSINESS")
    add("Check your VAT status.");

  const foreignFee =
    expense.currency !== "EUR" &&
    feeValue !== undefined &&
    payments.length === 1 &&
    payments[0].method === "conversion" &&
    payments[0].amount === expense.total &&
    expense.items.length === 1 &&
    expense.items[0].category === "conversion";
  if (expense.currency !== "EUR" && !foreignFee) add(unsupportedPurchase);
  if (foreignFee && expense.valuations.length)
    add(
      "Separate fee valuations are unsupported. Keep them for review or clear them only if the settlement value applies.",
    );
  if (
    foreignFee &&
    (expense.items[0].vat !== "exempt" ||
      expense.items[0].business !== 10000 ||
      expense.date !== payments[0].date)
  )
    add(
      "Only wholly business, VAT-exempt foreign fees dated on conversion are supported. Verify the fee statement first.",
    );
  if (!rentOnly && payments.some((payment) => nearBoundary(payment.date))) {
    if (!yearEndConversionFee(expenseDraft)) add(yearEndReview);
    else if (!expense.oneOffConversionFee)
      add("Check whether this fee was charged for just this conversion.");
  }
  const paid = progress(payments, expense.total).paid;
  if (paid > expense.total) add("Payment exceeds the remaining balance.");

  const rentYears = reviewItems(expenseDraft, items, postings, add);
  if (!reasons.size && foreignFee) {
    postings.euer(61, feeValue, payments[0].date);
  } else if (!reasons.size) {
    postExpensePayments(expenseDraft, items, postings.euer);
  }

  return {
    items,
    total,
    vatDates,
    revision,
    rentYears: [...rentYears],
    // Confirmation covers the whole bill. A blocked item must also
    // suppress postings collected from earlier, individually valid items.
    entries: reasons.size ? [] : postings.entries,
    reasons: [...reasons],
    paid,
  };
}

/**
 * Preserve historical confirmations. Ask for review if a changed rule can affect a
 * previously confirmed posting, without rewriting the saved record.
 */
export function currentConfirmation(expenseDraft: ExpenseDraft) {
  const { expense, payments } = expenseDraft;
  return (
    expense.confirmed &&
    expenseValidationRules(expense.rule, expense.currency)?.year === rules.year &&
    (expense.rule !== "DE-2026.1" ||
      (!expense.items.some((item) => category2026[item.category] === 42) &&
        !payments.some((payment) => payment.amount < expense.total)))
  );
}
