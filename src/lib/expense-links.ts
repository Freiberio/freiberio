/**
 * @file Build proposed payments and links for expense drafts. New records get
 * local IDs. The vault independently checks both balances at save time.
 */

import { statementParty, type BankTransaction } from "./bank";
import {
  newExpense,
  progress,
  matchScore,
  type ExpenseDraft,
  type Expense,
  type ExpensePayment,
} from "./ledger";

const uuid = () => crypto.randomUUID();

/**
 * Create an unlinked bank payment in bill currency using the bill date unless a
 * payment day is supplied.
 */
export function makePayment(
  expense: Expense,
  amount: number,
  date = expense.date,
): ExpensePayment {
  return {
    id: uuid(),
    date,
    amount,
    currency: expense.currency,
    method: "bank",
    links: [],
  };
}

/**
 * Propose a new match without mutating the saved payment. Limit a like-currency share
 * to both available balances. For different currencies retain both amounts for
 * review.
 * @param availableDebit - Unallocated debit magnitude in statement minor units.
 */
export function attach(
  payment: ExpensePayment,
  row: BankTransaction,
  availableDebit: number,
) {
  const unmatchedPayment =
    payment.amount -
    payment.links.reduce((sum, link) => sum + link.amount, 0);
  const sameCurrency = payment.currency === row.currencyCode;
  // Only like-currency balances can be compared before the rate is known.
  const amount = sameCurrency
    ? Math.min(availableDebit, unmatchedPayment)
    : unmatchedPayment;
  return {
    ...payment,
    links: [
      ...payment.links,
      {
        id: uuid(),
        paymentId: payment.id,
        bankId: row.id,
        amount,
        bankAmount: sameCurrency ? amount : availableDebit,
        rate: sameCurrency ? "1" : (row.rate ?? ""),
      },
    ],
  };
}

/**
 * Seed a bill from the available debit. Only an untouched row can supply the
 * original foreign amount for the whole purchase.
 */
export function expenseFromDebit(
  row: BankTransaction,
  remaining: number,
  rowStatus: Expense["status"],
): ExpenseDraft {
  const original = remaining === -row.amountMinor ? row.original : null;
  const expense = newExpense(
    rowStatus,
    row.date,
    original?.amount ?? remaining,
    original?.currency ?? row.currencyCode,
  );
  expense.supplier = statementParty(row.description, row.counterparty).slice(
    0,
    250,
  );
  expense.reference = row.reference ?? "";
  return {
    expense,
    assets: [],
    payments: [attach(makePayment(expense, expense.total), row, remaining)],
  };
}

/**
 * Propose a link to an existing payment or append a new payment to the draft. Cap a
 * same-currency payment at the smaller of the bill and bank balances.
 */
export function proposeExpenseLink(
  expenseDraft: ExpenseDraft,
  row: BankTransaction,
  remaining: number,
  paymentId?: string,
): ExpenseDraft {
  const expense = expenseDraft.expense;
  if (paymentId) {
    return {
      ...expenseDraft,
      payments: expenseDraft.payments.map((payment) =>
        payment.id === paymentId ? attach(payment, row, remaining) : payment,
      ),
    };
  }
  const outstanding = progress(expenseDraft.payments, expense.total).remaining;
  const payment = makePayment(
    expense,
    expense.currency === row.currencyCode
      ? Math.min(outstanding, remaining)
      : outstanding,
    row.date,
  );
  return {
    ...expenseDraft,
    payments: [...expenseDraft.payments, attach(payment, row, remaining)],
  };
}

/**
 * Include unpaid bills and payments still missing bank evidence. The compact
 * reminder has a score threshold. The manual picker offers every eligible bill.
 */
export function rankExpenseMatches(
  existing: ExpenseDraft[],
  row: BankTransaction,
  compact: boolean,
) {
  return existing
    .flatMap((expenseDraft) => {
      const state = progress(expenseDraft.payments, expenseDraft.expense.total);
      const open = expenseDraft.payments.filter(
        (payment) =>
          payment.method === "bank" &&
          payment.amount >
            payment.links.reduce((sum, link) => sum + link.amount, 0) &&
          !payment.links.some((link) => link.bankId === row.id),
      );
      if (!state.remaining && !open.length) return [];
      const score = matchScore(
        expenseDraft.expense,
        expenseDraft.payments,
        row,
      );
      if (compact && score < 4) return [];
      return [{ d: expenseDraft, state, open, score }];
    })
    .sort((a, b) => b.score - a.score);
}
