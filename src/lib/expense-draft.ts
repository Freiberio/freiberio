/**
 * @file Apply expense edits to a new draft. Preserve manual choices and
 * independently edited payments. New assets and links receive local IDs.
 * Nothing is persisted until the editor submits an expense command.
 */

import {
  assetOptions,
  impact,
  isReverse,
  suggestedExpenseVatDate,
  supported,
} from "./accounting";
import type { BankTransaction } from "./bank";
import type { CurrencyCode } from "./billing";
import { makePayment, attach } from "./expense-links";
import type { ExpenseReviewResult } from "./expense-review";
import {
  bankBalances,
  exemptFee,
  feeCategory,
  newItem,
  type Asset,
  type ExpenseDraft,
  type Expense,
  type Finance,
  type Item,
} from "./ledger";
import { taxSettingsOn } from "./profile-history";

/**
 * The open editor can remember a choice while the active asset needs review
 * or its category is temporarily hidden. Only active records go to the vault.
 */
export type ExpenseEditorDraft = ExpenseDraft & {
  assetChoices?: ReadonlyMap<string, Asset>;
};

function choiceKey(item: Item) {
  return item.id + ":" + item.category;
}

/** Distinguish a temporarily unavailable method from choosing review deliberately. */
export function depreciationPaused(
  draft: ExpenseEditorDraft,
  item: Item,
  asset: Asset,
) {
  const choice = draft.assetChoices?.get(choiceKey(item));
  return asset.method === "review" && !!choice && choice.method !== "review";
}

/**
 * Use the same supported circumstances as the automatic suggestion. A
 * previously chosen method outside its limits must never turn into a
 * different deduction just because the user corrected a bill.
 */
function suggest(
  item: Item,
  expense: Expense,
  previousAsset?: Asset,
  chosen?: Asset,
): Asset | undefined {
  const options = assetOptions(item, expense);
  if (!options) return;
  const standalone = previousAsset?.standalone ?? options.standalone;
  const automatic =
    supported(expense.date) &&
    item.business === 10000 &&
    expense.currency === "EUR" &&
    expense.status !== "NOT_SET" &&
    expense.status !== "OTHER_EXEMPT" &&
    !isReverse(item.vat) &&
    !["pending", "import", "foreign"].includes(item.vat);
  if (chosen) {
    const available =
      automatic &&
      (chosen.method !== "gwg" || (options.gwg && chosen.standalone)) &&
      (chosen.method !== "it" || options.it);
    return available ? chosen : { ...chosen, method: "review" };
  }

  const method = !automatic
    ? "review"
    : options.gwg && standalone
      ? "gwg"
      : options.it
        ? "it"
        : options.life
          ? "linear"
          : "review";
  return {
    id: previousAsset?.id ?? crypto.randomUUID(),
    date: previousAsset?.date ?? expense.date,
    itemId: item.id,
    name: previousAsset?.name ?? "",
    method,
    years: options.life ?? 1,
    standalone,
  };
}

/** Only general bill edits reconsider every asset. A line edit supplies its own list. */
function suggestedAssets(expense: Expense, draft: ExpenseEditorDraft) {
  return expense.items.flatMap(
    (item) =>
      suggest(
        item,
        expense,
        draft.assets.find((asset) => asset.itemId === item.id),
        draft.assetChoices?.get(choiceKey(item)),
      ) ?? [],
  );
}

/** A name or acquisition date alone does not accept a suggested method. */
export function updateExpenseAsset(
  draft: ExpenseEditorDraft,
  asset: Asset,
  changes: Partial<Asset>,
): ExpenseEditorDraft {
  const item = draft.expense.items.find((line) => line.id === asset.itemId);
  if (!item || !draft.assets.includes(asset)) return draft;
  const key = choiceKey(item);
  const chosen = draft.assetChoices?.get(key);
  const edited = { ...asset, ...changes };
  const next = {
    ...draft,
    assets: draft.assets.map((current) =>
      current === asset ? edited : current,
    ),
  };
  if (
    !chosen &&
    changes.method === undefined &&
    changes.years === undefined &&
    changes.basis === undefined &&
    changes.standalone === undefined
  )
    return next;

  // Editing a name while the method is temporarily unavailable must not
  // turn the displayed review state into a deliberate choice of review.
  const assetChoices = new Map(draft.assetChoices);
  assetChoices.set(key, { ...(chosen ?? asset), ...changes });
  return { ...next, assetChoices };
}

/** A saved method is a decision, even if it matches today's suggestion. */
function savedAssetChoices({ expense, assets }: ExpenseDraft) {
  const choices = new Map<string, Asset>();
  for (const asset of assets) {
    const item = expense.items.find((line) => line.id === asset.itemId);
    if (item) choices.set(choiceKey(item), asset);
  }
  return choices;
}

