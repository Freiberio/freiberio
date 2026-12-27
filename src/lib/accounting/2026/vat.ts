/**
 * @file DE-2026.5 purchase VAT timing. The editor and expense preview
 * use the same supply and receipt dates, independently of payment dates.
 * See docs/accounting.md#vat-reporting-period.
 */

import type { Expense, Item } from "../../ledger";
import { impact, isReverse } from "./items";

/**
 * 2026 preview, §§ 15 and 13b(1)–(2) UStG. Ordinary input VAT waits for supply and
 * invoice receipt. For the supported non-EU service, cap the invoice date at the end
 * of the month after supply. See docs/business-rules.md.
 */
export function expenseVatDay(expense: Expense, vat: Item["vat"]) {
  if (!expense.serviceDate) return null;
  if (!isReverse(vat))
    return expense.received
      ? [expense.received, expense.serviceDate].sort()[1]
      : null;
  if (vat === "eu") return expense.serviceDate;
  if (!expense.date) return null;
  const limit = new Date(expense.serviceDate + "T00:00:00Z");
  if (!Number.isFinite(limit.getTime())) return null;
  // Day zero of the second following month gives the last day of the first, including
  // 29 February in a leap year.
  limit.setUTCMonth(limit.getUTCMonth() + 2, 0);
  return [expense.date, limit.toISOString().slice(0, 10)].sort()[0];
}

/**
 * Return a candidate day only when the relevant lines agree on one month and their
 * required dates are known. With no applicable VAT line there is no suggestion.
 */
export function suggestedExpenseVatDate(expense: Expense) {
  let day: string | null = null;
  for (const item of expense.items) {
    if (!isReverse(item.vat) && !impact(item, expense.status).input) continue;
    const expected = expenseVatDay(expense, item.vat);
    if (!expected || (day && day.slice(0, 7) !== expected.slice(0, 7))) return null;
    day = expected;
  }
  return day;
}
