/**
 * @file Check which cancelled invoices can cover a customer refund. Bank
 * and restore use the same dated EUR limits. Tax corrections remain separate.
 * See docs/accounting.md#matching-a-customer-refund.
 */

import type { BankTransaction } from "./bank";
import type { Finance } from "./ledger";

/** A fee or exchange can make a debit differ from what the customer received. */
export function refundDebit(row: BankTransaction) {
  if (row.currencyCode !== "EUR" || row.amountMinor >= 0 || row.fee?.amount) return false;
  // A statement can supply a conversion rate without the original currency.
  if (row.rate && Number(row.rate) !== 1) return false;
  return !row.original ||
    (row.original.currency === "EUR" && row.original.amount === -row.amountMinor);
}

type Movement = { date: string; amount: number };

/**
 * Maximum additional refund in cents by cancelled invoice. A refund may
 * predate the cancellation document, but cannot draw on future receipts or
 * spend funds needed for a later refund. Same-day receipts count first.
 * @param day - Proposed debit date. Omit to validate the saved history.
 * @param editingBankId - Release this debit only while previewing its replacement.
 * @returns Invoices with a valid EUR history. An overdrawn history has no entry.
 */
export function refundLimits(
  { ledger, invoices, rows }: Finance,
  day?: string,
  editingBankId?: string,
) {
  const limits = new Map<string, number>();
  const cancelled = new Set(ledger.adjustments
    ?.filter((doc) => doc.kind !== "details")
    .map((doc) => doc.originalId));
  if (!cancelled.size) return limits;

  const movements = new Map<string, Movement[]>();
  for (const invoice of invoices) {
    if (!invoice.external && invoice.currency === "EUR" && cancelled.has(invoice.id))
      movements.set(invoice.id, []);
  }
  const bank = new Map(rows.map((row) => [row.id, row]));
  const payments = new Map(ledger.payments.map((payment) => [payment.id, payment]));
  const credits = new Map(ledger.matches.map((match) => [match.paymentId, bank.get(match.bankId)]));
  for (const allocation of ledger.allocations) {
    if (allocation.kind !== "invoice") continue;
    const entries = movements.get(allocation.target);
    if (!entries) continue;
    const payment = payments.get(allocation.paymentId);
    // An EUR invoice may have been settled into a foreign account.
    if (!payment || credits.get(allocation.paymentId)?.currencyCode !== "EUR") {
      movements.delete(allocation.target);
      continue;
    }
    entries.push({ date: payment.date, amount: allocation.amount });
  }
  for (const { bankId, refundInvoiceId, amount } of ledger.classifications) {
    if (!refundInvoiceId || bankId === editingBankId) continue;
    const row = bank.get(bankId);
    if (!row) return new Map<string, number>();
    movements.get(refundInvoiceId)?.push({ date: row.date, amount: -amount });
  }

  for (const [id, entries] of movements) {
    entries.sort((a, b) => a.date.localeCompare(b.date) || b.amount - a.amount);
    let balance = 0;
    let limit = Infinity;
    for (const entry of entries) {
      // A new debit lowers every subsequent balance by the same amount.
      if (day && entry.date > day) limit = Math.min(limit, balance);
      balance += entry.amount;
      if (balance < 0) break;
    }
    if (balance >= 0) limits.set(id, Math.min(balance, limit));
  }
  return limits;
}
