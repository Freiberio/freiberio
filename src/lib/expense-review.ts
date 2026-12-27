/**
 * @file Decide what the expense editor can preview and submit. Use the same
 * accounting calculations as the ledger, which independently validates the
 * actual documents and tax facts in vault/bank-tax-review.ts.
 */

import {
  assetSchedule,
  currentConfirmation,
  expensePreview,
  suggestedExpenseVatDate,
} from "./accounting";
import type { BankTransaction } from "./bank";
import {
  exemptFee,
  expenseComparisonKey,
  receiptOptional,
  taxFacts,
  type ExpenseDraft,
  type Finance,
  type expenseAllocations,
} from "./ledger";
import { taxSettingsOn } from "./profile-history";
import type { BankRequest } from "./vault/bank-commands";

type Allocations = ReturnType<typeof expenseAllocations>;

/** Evaluate proposed links including their bank-side currency and signed amount. */
export function expenseLinks(
  data: Finance,
  expenseDraft: ExpenseDraft,
  allocations: Allocations,
) {
  const expense = expenseDraft.expense;
  const linkedRows = Array.from(allocations.allocated.keys(), (id) =>
    allocations.rows.get(id),
  );
  const matchingCurrency =
    linkedRows.length > 0 &&
    linkedRows.every(
      (row) =>
        row &&
        row.currencyCode === expense.currency &&
        (!row.original || row.original.currency === expense.currency),
    );
  const simpleBankRent =
    expense.items.every(
      (item) => item.category === "homeRent" && item.deduction === 10000,
    ) &&
    expense.currency === "EUR" &&
    expense.status === data.status &&
    (expense.status === "REGULAR" || expense.status === "SMALL_BUSINESS") &&
    !expense.valuations.length &&
    allocations.allocated.size > 0 &&
    Array.from(allocations.allocated.keys()).every((id) => {
      const row = allocations.rows.get(id);
      return row?.currencyCode === "EUR" && !row.original;
    });
  const splitContext = Array.from(allocations.allocated).some(
    ([id, amount]) => amount !== -allocations.rows.get(id)!.amountMinor,
  );
  return { matchingCurrency, simpleBankRent, splitContext };
}

/** Sum the displayed first-year deductions. Later years stay in the asset schedule. */
function expenseBreakdown(
  expenseDraft: ExpenseDraft,
  preview: ReturnType<typeof expensePreview>,
) {
  const expense = expenseDraft.expense;
  const breakdown = preview.items.map((amounts, index) => {
    const asset = expenseDraft.assets.find(
      (candidate) => candidate.itemId === expense.items[index].id,
    );
    const depreciation = asset
      ? (assetSchedule(asset, amounts.deductible)[0]?.amount ?? 0)
      : 0;
    return {
      business: amounts.business,
      private: amounts.private,
      input: amounts.input,
      disallowed: amounts.disallowed,
      depreciation,
      income: asset ? depreciation : amounts.deductible,
    };
  });
  const totals = breakdown.reduce(
    (totalsSoFar, line) => ({
      business: totalsSoFar.business + line.business,
      private: totalsSoFar.private + line.private,
      input: totalsSoFar.input + line.input,
      disallowed: totalsSoFar.disallowed + line.disallowed,
      depreciation: totalsSoFar.depreciation + line.depreciation,
      income: totalsSoFar.income + line.income,
    }),
    {
      business: 0,
      private: 0,
      input: 0,
      disallowed: 0,
      income: 0,
      depreciation: 0,
    },
  );
  return { breakdown, totals };
}

/**
 * Re-evaluate the preview on each draft edit. A proposed match may already
 * be in the opening draft, so compare tax facts with the stored expense.
 */
