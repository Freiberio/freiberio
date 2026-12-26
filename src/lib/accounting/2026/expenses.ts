/**
 * @file DE-2026.2 purchase preview and compatibility with earlier confirmations.
 * Review the bill as a whole before releasing its VAT, asset and cash entries.
 * See docs/accounting.md#tax-rule-revisions.
 */

import type { BankTransaction } from "../../bank";
import type { Message } from "../../i18n";
import { evidence, exemptFee, progress, type Draft } from "../../ledger";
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
  draft: Draft,
  items: Impact[],
  { vat, euer }: ReturnType<typeof collector>,
  add: (reason: Message) => void,
) {
  const { expense: e, payments } = draft;
  const rentYears = new Set<number>();
  for (const [index, i] of e.items.entries()) {
    const line = category2026[i.category],
      v = items[index],
      rc = isReverse(i.vat);
    if (i.vat === "foreign" && !i.foreignRate)
      add("Enter the foreign VAT rate to save this purchase.");
    if (i.vat === "pending") add("Choose a VAT treatment for each item.");
    if (i.vat === "import")
      add("Check the reason for no VAT. Freiberio can’t complete tax review for imports or other special cases.");
    if (i.vat === "foreign")
      add("Check the foreign VAT on the invoice. Freiberio can’t include purchases with foreign VAT in the tax preview.");
    if (i.vat === "domestic")
      add("Check the reverse charge treatment. Freiberio can’t include domestic reverse charge purchases in the tax preview.");
    if (i.category === "homeRent") {
      for (const payment of payments) {
        const year = rentEuerYear(i, payment.date);
        if (year === null) add("Enter the rent period and due date to determine the EÜR year.");
        else rentYears.add(year);
      }
    }
    if (i.category === "homeRent" && !i.business)
      add("Enter the business-use percentage of your rent.");
    if (i.deduction !== 10000)
      add("Check the income tax deduction limit in advanced settings. Restricted deductions require separate reporting.");
    if (!i.business && i.category !== "homeRent")
      add("Enter the share you use for work. If the purchase is entirely private, classify it as personal in Bank.");
    if (line === "review")
      add("Check the expense category. Freiberio can’t include this category in the tax preview.");
    if (
      (v.vat || rc) &&
      inputVatApplies(i, e.status) &&
      i.input !== 0 &&
      i.input !== 10000
    )
      add("Check partial input VAT entitlement.");
    if (rc || v.input) {
      if (
        !e.invoiceChecked ||
        !e.serviceDate ||
        !e.received ||
        !e.vatDate ||
        e.received < e.date
      )
        add("Check the document, supply date, receipt date and VAT period.");
      else if (rc) {
        if (
          i.business !== 10000 ||
          (i.vat === "outside" && e.date < e.serviceDate)
        )
          add(checkTreatment);
        const expected = expenseVatDay(e, i.vat);
        if (!expected) {
          add(unknownYear);
          continue;
        }
        if (e.vatDate.slice(0, 7) !== expected.slice(0, 7))
          add("Check the VAT reporting period.");
        vat(i.vat === "eu" ? "euBase" : "otherBase", v.net, e.vatDate);
        vat(i.vat === "eu" ? "euTax" : "otherTax", v.reverse, e.vatDate);
        vat("reverseInput", v.input, e.vatDate);
      } else {
        if (e.vatDate.slice(0, 7) !== expenseVatDay(e, i.vat)?.slice(0, 7))
          add("Check the VAT reporting period.");
        vat("input", v.input, e.vatDate);
      }
      if (e.serviceDate && payments.some((p) => p.date < e.serviceDate!))
        add("Check advance payments separately.");
    }

    const deduction = assetDeduction(draft, i, v.cost);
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
  d: Draft,
  feeValue?: number,
  statement?: BankTransaction,
) {
  const { expense: e, payments } = d;
  const items = e.items.map((i) => impact(i, e.status));
  const vatDates = items.some((v, k) => isReverse(e.items[k].vat) || v.input > 0)
    ? [e.serviceDate, e.received, e.vatDate]
    : [];
  const total = items.reduce(
    (t, v) => ({
      gross: t.gross + v.gross,
      net: t.net + v.net,
      vat: t.vat + v.vat,
    }),
    { gross: 0, net: 0, vat: 0 },
  );

  const postings = collector();
  const reasons = new Set<Message>();
  const add = (m: Message) => reasons.add(m);
  const rentOnly = e.items.every((i) => i.category === "homeRent");
  // A monthly rent bill in scope can have instalments in either year. Confirm
  // their allocation together, then post only the shares belonging to 2026.
  const inRentScope = rentOnly && payments.length > 0 && (
    payments.some((p) => supported(p.date)) ||
    e.items.some((i) => i.rentPeriod?.slice(0, 4) === String(rules.year))
  );
  if (!inRentScope && (
    !supported(e.date) || payments.some((p) => !supported(p.date)) ||
    vatDates.some((v) => v && !supported(v))
  )) add(unknownYear);
  if (!e.supplier.trim() || total.gross !== e.total || !e.total)
    add("Check the supplier and item total.");
  if (evidence(e, statement) === "Missing evidence")
    add(exemptFee(e) ? "Confirm that you kept the fee statement or add evidence." : "Missing evidence");
  if (e.status !== "REGULAR" && e.status !== "SMALL_BUSINESS")
    add("Check your VAT status.");

  const gbpFee =
    e.currency === "GBP" &&
    feeValue !== undefined &&
    payments.length === 1 &&
    payments[0].method === "conversion" &&
    payments[0].amount === e.total &&
    e.items.length === 1 &&
    e.items[0].category === "conversion";
  if (e.currency !== "EUR" && !gbpFee) add(unsupportedPurchase);
  if (gbpFee && e.valuations.length)
    add(
      "Separate fee valuations are unsupported. Keep them for review or clear them only if the settlement value applies.",
    );
  if (
    gbpFee &&
    (e.items[0].vat !== "exempt" ||
      e.items[0].business !== 10000 ||
      e.date !== payments[0].date)
  )
    add(
      "Only wholly business, exempt GBP fees dated on conversion are supported. Verify the fee statement first.",
    );
  if (!rentOnly && payments.some((p) => nearBoundary(p.date))) {
    if (!yearEndConversionFee(d)) add(yearEndReview);
    else if (!e.oneOffConversionFee)
      add("Check whether this fee was charged for just this conversion.");
  }
  const paid = progress(payments, e.total).paid;
  if (paid > e.total) add("Payment exceeds the remaining balance.");

  const rentYears = reviewItems(d, items, postings, add);
  if (!reasons.size && gbpFee) {
    postings.euer(61, feeValue, payments[0].date);
  } else if (!reasons.size) {
    postExpensePayments(d, items, postings.euer);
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
export function currentConfirmation(d: Draft) {
  const { expense: e, payments } = d;
  return (
    e.confirmed &&
    (e.rule === rules.id ||
      (e.rule === "DE-2026.1" &&
        !e.items.some((i) => category2026[i.category] === 42) &&
        !payments.some((p) => p.amount < e.total)))
  );
}
