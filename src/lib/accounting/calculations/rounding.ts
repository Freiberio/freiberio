/**
 * @file Exact integer ratios for both currency conversion and payment allocation.
 * Callers select units, rates and the point at which to round.
 */

/**
 * Work on magnitudes. Adding half the divisor gives half-up rounding for nonnegative
 * values and BigInt keeps the intermediate product exact.
 * @throws Error for a negative product, nonpositive divisor or unsafe result.
 */
export function ratio(amount: number, n: number | bigint, d: number | bigint) {
  const a = BigInt(amount) * BigInt(n),
    b = BigInt(d);
  const rounded = Number((a + b / 2n) / b);
  if (a < 0n || b <= 0n || !Number.isSafeInteger(rounded))
    throw new Error("Check the amount and rate.");
  return rounded;
}
