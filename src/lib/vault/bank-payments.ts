/**
 * @file Write the linked payment, allocation and match records shared by
 * bank-sales.ts and bank-expenses.ts. Amounts use integer minor units. See
 * docs/business-rules.md for the two balances.
 */

import {
  invoiceBalances,
  newExpense,
  orderInstalments,
  type Expense,
  type ExpensePayment,
  type Ledger,
} from "../ledger";
import { archive } from "./bank-ledger";
import { invalid } from "./workspace";

/**
 * Allocate the entire payment to one target and attach its statement matches. The
 * enclosing bank write validates totals after all dependent changes.
 * @param allocationId - Reuse the saved ID when replacing a draft payment.
 */
export function addPayment(
  ledger: Ledger,
  target: string,
  kind: "invoice" | "expense",
  { links, ...payment }: ExpensePayment,
  allocationId: string = crypto.randomUUID(),
) {
  // The allocation answers which bill or invoice was paid. The links
  // answer which bank rows prove it. A recorded payment may have none.
  ledger.payments.push(payment);
  ledger.allocations.push({
    id: allocationId,
    kind,
    target,
    amount: payment.amount,
    paymentId: payment.id,
  });
  for (const link of links) {
    if (link.paymentId !== payment.id)
      invalid("Check payment amounts, document links and classifications.");
    ledger.matches.push(link);
  }
}

/**
 * Remove payments and their allocations and matches. The caller owns dependent fees,
 * reviews and history and must collect those details before detaching.
 */
export function detachPayments(ledger: Ledger, paymentIds: Set<string>) {
  ledger.payments = ledger.payments.filter(
    (payment) => !paymentIds.has(payment.id),
  );
  ledger.allocations = ledger.allocations.filter(
    (allocation) => !paymentIds.has(allocation.paymentId),
  );
  ledger.matches = ledger.matches.filter(
    (match) => !paymentIds.has(match.paymentId),
  );
}

/**
 * Create a paid conversion expense in the currency in which the fee was charged.
 * @returns The new expense ID, or null for a zero or unresolved fee. The parent
 * conversion preserves the distinction.
 */
export function recordFee(
  ledger: Ledger,
  status: Expense["status"],
  date: string,
  terms: { fee: number | null; feeCurrency: ExpensePayment["currency"] },
  account: string,
  reference: string,
) {
  if (!terms.fee) return null;
  const fee = newExpense(status, date, terms.fee, terms.feeCurrency);
  fee.supplier = account;
  fee.reference = reference;
  fee.items[0].category = "conversion";
  fee.items[0].vat = "exempt";
  ledger.expenses.push(fee);
  // The net credit already reflects this charge. A bank match here would
  // consume the fee a second time if the source statement arrives later.
  addPayment(ledger, fee.id, "expense", {
    id: crypto.randomUUID(),
    method: "conversion",
    date,
    amount: fee.total,
    currency: fee.currency,
    links: [],
  });
  return fee.id;
}

/**
 * Reorder the selected invoices by payment date and reopen reviews whose cumulative
 * starting amount changed.
 * @param reviewingPaymentId - Exclude a payment whose review is being replaced in the
 *   same command.
 */
export function reconcileInstalments(
  ledger: Ledger,
  invoiceIds: Set<string>,
  reviewingPaymentId?: string,
) {
  const ordered = orderInstalments(ledger, invoiceIds);
  if (ordered === ledger) return;
  const prior = invoiceBalances(ledger);
  ledger.allocations = ordered.allocations;
  reopenChangedInstalments(ledger, prior, reviewingPaymentId);
}

/**
 * An insertion, date edit or reversal can move a rounding cent to another
 * payment. Compare the cumulative amount on each invoice before and after the
 * change. Save the original decision under the command's revision before
 * clearing it. The payment being edited has its own review history.
 */
export function reopenChangedInstalments(
  ledger: Ledger,
  prior: ReturnType<typeof invoiceBalances>,
  reviewingPaymentId?: string,
) {
  const next = invoiceBalances(ledger);
  for (const sale of ledger.conversions) {
    if (
      !sale.confirmed ||
      sale.paymentId === reviewingPaymentId ||
      prior.before(sale.paymentId) === next.before(sale.paymentId)
    )
      continue;
    archive(ledger, sale.id, "reopen", sale);
    sale.confirmed = false;
    sale.rule = null;
  }
}
