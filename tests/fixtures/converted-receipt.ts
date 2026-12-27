/**
 * @file Match an issued export invoice to a single EUR credit for valuation
 * tests. The statement amount is supplied independently of the calculator.
 */

import type { CurrencyCode } from "../../src/lib/billing";
import { bankWrite } from "../../src/lib/vault/bank";
import { issuedWorkspace } from "./issued-workspace";

/**
 * The issued fixture always totals 100,000 invoice minor units. For example
 * that means USD 1,000, JPY 100,000 or KWD 100. The bank credit is in cents.
 */
export function convertedReceipt(
  currency: Exclude<CurrencyCode, "EUR">,
  rate: string,
  credit: number,
  {
    fee = 0, unit = currency, paid = "2026-12-10", converted = paid,
  }: { fee?: number; unit?: CurrencyCode; paid?: string; converted?: string } = {},
) {
  const { backup } = bankWrite(issuedWorkspace([currency]), {
    action: "import",
    rows: [{
      account: "Studio EUR", date: converted, description: "Converted invoice",
      currencyCode: "EUR", amountMinor: credit, externalId: "converted",
      ...(fee && { fee: { currency: unit, amount: fee } }),
    }],
    expectedIndices: [0],
  });
  return bankWrite(backup, {
    action: "receipt", bankId: backup.transactions![0].id,
    invoiceId: backup.invoices[0].id, revision: backup.ledger!.revision,
    date: paid, conversionDate: converted, rate, source: "Conversion statement",
    fee, feeCurrency: unit, valuations: [],
  }).backup;
}