/** Seed the saved decisions and missing VAT choices once when the editor opens. */
export function startingExpenseDraft(
  initial: ExpenseDraft,
): ExpenseEditorDraft {
  const draft = initial.assets.length
    ? { ...initial, assetChoices: savedAssetChoices(initial) }
    : initial;
  const expense = initial.expense;
  const day = expense.vatDate ? null : suggestedExpenseVatDate(expense);
  // Older unreviewed fees can still have no VAT choice. Suggest the same
  // treatment as a new fee without changing any saved VAT decision.
  const suggestFee = expense.items.some(
    (item) => feeCategory(item.category) && item.vat === "pending",
  );
  if (!day && !suggestFee) return draft;
  return {
    ...draft,
    expense: {
      ...expense,
      vatDate: day ?? expense.vatDate,
      items: expense.items.map((item) =>
        feeCategory(item.category) && item.vat === "pending"
          ? { ...item, vat: "exempt" as const }
          : item,
      ),
    },
  };
}

/** Leave a manually split payment alone, even when the bill total changes. */
function adjustedPayments(
  expenseDraft: ExpenseDraft,
  data: Finance,
  preferred: BankTransaction | undefined,
  created: boolean,
  total: number | undefined,
) {
  const expense = expenseDraft.expense;
  const ledger = data.ledger;
  let payments = expenseDraft.payments;
  if (
    created &&
    total !== undefined &&
    preferred &&
    expenseDraft.payments.length === 1 &&
    preferred.currencyCode === expense.currency
  ) {
    const [payment] = expenseDraft.payments;
    const [link] = payment.links;
    const available =
      -preferred.amountMinor - (bankBalances(ledger).get(preferred.id) ?? 0);
    if (
      payment.links.length === 1 &&
      link.bankId === preferred.id &&
      payment.amount === link.amount &&
      payment.amount === Math.min(expense.total, available)
    ) {
      const amount = Math.min(total, available);
      payments = [
        {
          ...payment,
          amount,
          links: [{ ...link, amount, bankAmount: amount }],
        },
      ];
    }
  }
  return payments;
}

type EditContext = {
  created: boolean;
  preferred?: BankTransaction;
  manualStatus: boolean;
  manualPeriod: boolean;
  sameDates: boolean;
};

/** Follow changes to the suggested day only when the old month matched, or no period was set. */
function updatedVatDate(
  previous: Expense,
  expense: Expense,
  patch: Partial<Expense>,
  suggestedDay: string | null,
) {
  const next = suggestedExpenseVatDate(expense);
  const followsSuggestion =
    suggestedDay && previous.vatDate?.slice(0, 7) === suggestedDay.slice(0, 7);
  if (
    next &&
    (!previous.vatDate || (followsSuggestion && next !== suggestedDay))
  )
    return next;

  // A date input can be empty while the user is typing its replacement.
  if (
    followsSuggestion &&
    !next &&
    (patch.received === null || patch.serviceDate === null)
  )
    return null;
  return expense.vatDate;
}

/**
 * Reconsider linked fields when the underlying facts change. A supplied
 * asset list belongs to a specific item edit and takes precedence over
 * suggestions for the whole draft.
 */
export function patchExpense(
  expenseDraft: ExpenseEditorDraft,
  data: Finance,
  patch: Partial<Expense>,
  { needsDates, suggested, suggestedDay, preview }: ExpenseReviewResult,
  { created, preferred, manualStatus, manualPeriod, sameDates }: EditContext,
  updatedAssets?: Asset[],
): ExpenseEditorDraft {
  const previousExpense = expenseDraft.expense;
  const expense = { ...previousExpense, ...patch };
  if (created && patch.date && !manualStatus && patch.status === undefined)
    expense.status = taxSettingsOn(data, patch.date).vatStatus;
  if (
    expense.feeStatementKept &&
    (!exemptFee(expense) ||
      expense.supplier !== previousExpense.supplier ||
      expense.date !== previousExpense.date ||
      expense.total !== previousExpense.total)
  )
    delete expense.feeStatementKept;
  if (
    patch.date !== undefined &&
    needsDates &&
    (sameDates ||
      (created &&
        suggested &&
        [
          previousExpense.vatDate,
          previousExpense.serviceDate,
          previousExpense.received,
        ].every((date) => date === previousExpense.date)))
  ) {
    expense.serviceDate =
      expense.received =
      expense.vatDate =
        patch.date || null;
  }
  if (
    Object.keys(patch).some(
      (field) =>
        ![
          "notes",
          "documents",
          "external",
          "feeStatementKept",
          "oneOffConversionFee",
          "reference",
          "invoiceChecked",
        ].includes(field),
    )
  )
    expense.invoiceChecked = false;
  if (
    patch.total !== undefined &&
    !patch.items &&
    previousExpense.items.length === 1 &&
    preview.total.gross === previousExpense.total
  )
    expense.items = [
      { ...previousExpense.items[0], amount: patch.total, inclusive: true },
    ];
  // Apply suggestions after changing the line amounts and linked dates.
  if (patch.vatDate === undefined && !manualPeriod)
    expense.vatDate = updatedVatDate(
      previousExpense,
      expense,
      patch,
      suggestedDay,
    );

  const payments = adjustedPayments(
    expenseDraft,
    data,
    preferred,
    created,
    patch.total,
  );
  const reset =
    patch.status !== undefined ||
    patch.currency !== undefined ||
    patch.date !== undefined ||
    patch.total !== undefined;
  return {
    ...expenseDraft,
    expense,
    payments,
    assets:
      updatedAssets ??
      (reset ? suggestedAssets(expense, expenseDraft) : expenseDraft.assets),
  };
}

