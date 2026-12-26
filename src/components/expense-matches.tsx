/**
 * @file Suggest existing bills for one debit and offer the full manual picker.
 * Selecting a candidate only opens an expense draft in bank-tax.tsx.
 */

"use client";

import { type BillShare } from "@/lib/bill-pairs";
import { useState, useMemo } from "react";
import { matchReasons, evidence, type ExpenseDraft } from "@/lib/ledger";
import { type BankTransaction } from "@/lib/bank";
import { useLanguage } from "./language-provider";
import { rankExpenseMatches } from "@/lib/expense-links";

/**
 * The manual picker and new-expense reminder share eligibility, order and payment
 * choices. A reminder needs at least an amount match, a reference, or both date and
 * supplier. None of these selects a payment.
 */
export function ExpenseMatches({
  existing,
  row,
  propose,
  suggestedPair,
  compact = false,
}: {
  existing: ExpenseDraft[];
  row: BankTransaction;
  propose: (draft: ExpenseDraft, paymentId?: string) => void;
  suggestedPair?: BillShare[];
  compact?: boolean;
}) {
  const { t, formatDay, formatRate } = useLanguage();
  const [search, query] = useState("");
  const ranked = useMemo(
    () => rankExpenseMatches(existing, row, compact),
    [existing, row, compact],
  );
  if (compact && !ranked.length) return null;
  const candidates = !search
    ? ranked
    : ranked.filter(({ d: { expense } }) =>
        [
          expense.reference,
          expense.supplier,
          expense.date,
          formatRate(expense.total, expense.currency),
        ]
          .join(" ")
          .toLowerCase()
          .includes(search.toLowerCase()),
      );
  const tied = candidates.filter(
    (candidate) => candidate.score === candidates[0].score,
  );
  const explainedByPair =
    tied.length === 2 &&
    suggestedPair?.every((share) =>
      tied.some((candidate) => candidate.d.expense.id === share.expenseId),
    );
  const picker = (
    <>
      <input
        type="search"
        data-initial-focus={compact ? undefined : true}
        placeholder={t("Search expenses")}
        aria-label={t("Search expenses")}
        value={search}
        onChange={(ev) => query(ev.target.value)}
      />
      <small>
        {t(
          "Suggestions use amount, date, supplier and reference. Check the payment before saving.",
        )}
      </small>
      {tied.length > 1 && !explainedByPair && (
        <strong className="posting-warning">
          {t(
            "Several expenses match equally well. Check the reference and select one.",
          )}
        </strong>
      )}
      <div className="finance-picker">
        {!candidates.length && t("No matches found")}
        {candidates.slice(0, 50).map(({ d: expenseDraft, state, open }) => {
          const expense = expenseDraft.expense;
          const reasons = matchReasons(expense, expenseDraft.payments, row);
          return (
            <div key={expense.id} className="finance-info">
              <strong>
                {expense.supplier} · {expense.reference || t("No document reference")} ·{" "}
                {formatDay(expense.date)}
              </strong>
              <span>
                {t("Original amount")}{" "}
                {formatRate(expense.total, expense.currency)} ·{" "}
                {t("Outstanding expense balance")}{" "}
                {formatRate(state.remaining, expense.currency)}
              </span>
              <span>
                {t(state.status)} · {t(evidence(expense))}
              </span>
              {reasons.length > 0 && (
                <small>{reasons.map(([label]) => t(label)).join(" · ")}</small>
              )}
              {open.length > 0 ? (
                <>
                  <small>
                    {t(
                      "Link an existing payment without recording a second payment.",
                    )}
                  </small>
                  {open.length > 1 && (
                    <strong>
                      {t(
                        "Several payments are open. Check the date and choose one.",
                      )}
                    </strong>
                  )}
                  {open.map((payment, k) => (
                    <button
                      type="button"
                      className="button secondary"
                      key={payment.id}
                      onClick={() => propose(expenseDraft, payment.id)}
                    >
                      {t("Link to recorded payment")} {k + 1} ·{" "}
                      {formatDay(payment.date)} ·{" "}
                      {formatRate(
                        payment.amount -
                          payment.links.reduce(
                            (sum, link) => sum + link.amount,
                            0,
                          ),
                        payment.currency,
                      )}
                    </button>
                  ))}
                </>
              ) : null}
              {state.remaining > 0 && (
                <button
                  className="button secondary"
                  onClick={() => propose(expenseDraft)}
                >
                  {t("Create payment from transaction")}
                </button>
              )}
            </div>
          );
        })}
      </div>
    </>
  );
  if (!compact) return picker;
  const {
    d: { expense },
    state,
  } = ranked[0];
  return (
    <details className="bank-suggestions">
      <summary>
        <strong>
          {ranked.length === 1
            ? t("Review match")
            : t("Review {count} possible matches", { count: ranked.length })}
        </strong>
        <span>
          {expense.supplier} · {formatDay(expense.date)} ·{" "}
          {expense.reference || t("No document reference")} ·{" "}
          {state.remaining
            ? t("{amount} outstanding", {
                amount: formatRate(state.remaining, expense.currency),
              })
            : t("Paid · {amount} unmatched", {
                amount: formatRate(state.open, expense.currency),
              })}
        </span>
      </summary>
      <div className="finance-stack">{picker}</div>
    </details>
  );
}
