/**
 * @file DE-2026.5 cash recognition. The receipt and expense checks share
 * the year-end window. Only rent can move an expense share to another year.
 * See docs/accounting.md#amounts-and-instalments.
 */

import type { ExpenseDraft, Item } from "../../ledger";
import { distribute, part } from "../calculations/allocation";
import type { collector } from "./forms";
import type { Impact } from "./items";
import { category2026, rules2026 as rules } from "./rules";

/**
 * Flag 22 December through 10 January for additional review. A date inside the window
 * alone cannot determine the recognition year.
 */
export function nearBoundary(day: string) {
  return day.slice(5) <= "01-10" || day.slice(5) >= "12-22";
}

/**
 * Only the fee generated for a single conversion has a fixed, linked payment. A
 * category label alone cannot establish that relationship.
 */
export function yearEndConversionFee({ expense, payments }: ExpenseDraft) {
  const [payment] = payments;
  return payments.length === 1 && payment.method === "conversion" &&
    payment.amount === expense.total && payment.currency === expense.currency &&
    expense.items.length === 1 && expense.items[0].category === "conversion" &&
    nearBoundary(payment.date);
}

/**
 * The 2026 preview applies the timing test from § 11 EStG and BFH X R 2/21 to monthly
 * rent. A shift requires both payment and due date to fall in the same year-end
 * window (22 December through 10 January). A missing fact leaves the decision open
 * instead of defaulting to cash year.
 * @returns The recognition year or null when the editor must supply missing facts.
 */
export function rentEuerYear(item: Item, paidOn: string): number | null {
  if (!paidOn) return null;
  const paidYear = Number(paidOn.slice(0, 4));
  if (!nearBoundary(paidOn)) return paidYear;
  if (!item.rentPeriod || !item.rentDueDate) return null;
  // Name each window by its January year so a December payment can be compared with a
  // January due date across the calendar boundary.
  const januaryYear = paidOn.slice(5, 7) === "01" ? paidYear : paidYear + 1;
  const rentYear = Number(item.rentPeriod.slice(0, 4));
  if (
    (rentYear === januaryYear || rentYear === januaryYear - 1) &&
    item.rentDueDate >= `${januaryYear - 1}-12-22` &&
    item.rentDueDate <= `${januaryYear}-01-10`
  ) return rentYear;
  return paidYear;
}

/**
 * Split each line’s paid share into cost, input VAT and private use.
 * @param paid - Total paid through this instalment in minor units. Subtract the prior
 *   result to get the postings for this payment alone.
 * @throws RangeError if a nonzero payment has no items to receive it.
 */
export function cumulativeShares(items: Impact[], paid: number) {
  const gross = distribute(items, paid);
  return items.map((item, index) => {
    const business = part(gross[index], item.business, item.gross);
    // Divide the business share into cost and residual input VAT. For
    // €9.99 of a €19.98 purchase at 19%, this assigns €8.40 to cost
    // and €1.59 to input VAT. The next instalment gets the other cent.
    const cost = part(business, item.cost, item.business);
    const deductible = part(cost, item.deductible, item.cost);
    return {
      deductible,
      input: business - cost,
      disallowed: cost - deductible,
      private: gross[index] - business,
    };
  });
}

/**
 * Post each instalment of a reviewed bill in payment order. The caller handles
 * linked foreign fees separately because their amount comes from settlement.
 */
export function postExpensePayments(
  { expense, payments }: ExpenseDraft,
  items: Impact[],
  euer: ReturnType<typeof collector>["euer"],
) {
  // Subtract successive cumulative shares. Rounding each payment on
  // its own would make the total depend on the number of instalments.
  let cumulative = 0;
  let previous = cumulativeShares(items, 0);
  for (const payment of [...payments].sort(
    (a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id),
  )) {
    cumulative += payment.amount;
    const next = cumulativeShares(items, cumulative);
    next.forEach((value, index) => {
      const item = expense.items[index];
      // Only the 2026 worksheet has verified field mappings. Keep the actual
      // payment date on its contribution even when it falls in an adjacent year.
      if (
        item.category === "homeRent" &&
        rentEuerYear(item, payment.date) !== rules.year
      )
        return;
      const line = category2026[item.category];
      // Asset principal was already handled by the depreciation schedule.
      // Its paid input VAT still belongs on 2026 EÜR line 58.
      if (typeof line === "number")
        euer(line, value.deductible - previous[index].deductible, payment.date);
      euer(58, value.input - previous[index].input, payment.date);
    });
    previous = next;
  }
}
