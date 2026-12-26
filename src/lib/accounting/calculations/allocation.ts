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
 * @param items - Nonempty list of gross weights in the original line order.
 *   The recursive base case assumes at least one line. See
 *   docs/codebase-review.md#empty-allocation-input.
 * @param paid - Cumulative minor units through the current payment.
 */
export function distribute(items: { gross: number }[], paid: number) {
  const sums = [0];
  for (const item of items) sums.push(sums.at(-1)! + item.gross);
  const gross = Array<number>(items.length);
  function split(start: number, end: number, amount: number) {
    if (end - start <= 1) {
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
