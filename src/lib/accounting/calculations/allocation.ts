/**
 * @file Distribute a cumulative amount in minor units by ordered gross weights.
 * Purchases and invoice receipts share this split, then apply their own VAT rules.
 */

import { ratio } from "./rounding";

/** An empty branch or a zero business share has nothing to apportion. */
export const part = (amount: number, weight: number, total: number) =>
  total ? ratio(amount, weight, total) : 0;

/**
 * Split cumulative payments across a balanced tree of item totals. Prefix sums give
 * each branch's gross weight. Round one child half up and assign the exact remainder
 * to the other. Both shares grow monotonically, so a later instalment cannot take a
 * cent back. Item order breaks ties.
 * @param items - Gross weights in the original line order.
 * @param paid - Cumulative minor units through the current payment.
 * @returns One share per item. An empty list can represent only zero paid.
 * @throws RangeError if a nonzero amount has no item to receive it.
 */
export function distribute(items: { gross: number }[], paid: number) {
  if (!items.length) {
    if (paid === 0) return [];
    throw new RangeError("Cannot allocate a payment without any items.");
  }

  const sums = [0];
  for (const item of items) sums.push(sums.at(-1)! + item.gross);
  const gross = Array<number>(items.length);
  function split(start: number, end: number, amount: number) {
    if (end - start === 1) {
      gross[start] = amount;
      return;
    }
    const mid = Math.floor((start + end) / 2);
    const left = part(amount, sums[mid] - sums[start], sums[end] - sums[start]);
    split(start, mid, left);
    split(mid, end, amount - left);
  }
  split(0, items.length, paid);
  return gross;
}
