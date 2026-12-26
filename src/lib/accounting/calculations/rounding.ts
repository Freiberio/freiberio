/**
 * @file Exact integer ratios for both currency conversion and payment allocation.
 * Callers select units, rates and the point at which to round.
 */

/**
 * Work on magnitudes. Adding half the divisor gives half-up rounding for nonnegative
 * values and BigInt keeps the intermediate product exact.
 * @throws Error for a negative product, nonpositive divisor or unsafe result.
 */
export function ratio(
  amount: number,
  numerator: number | bigint,
  denominator: number | bigint,
) {
  const product = BigInt(amount) * BigInt(numerator),
    divisor = BigInt(denominator);
  const rounded = Number((product + divisor / 2n) / divisor);
  if (product < 0n || divisor <= 0n || !Number.isSafeInteger(rounded))
    throw new Error("Check the amount and rate.");
  return rounded;
}