export function expenseReview(
  data: Finance,
  expenseDraft: ExpenseDraft,
  {
    saved,
    feeValue,
    statement,
    pendingFiles,
  }: {
    saved?: ExpenseDraft;
    feeValue?: number;
    statement?: BankTransaction;
    pendingFiles: boolean;
  },
) {
  const expense = expenseDraft.expense;
  const statementChoice =
    exemptFee(expense) &&
    !statement &&
    !expense.external &&
    !expense.documents.length &&
    !pendingFiles;
  const optional = receiptOptional(expense, statement) || statementChoice;
  const domestic =
    expense.currency === "EUR" &&
    expense.items.every((item) =>
      ["standard", "reduced", "pending", "exempt", "small", "private"].includes(
        item.vat,
      ),
    );
  const suggested =
    domestic &&
    expense.items.some(
      (item) => item.vat === "standard" || item.vat === "reduced",
    );

  // A queued file can satisfy the preview before it has a document ID.
  // Keep the marker out of the draft. The vault assigns real IDs after
  // checking the originals and revalidates the expense on save.
  const preview = expensePreview(
    {
      ...expenseDraft,
      expense: {
        ...expense,
        documents: pendingFiles
          ? [...expense.documents, "pending"]
          : expense.documents,
      },
    },
    feeValue,
    statement,
  );
  const needsDates = preview.vatDates.length > 0;
  const suggestedDay = needsDates ? suggestedExpenseVatDate(expense) : null;
  const frequency = taxSettingsOn(
    data,
    expense.vatDate || suggestedDay || expense.date,
  ).vatFrequency;

  const confirmed = !!saved && currentConfirmation(saved);
  const stillConfirmed =
    confirmed &&
    !preview.reasons.length &&
    taxFacts(expenseDraft) === taxFacts(saved);
  const needsReview = !stillConfirmed && confirmed;
  const attention =
    preview.reasons.includes(
      "Check the document, supply date, receipt date and VAT period.",
    ) || preview.reasons.includes("Check the VAT reporting period.");
  return {
    ...expenseBreakdown(expenseDraft, preview),
    statementChoice,
    optional,
    domestic,
    suggested,
    preview,
    needsDates,
    suggestedDay,
    frequency,
    confirmed,
    stillConfirmed,
    needsReview,
    attention,
  };
}

/** One calculation shared by the item, evidence, VAT and review sections. */
export type ExpenseReviewResult = ReturnType<typeof expenseReview>;

/** Draft-only choices must not affect dirty checks or enter a strict bank command. */
function expenseRecords({ expense, assets, payments }: ExpenseDraft) {
  return { expense, assets, payments };
}

/**
 * Navigation compares against the initial on-screen suggestions. Closing
 * without writing also requires the opening draft to match the stored one.
 */
export function expenseChanges(
  expenseDraft: ExpenseDraft,
  {
    startingDraft,
    initial,
    saved,
    pendingFiles,
    checking,
  }: {
    startingDraft: ExpenseDraft;
    initial: ExpenseDraft;
    saved?: ExpenseDraft;
    pendingFiles: boolean;
    checking: boolean;
  },
) {
  const dirty =
    (expenseDraft !== startingDraft &&
      expenseComparisonKey(expenseRecords(expenseDraft)) !==
        expenseComparisonKey(expenseRecords(startingDraft))) ||
    pendingFiles ||
    checking;
  const unchanged =
    !!saved &&
    !dirty &&
    expenseComparisonKey(initial) === expenseComparisonKey(saved);
  return { dirty, unchanged };
}

/**
 * A draft can be saved for later review with unresolved tax checks. An
 * unchanged confirmed bill closes without saving. Never resubmit the
 * preview's temporary document marker.
 */
export function expenseCommand(
  draft: ExpenseDraft,
  revision: number,
  bankId: string | undefined,
  { preview, stillConfirmed }: ExpenseReviewResult,
  {
    blocked,
    unchanged,
    confirm,
  }: { blocked: boolean; unchanged: boolean; confirm: boolean },
): Extract<BankRequest, { action: "expense" }> | undefined {
  if (blocked || (unchanged && stillConfirmed)) return;
  if (confirm && (stillConfirmed || preview.reasons.length)) return;
  return {
    action: "expense",
    bankId,
    revision,
    ...expenseRecords(draft),
    confirm: confirm ? "confirm" : stillConfirmed ? "keep" : "review",
    documents: [],
  };
}
