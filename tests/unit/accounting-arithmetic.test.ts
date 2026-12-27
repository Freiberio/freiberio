/**
 * @file Exercise the integer operations without a ledger or tax release.
 * See accounting.test.ts and receivables.test.ts for the resulting postings.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { distribute, part } from "../../src/lib/accounting/calculations/allocation";
import { ratio } from "../../src/lib/accounting/calculations/rounding";
import { ratio as exchangeRatio } from "../../src/lib/exchange";

test("integer ratios distinguish an exact half from a fraction just below it", () => {
  assert.equal(exchangeRatio, ratio);
  const half = 2n ** 53n;
  assert.equal(ratio(1, half, 2n * half + 1n), 0);
  assert.equal(ratio(1, half, 2n * half), 1);
  assert.equal(ratio(Number.MAX_SAFE_INTEGER, 3, 3), Number.MAX_SAFE_INTEGER);
  assert.throws(() => ratio(Number.MAX_SAFE_INTEGER, 2, 1));
  assert.throws(() => ratio(-1, 1, 2));
  assert.throws(() => ratio(1, 1, 0));
});

test("zero paid returns one zero per item and no shares for an empty list", () => {
  assert.deepEqual(distribute([], 0), []);
  assert.deepEqual(distribute([{ gross: 1 }], 0), [0]);
  assert.deepEqual(distribute([{ gross: 1 }], 1), [1]);
});

test("a nonzero payment needs at least one item to receive it", () => {
  assert.throws(() => distribute([], 1), RangeError);
});

test("odd groups split by weight before the half-up tie within the last pair", () => {
  const lines = [{ gross: 1 }, { gross: 1 }, { gross: 1 }];
  assert.deepEqual(distribute(lines, 1), [0, 1, 0]);
  assert.deepEqual(distribute(lines, 2), [1, 1, 0]);
  assert.deepEqual(distribute(lines, 3), [1, 1, 1]);
  assert.equal(part(0, 0, 0), 0);
  assert.deepEqual(distribute([{ gross: 5 }, { gross: 0 }, { gross: 0 }], 3), [3, 0, 0]);
});
