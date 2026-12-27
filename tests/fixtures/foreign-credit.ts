/**
 * @file The same €119 issued sale settled into a USD account, before or
 * after a fee. The invoice, bank credit and optional charge are independent.
 */

import { bankWrite } from "../../src/lib/vault/bank";
import { receivables } from "./receivables";

const date = "2026-12-10";

/** Either a €1 deduction before conversion or $1.10 afterwards leaves $129.80. */
export function foreignCredit(unit?: "USD" | "EUR") {
  const fee = unit === "USD" ? 110 : unit === "EUR" ? 100 : 0;
  const { backup } = bankWrite(receivables([10000], []), {
    action: "import",
    rows: [{
      account: "Studio USD",
      description: "Invoice settlement",
      date,
      currencyCode: "USD",
      amountMinor: fee ? 12980 : 13090,
      externalId: "example-usd",
      ...(unit && { fee: { currency: unit, amount: fee } }),
    }],
    expectedIndices: [0],
  });
  return bankWrite(backup, {
    action: "receipt",
    revision: backup.ledger!.revision,
    invoiceId: backup.invoices[0].id,
    bankId: backup.transactions![0].id,
    date,
    conversionDate: date,
    rate: "1.10",
    source: "Example FX statement",
    feeCurrency: unit ?? "USD",
    fee,
    valuations: [],
  }).backup;
}

/** Revision 3 allowed this confirmation with no valuation of the USD balance. */
export function previouslyConfirmedCredit() {
  const data = foreignCredit();
  data.ledger!.cashVatAcknowledged = true;
  Object.assign(data.ledger!.conversions[0], {
    confirmed: true, rule: "DE-2026.3", vatDate: date,
  });
  return data;
}
