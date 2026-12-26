/**
 * @file DE-2026.2 purchase lines. Editors can show these amounts before the
 * whole bill qualifies for posting. See docs/business-rules.md.
 */

import { feeCategory, type Expense, type Item } from "../../ledger";
import { rules2026 as rules } from "./rules";
import { ratio } from "../calculations/rounding";

/**
 * Group self-assessed VAT choices for the form and preview. Membership alone does not
 * establish a supported posting.
 */
export function isReverse(vat: Item["vat"]) {
  return vat === "eu" || vat === "outside" || vat === "domestic";
}

/**
 * Decide whether the item needs the input entitlement field under the expense’s saved
 * VAT status.
 */
export function inputVatApplies(item: Item, status: Expense["status"]) {
  return status === "REGULAR" &&
    (isReverse(item.vat) || item.vat === "standard" || item.vat === "reduced");
}

/**
 * Calculate one line’s gross, business share, recoverable input and cost in minor
 * units. This arithmetic can run on a draft that is still ineligible to post.
 */
export function impact(item: Item, status: Expense["status"]) {
  const rate =
    item.vat === "standard"
      ? rules.standard
      : item.vat === "reduced"
        ? rules.reduced
        : item.vat === "foreign"
          ? item.foreignRate
          : 0;
  const vat = ratio(item.amount, rate, item.inclusive ? 10000 + rate : 10000);
  const gross = item.inclusive ? item.amount : item.amount + vat;
  const business = ratio(gross, item.business, 10000);
  // 2026 preview, §§ 13b and 15 UStG. Reverse charge creates a liability
  // outside the supplier price. Deducting its input VAT from that price
  // would understate the expense. Eligibility is checked in expensePreview.
  const reverse = isReverse(item.vat) ? ratio(gross, rules.standard, 10000) : 0;
  // Both percentages use basis points. Apply them together to avoid
  // rounding away a cent between business use and input entitlement.
  const input =
    inputVatApplies(item, status)
      ? ratio(vat + reverse, item.business * item.input, 100000000)
      : 0;
  const cost = business - (reverse ? 0 : input);
  const deductible = ratio(cost, item.deduction, 10000);
  return {
    gross,
    vat,
    net: gross - vat,
    business,
    private: gross - business,
    reverse,
    input,
    cost,
    deductible,
    disallowed: cost - deductible,
  };
}

/**
 * Return only the fields affected by a category change. Preserve gross value when
 * switching to rent, and clear assumptions that no longer apply when leaving it.
 */
export function categoryChange(item: Item, category: Item["category"], status: Expense["status"]): Partial<Item> {
  if (category === item.category) return {};
  if (category === "homeRent") {
    return {
      category,
      amount: impact(item, status).gross,
      inclusive: true,
      vat: "exempt",
      foreignRate: 0,
      business: 10000,
    };
  }
  const leavingRent = item.category === "homeRent";
  if (feeCategory(category) && (item.vat === "pending" || leavingRent))
    return { category, vat: "exempt", rentPeriod: undefined, rentDueDate: undefined };
  if (leavingRent || (feeCategory(item.category) && !feeCategory(category) && item.vat === "exempt"))
    return { category, vat: "pending", rentPeriod: undefined, rentDueDate: undefined };
  return { category };
}

/**
 * Amounts for one purchase line before allocation across payments, including the
 * gross value used as its weight.
 */
export type Impact = ReturnType<typeof impact>;