/**
 * After consent to reset, seed amounts only from a single available debit.
 * All earlier payment links and valuations belong to the previous currency.
 */
export function changeExpenseCurrency(
  expenseDraft: ExpenseEditorDraft,
  data: Finance,
  currency: CurrencyCode,
  created: boolean,
  preferred?: BankTransaction,
): ExpenseEditorDraft {
  const previousExpense = expenseDraft.expense;
  const ledger = data.ledger;
  const available = preferred
    ? -preferred.amountMinor - (bankBalances(ledger).get(preferred.id) ?? 0)
    : 0;
  const original = preferred?.original;
  // The statement's original amount describes the full debit. Once
  // part is allocated, the remaining foreign amount cannot be inferred.
  const total =
    created && preferred && previousExpense.items.length === 1
      ? preferred.currencyCode === currency
        ? available
        : currency === original?.currency &&
            available === -preferred.amountMinor
          ? original.amount
          : 0
      : 0;
  const expense = {
    ...previousExpense,
    currency,
    total,
    feeStatementKept: undefined,
    items: previousExpense.items.map((item) => ({
      ...item,
      amount: total,
      inclusive: true,
    })),
    valuations: [],
    invoiceChecked: false,
  };
  const payments =
    preferred && total > 0
      ? [
          attach(
            makePayment(expense, total, preferred.date),
            preferred,
            available,
          ),
        ]
      : [];
  return {
    ...expenseDraft,
    expense,
    payments,
    assets: suggestedAssets(expense, expenseDraft),
  };
}

/** Seed the new gross line with the unassigned minor units, including a zero remainder. */
export function addExpenseItem(expense: Expense, linesGross: number) {
  return {
    items: [...expense.items, newItem(Math.max(0, expense.total - linesGross))],
  };
}

/**
 * Remove a line from a split bill and detach its asset. When one line
 * remains its gross sets the total, even if the amount was entered net.
 */
export function removeExpenseItem(draft: ExpenseDraft, item: Item) {
  const { expense, assets } = draft;
  const items = expense.items.filter((line) => line !== item);
  const update: Partial<Expense> = { items };
  if (items.length === 1) update.total = impact(items[0], expense.status).gross;
  return { update, assets: assets.filter((asset) => asset.itemId !== item.id) };
}

/**
 * Replace a purchase line and its asset suggestion. A single ordinary item can
 * determine the bill total. For mixed items the user retains control of that total.
 */
export function expenseItemChange(
  expenseDraft: ExpenseEditorDraft,
  item: Item,
  changes: Partial<Item>,
  {
    fee,
    created,
    domestic,
  }: { fee: boolean; created: boolean; domestic: boolean },
) {
  const expense = expenseDraft.expense;
  const next = { ...item, ...changes };
  const items = expense.items.map((line) => (line === item ? next : line));
  const previous = expenseDraft.assets.find(
    (candidate) => candidate.itemId === item.id,
  );
  const asset =
    changes.deduction !== undefined || changes.input !== undefined
      ? previous
      : suggest(
          next,
          expense,
          next.category === item.category ? previous : undefined,
          expenseDraft.assetChoices?.get(choiceKey(next)),
        );
  const update: Partial<Expense> = { items };
  if (
    !fee &&
    expense.items.length === 1 &&
    (changes.amount !== undefined ||
      changes.vat !== undefined ||
      changes.foreignRate !== undefined)
  ) {
    update.total = impact(next, expense.status).gross;
  }
  if (
    created &&
    domestic &&
    (changes.vat === "standard" || changes.vat === "reduced") &&
    !expense.serviceDate &&
    !expense.received &&
    !expense.vatDate
  ) {
    update.serviceDate =
      update.received =
      update.vatDate =
        expense.date || null;
  }
  const assets = [
    ...expenseDraft.assets.filter((candidate) => candidate.itemId !== item.id),
    ...(asset ? [asset] : []),
  ];
  return { update, assets };
}
