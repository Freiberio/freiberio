/**
 * @file Exercise the expense drawer without React. The opening draft may
 * already contain a proposed link, so use a separate saved record in tests.
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import {
  addExpenseItem,
  changeExpenseCurrency,
  depreciationPaused,
  expenseItemChange,
  patchExpense,
  removeExpenseItem,
  startingExpenseDraft,
  updateExpenseAsset,
} from "../../src/lib/expense-draft";
import {
  expenseFromDebit,
  makePayment,
  proposeExpenseLink,
  rankExpenseMatches,
} from "../../src/lib/expense-links";
import {
  expenseChanges,
  expenseCommand,
  expenseLinks,
  expenseReview,
} from "../../src/lib/expense-review";
import {
  draftOf,
  emptyLedger,
  expenseAllocations,
  newExpense,
  newItem,
  taxFacts,
  type ExpenseDraft,
  type Finance,
  type Item,
} from "../../src/lib/ledger";
import { finance } from "../../src/lib/ledger-validation";
import { rules2026 } from "../../src/lib/rules-2026";
import { bankWrite } from "../../src/lib/vault/bank";
import { bankCommandSchema } from "../../src/lib/vault/bank-commands";
import { exampleBackup } from "../fixtures/workspace-backup";

const day = "2026-03-20";

function purchase() {
  const data: Finance = {
    ledger: emptyLedger(),
    invoices: [],
    status: "REGULAR",
    vatFrequency: "QUARTERLY",
    rows: [
      {
        id: crypto.randomUUID(),
        account: "Studio",
        version: 1,
        date: day,
        currencyCode: "EUR",
        amountMinor: -11900,
        description: "Office",
        externalId: "debit",
      },
    ],
  };
  const expense = newExpense("REGULAR", day, 11900);
  Object.assign(expense, {
    supplier: "Office",
    serviceDate: day,
    received: day,
    vatDate: day,
    invoiceChecked: true,
    reference: "A-1",
  });
  Object.assign(expense.items[0], { category: "office", vat: "standard" });
  const draft: ExpenseDraft = {
    expense,
    assets: [],
    payments: [makePayment(expense, expense.total)],
  };
  return { data, draft, row: data.rows[0] };
}

/** Follow the editor's two steps so a line's asset choice survives the bill update. */
function editLine(
  data: Finance,
  draft: ExpenseDraft,
  index: number,
  patch: Partial<Item>,
) {
  const review = expenseReview(data, draft, { pendingFiles: false });
  const { update, assets } = expenseItemChange(
    draft,
    draft.expense.items[index],
    patch,
    {
      fee: false,
      created: true,
      domestic: review.domestic,
    },
  );
  return patchExpense(
    draft,
    data,
    update,
    review,
    {
      created: true,
      manualStatus: false,
      manualPeriod: false,
      sameDates: false,
    },
    assets,
  );
}

test("the preview sums rounded line amounts and keeps each tax treatment independent", () => {
  const { data, draft } = purchase();
  const first = draft.expense.items[0];
  // Three cents gross cannot be reproduced by reversing a rounded net display.
  Object.assign(first, { amount: 3, inclusive: true });
  draft.expense.items.push({
    ...newItem(1000),
    category: "office",
    vat: "reduced",
    inclusive: false,
  });
  draft.expense.total = 1073;
  const before = structuredClone(draft);
  const { preview, totals } = expenseReview(data, draft, {
    pendingFiles: false,
  });
  assert.deepEqual(
    preview.items.map(({ gross, net, vat }) => [gross, net, vat]),
    [
      [3, 3, 0],
      [1070, 1000, 70],
    ],
  );
  assert.equal(totals.input, 70);
  assert.equal(totals.income, 1003);
  const edited = editLine(data, draft, 1, { amount: 1100 });
  assert.equal(edited.expense.total, 1073);
  assert.equal(edited.expense.items[0], first);
  assert.equal(
    expenseReview(data, edited, { pendingFiles: false }).preview.total.gross,
    1180,
  );
  assert.deepEqual(draft, before);
});

test("VAT fields follow all items and keep inapplicable values when hidden", () => {
  const { data, draft } = purchase();
  draft.expense.items.push({
    ...newItem(1200),
    category: "office",
    vat: "foreign",
    foreignRate: 2000,
  });
  const review = (expenseDraft: ExpenseDraft) =>
    expenseReview(data, expenseDraft, { pendingFiles: false });
  assert.equal(review(draft).needsDates, true);
  const hidden = editLine(data, draft, 0, { vat: "exempt" });
  assert.equal(review(hidden).needsDates, false);
  assert.equal(hidden.expense.vatDate, day);
  const standard = editLine(data, hidden, 1, { vat: "standard" });
  assert.equal(review(standard).needsDates, true);
  assert.equal(review(standard).totals.input, 192);
  const foreign = editLine(data, standard, 1, { vat: "foreign" });
  assert.equal(foreign.expense.items[1].foreignRate, 2000);
  assert.equal(review(foreign).totals.input, 0);
  assert.equal(review(foreign).preview.items[1].vat, 200);
});

test("a split starts at the gross remainder and returns to the last line's gross", () => {
  const { data, draft } = purchase();
  const expense = draft.expense;
  Object.assign(expense.items[0], { amount: 9000, inclusive: false });
  const { preview } = expenseReview(data, draft, { pendingFiles: false });
  const addition = addExpenseItem(expense, preview.total.gross);
  assert.equal(addition.items[1].amount, 1190);
  assert.equal(addition.items[1].inclusive, true);
  assert.equal(addExpenseItem(expense, expense.total + 1).items[1].amount, 0);
  assert.equal(expense.items.length, 1);
  const split = { ...draft, expense: { ...expense, ...addition } };
  const withAsset = editLine(data, split, 1, {
    category: "furniture",
    vat: "standard",
  });
  const second = withAsset.expense.items[1];
  assert.equal(withAsset.assets[0].itemId, second.id);
  const { update, assets } = removeExpenseItem(withAsset, second);
  assert.deepEqual(assets, []);
  assert.equal(update.total, 10710);
  assert.deepEqual(update.items, expense.items);
  assert.equal(withAsset.assets.length, 1);
  const three = {
    ...withAsset,
    expense: {
      ...withAsset.expense,
      ...addExpenseItem(withAsset.expense, 11900),
    },
  };
  const stillSplit = removeExpenseItem(three, three.expense.items[0]);
  assert.equal(stillSplit.update.total, undefined);
  assert.deepEqual(stillSplit.assets, withAsset.assets);
});

/** Eight years is a fictional override to exercise the source field. */
function furniturePurchase() {
  const { data, draft } = purchase();
  const original = editLine(data, draft, 0, { category: "furniture" });
  const asset = original.assets[0];
  const desk = updateExpenseAsset(original, asset, {
    name: "Desk",
    method: "linear",
    years: 8,
    basis: "Example schedule",
  });
  return { data, asset, desk };
}

test("asset fields survive method switches and deductions use the new schedule", () => {
  const { data, asset, desk } = furniturePurchase();
  const hidden = updateExpenseAsset(desk, desk.assets[0], { method: "review" });
  const restored = updateExpenseAsset(hidden, hidden.assets[0], {
    method: "linear",
  });
  assert.deepEqual(restored, desk);
  assert.equal(asset.method, "gwg");
  assert.equal(asset.name, "");
  const reduced = editLine(data, restored, 0, { deduction: 5000 });
  assert.deepEqual(reduced.assets, desk.assets);
  // March acquisition gives ten months of an eight-year schedule, in cents.
  const review = (expenseDraft: ExpenseDraft) =>
    expenseReview(data, expenseDraft, { pendingFiles: false });
  assert.equal(review(hidden).totals.depreciation, 0);
  assert.equal(review(restored).totals.depreciation, 1042);
  assert.equal(review(reduced).totals.depreciation, 521);
  assert.equal(review(reduced).totals.income, 521);
});

/** General edits follow the same review path as the drawer. */
function editBill(
  data: Finance,
  draft: ExpenseDraft,
  patch: Partial<ExpenseDraft["expense"]>,
) {
  return patchExpense(
    draft,
    data,
    patch,
    expenseReview(data, draft, { pendingFiles: false }),
    {
      created: false,
      manualStatus: false,
      manualPeriod: false,
      sameDates: false,
    },
  );
}

test("correcting a bill date retains the acquisition date and manual schedule", () => {
  const { data, desk } = furniturePurchase();
  const moved = editBill(data, desk, { date: "2026-03-21" });
  assert.equal(moved.expense.date, "2026-03-21");
  assert.equal(moved.expense.invoiceChecked, false);
  assert.deepEqual(moved.assets, desk.assets);
  assert.equal(moved.assets[0].date, day);
  assert.equal(moved.assets[0].basis, "Example schedule");
  for (const draft of [desk, moved])
    assert.equal(
      expenseReview(data, draft, { pendingFiles: false }).totals.depreciation,
      1042,
    );
});

test("a manual method follows the revised cost, including VAT status and line amount changes", () => {
  const { data, desk } = furniturePurchase();
  const doubled = editBill(data, desk, { total: 23800 });
  const smallBusiness = editBill(data, desk, { status: "SMALL_BUSINESS" });
  const line = editLine(data, desk, 0, { amount: 23800 });
  const net = editLine(data, desk, 0, { amount: 20000, inclusive: false });
  for (const draft of [doubled, line, net, smallBusiness]) {
    assert.deepEqual(draft.assets, desk.assets);
    const review = expenseReview(data, draft, { pendingFiles: false });
    // The existing schedule includes ten months. Non-deductible VAT stays in cost.
    assert.equal(
      review.totals.depreciation,
      draft === smallBusiness ? 1240 : 2083,
    );
  }
  assert.deepEqual(
    editLine(data, desk, 0, { vat: "reduced" }).assets,
    desk.assets,
  );
});

test("a saved or selected method is protected even when it matched a suggestion", () => {
  const { data, draft } = purchase();
  const auto = editLine(data, draft, 0, {
    category: "furniture",
    amount: 119000,
  });
  assert.equal(auto.assets[0].method, "linear");
  const cheaper = (draft: ExpenseDraft) =>
    editLine(data, draft, 0, { amount: 11900 });
  const named = updateExpenseAsset(auto, auto.assets[0], { name: "Desk" });
  assert.equal(cheaper(named).assets[0].method, "gwg");
  // The method was suggested. Editing only its useful life still accepts it.
  const custom = updateExpenseAsset(named, named.assets[0], { years: 8 });
  assert.deepEqual(cheaper(custom).assets, custom.assets);
  const selected = updateExpenseAsset(named, named.assets[0], {
    method: "linear",
  });
  assert.equal(
    expenseChanges(selected, {
      startingDraft: named,
      initial: named,
      saved: named,
      pendingFiles: false,
      checking: false,
    }).dirty,
    false,
  );
  const reopened = startingExpenseDraft(structuredClone(named));
  for (const draft of [selected, reopened])
    assert.deepEqual(cheaper(draft).assets, named.assets);
  const review = updateExpenseAsset(named, named.assets[0], {
    method: "review",
  });
  assert.equal(cheaper(review).assets[0].method, "review");
  assert.equal(
    depreciationPaused(review, review.expense.items[0], review.assets[0]),
    false,
  );
});

test("the bank command stores only the active asset and reopening protects the saved method", () => {
  const { desk } = furniturePurchase();
  function save(
    workspace: ReturnType<typeof exampleBackup>,
    draft: ExpenseDraft,
  ) {
    const data = finance(workspace);
    const review = expenseReview(data, draft, { pendingFiles: false });
    const command = expenseCommand(
      draft,
      data.ledger.revision,
      undefined,
      review,
      {
        blocked: false,
        unchanged: false,
        confirm: false,
      },
    );
    assert.ok(command);
    assert.equal("assetChoices" in command, false);
    return bankWrite(workspace, JSON.parse(JSON.stringify(command))).backup;
  }
  const first = save(exampleBackup(), desk);
  const ledger = first.ledger!;
  const opened = startingExpenseDraft(draftOf(ledger, ledger.expenses[0]));
  const corrected = editBill(finance(first), opened, { date: "2026-03-21" });
  const second = save(first, corrected).ledger!;
  assert.equal(second.revision, ledger.revision + 1);
  assert.equal(second.expenses[0].date, "2026-03-21");
  assert.deepEqual(draftOf(second, second.expenses[0]).assets, desk.assets);
});

test("a method outside its limits requires review and cannot silently become another deduction", () => {
  const { data, draft } = purchase();
  const auto = editLine(data, draft, 0, { category: "furniture" });
  const chosen = updateExpenseAsset(auto, auto.assets[0], {
    name: "Desk",
    method: "gwg",
  });
  const atLimit = editLine(data, chosen, 0, {
    amount: 80000,
    inclusive: false,
  });
  const above = editLine(data, atLimit, 0, { amount: 80001 });
  assert.equal(atLimit.assets[0].method, "gwg");
  assert.deepEqual(above.assets[0], { ...chosen.assets[0], method: "review" });
  assert.equal(
    depreciationPaused(above, above.expense.items[0], above.assets[0]),
    true,
  );
  const review = expenseReview(data, above, { pendingFiles: false });
  assert.equal(review.totals.depreciation, 0);
  assert.ok(
    review.preview.reasons.includes(
      "Review the asset, business use and depreciation.",
    ),
  );
  const options = { blocked: false, unchanged: false, confirm: true };
  assert.equal(expenseCommand(above, 0, undefined, review, options), undefined);
  const save = expenseCommand(above, 0, undefined, review, {
    ...options,
    confirm: false,
  })!;
  assert.equal(save.assets[0].method, "review");
  assert.deepEqual(bankCommandSchema.parse(save), save);
  assert.deepEqual(
    editLine(data, above, 0, { amount: 80000 }).assets,
    chosen.assets,
  );
  const reopened = startingExpenseDraft({
    expense: save.expense,
    assets: save.assets,
    payments: save.payments,
  });
  assert.equal(
    editLine(data, reopened, 0, { amount: 80000 }).assets[0].method,
    "review",
  );
});

test("temporary review preserves the original schedule in the open draft only", () => {
  const { data, desk } = furniturePurchase();
  for (const date of ["", "2099-03-20"]) {
    const blocked = editBill(data, desk, { date });
    assert.equal(blocked.assets[0].method, "review");
    const review = expenseReview(data, blocked, { pendingFiles: false });
    assert.deepEqual(review.preview.entries, []);
    assert.deepEqual(
      editBill(data, blocked, { date: day }).assets,
      desk.assets,
    );
  }
  const noStatus = editBill(data, desk, { status: "NOT_SET" });
  assert.equal(noStatus.assets[0].method, "review");
  assert.deepEqual(
    editBill(data, noStatus, { status: "REGULAR" }).assets,
    desk.assets,
  );
  const mixed = editLine(data, desk, 0, { business: 5000 });
  assert.equal(mixed.assets[0].method, "review");
  const renamed = updateExpenseAsset(mixed, mixed.assets[0], {
    name: "Writing desk",
  });
  const restored = editLine(data, renamed, 0, { business: 10000 });
  assert.deepEqual(restored.assets[0], {
    ...desk.assets[0],
    name: "Writing desk",
  });
  const foreign = changeExpenseCurrency(desk, data, "GBP", false);
  assert.equal(foreign.assets[0].method, "review");
  assert.deepEqual(
    changeExpenseCurrency(foreign, data, "EUR", false).assets,
    desk.assets,
  );
});

test("an asset choice stays with its own item and category on a split bill", () => {
  const { data, desk } = furniturePurchase();
  const split = editBill(
    data,
    desk,
    addExpenseItem(desk.expense, desk.expense.total),
  );
  const two = editLine(data, split, 1, {
    category: "furniture",
    amount: 11900,
    vat: "standard",
  });
  const next = editBill(data, two, {
    total: 23800,
    date: "2026-03-21",
    status: "SMALL_BUSINESS",
  });
  assert.deepEqual(next.assets[0], desk.assets[0]);
  assert.equal(next.assets[1].method, "gwg");
  const ordinary = editLine(data, next, 0, { category: "office" });
  assert.deepEqual(ordinary.assets, [next.assets[1]]);
  const restored = editLine(data, ordinary, 0, { category: "furniture" });
  assert.deepEqual(
    restored.assets.find((asset) => asset.itemId === desk.expense.items[0].id),
    desk.assets[0],
  );
  const { assets } = removeExpenseItem(restored, restored.expense.items[0]);
  assert.deepEqual(assets, [next.assets[1]]);
});

test("linking the dates moves them together while explicit receipt and period choices stay put", () => {
  const { data, draft } = purchase();
  draft.expense.received = "2026-03-22";
  draft.expense.vatDate = "2026-03-31";
  const review = expenseReview(data, draft, { pendingFiles: false });
  const move = (sameDates: boolean) =>
    patchExpense(draft, data, { date: "2026-04-04" }, review, {
      created: false,
      manualStatus: false,
      manualPeriod: false,
      sameDates,
    }).expense;
  const linked = move(true);
  assert.equal(linked.vatDate, "2026-04-04");
  assert.equal(linked.serviceDate, linked.date);
  assert.equal(linked.received, linked.date);
  const separate = move(false);
  assert.equal(separate.received, "2026-03-22");
  assert.equal(separate.serviceDate, day);
  assert.equal(separate.vatDate, "2026-03-31");
});

test("queued evidence can complete a preview without leaking a marker into the command", () => {
  const { data, draft } = purchase();
  const review = (pendingFiles: boolean) =>
    expenseReview(data, draft, { pendingFiles });
  assert.ok(review(false).preview.reasons.includes("Missing evidence"));
  const ready = review(true);
  assert.deepEqual(ready.preview.reasons, []);
  assert.equal(ready.totals.income, 10000);
  assert.equal(ready.totals.input, 1900);
  const submit = (blocked: boolean, pending: boolean, confirm = true) =>
    expenseCommand(draft, data.ledger.revision, undefined, review(pending), {
      blocked,
      unchanged: false,
      confirm,
    });
  assert.equal(submit(true, true), undefined);
  assert.equal(submit(false, false), undefined);
  assert.equal(submit(false, false, false)?.confirm, "review");
  const command = submit(false, true);
  assert.equal(command?.confirm, "confirm");
  assert.deepEqual(command.documents, []);
  assert.deepEqual(command.expense.documents, []);
  assert.deepEqual(draft.expense.documents, []);
  assert.equal(
    expenseChanges(draft, {
      startingDraft: draft,
      initial: draft,
      pendingFiles: false,
      checking: true,
    }).dirty,
    true,
  );
});

test("a proposed link needs saving even when tax facts and confirmation survive", () => {
  const { data, draft: saved, row } = purchase();
  Object.assign(saved.expense, {
    confirmed: true,
    rule: rules2026.id,
    external: true,
  });
  const draft = proposeExpenseLink(saved, row, 11900, saved.payments[0].id);
  assert.equal(saved.payments[0].links.length, 0);
  assert.deepEqual(
    expenseChanges(draft, {
      startingDraft: draft,
      initial: draft,
      saved,
      pendingFiles: false,
      checking: false,
    }),
    {
      dirty: false,
      unchanged: false,
    },
  );
  assert.deepEqual(
    expenseChanges(saved, {
      startingDraft: saved,
      initial: saved,
      saved,
      pendingFiles: false,
      checking: false,
    }),
    {
      dirty: false,
      unchanged: true,
    },
  );
  draft.expense = { ...draft.expense, notes: "Updated" };
  const review = () =>
    expenseReview(data, draft, { pendingFiles: false, saved });
  assert.equal(review().stillConfirmed, true);
  const submit = (unchanged: boolean) =>
    expenseCommand(draft, data.ledger.revision, row.id, review(), {
      blocked: false,
      unchanged,
      confirm: false,
    });
  assert.equal(submit(true), undefined);
  assert.equal(submit(false)?.confirm, "keep");
  draft.expense.external = false;
  assert.equal(taxFacts(saved), taxFacts(draft));
  assert.equal(review().needsReview, true);
  draft.expense.external = true;
  draft.expense.items = [{ ...draft.expense.items[0], business: 5000 }];
  assert.equal(submit(false)?.confirm, "review");
});

test("the expense editor and writer agree when identical fields arrive in a different order", () => {
  const { draft } = purchase();
  draft.expense.external = true;
  const workspace = bankWrite(exampleBackup(), {
    action: "expense",
    revision: 0,
    ...draft,
    documents: [],
    confirm: "confirm",
  }).backup;
  const data = finance(workspace);
  const saved = draftOf(data.ledger, data.ledger.expenses[0]);
  // newItem and the saved item schema build their fields in different orders.
  const edited = structuredClone(saved);
  edited.expense.items = draft.expense.items;
  const { amount, ...payment } = edited.payments[0];
  edited.payments[0] = { ...payment, amount };
  assert.deepEqual(edited, saved);
  const changes = () =>
    expenseChanges(edited, {
      startingDraft: saved,
      initial: edited,
      saved,
      pendingFiles: false,
      checking: false,
    });
  const review = () =>
    expenseReview(data, edited, { saved, pendingFiles: false });
  const save = () =>
    bankWrite(workspace, {
      action: "expense",
      revision: data.ledger.revision,
      ...edited,
      documents: [],
      confirm: "keep",
    }).backup.ledger!.expenses[0];

  assert.equal(save().confirmed, true);
  assert.equal(review().stillConfirmed, true);
  assert.deepEqual(changes(), { dirty: false, unchanged: true });

  edited.expense.supplier += " ";
  assert.equal(changes().dirty, true);
  edited.expense.supplier = saved.expense.supplier;
  edited.expense.notes = "Keep this note";
  assert.deepEqual(changes(), { dirty: true, unchanged: false });
  assert.equal(review().stillConfirmed, true);
  assert.equal(save().confirmed, true);

  edited.expense.items[0].business = 5000;
  assert.equal(review().needsReview, true);
  assert.equal(save().confirmed, false);
});

test("tax facts ignore object key order, evidence and absent options but preserve list order", () => {
  const { draft } = purchase();
  draft.expense.items.push(newItem(100));
  const copy = structuredClone(draft);
  copy.expense.oneOffConversionFee = undefined;
  copy.expense.documents.push(crypto.randomUUID());
  copy.expense.feeStatementKept = true;
  assert.equal(taxFacts(copy), taxFacts(draft));
  copy.expense.oneOffConversionFee = true;
  assert.notEqual(taxFacts(copy), taxFacts(draft));
  delete copy.expense.oneOffConversionFee;
  copy.expense.items.reverse();
  assert.notEqual(taxFacts(copy), taxFacts(draft));
  copy.expense.items.reverse();
  const { id, ...fields } = copy.expense;
  copy.expense = { ...fields, id };
  assert.equal(taxFacts(copy), taxFacts(draft));

  draft.payments.push(makePayment(draft.expense, 100));
  copy.payments = [...draft.payments].reverse();
  assert.notEqual(taxFacts(copy), taxFacts(draft));
  copy.payments.reverse();
  assert.equal(taxFacts(copy), taxFacts(draft));
  copy.expense.vatDate = null;
  assert.notEqual(taxFacts(copy), taxFacts(draft));
});

test("only an untouched debit can provide the full original foreign amount", () => {
  const { data, row } = purchase();
  row.original = { amount: 10000, currency: "GBP" };
  row.rate = "1.19";
  const draft = expenseFromDebit(row, 11900, data.status);
  assert.equal(draft.expense.currency, "GBP");
  assert.equal(draft.payments[0].links[0].amount, 10000);
  assert.equal(draft.payments[0].links[0].bankAmount, 11900);
  const euro = changeExpenseCurrency(draft, data, "EUR", true, row);
  assert.equal(euro.expense.total, 11900);
  assert.equal(
    changeExpenseCurrency(euro, data, "GBP", true, row).expense.total,
    10000,
  );
  data.ledger.matches.push({ ...draft.payments[0].links[0], bankAmount: 1900 });
  assert.equal(
    expenseFromDebit(row, 10000, data.status).expense.currency,
    "EUR",
  );
  const cleared = changeExpenseCurrency(euro, data, "GBP", true, row);
  assert.equal(cleared.expense.total, 0);
  assert.deepEqual(cleared.payments, []);
  assert.deepEqual(cleared.expense.valuations, []);
});

test("an automatic share tracks the total until edited separately, with limits on both sides", () => {
  const { data, row } = purchase();
  const draft = expenseFromDebit(row, 11900, data.status);
  const update = (expenseDraft: ExpenseDraft, total: number) =>
    patchExpense(
      expenseDraft,
      data,
      { total },
      expenseReview(data, expenseDraft, { pendingFiles: false }),
      {
        preferred: row,
        created: true,
        manualStatus: false,
        manualPeriod: false,
        sameDates: false,
      },
    );
  const split = update(draft, 8000);
  const payment = split.payments[0];
  assert.equal(payment.links[0].bankAmount, 8000);
  assert.equal(payment.amount, 8000);
  assert.equal(draft.payments[0].amount, 11900);
  const allocations = expenseAllocations(data, split);
  assert.equal(allocations.balance(row), 3900);
  assert.equal(expenseLinks(data, split, allocations).splitContext, true);
  payment.amount = payment.links[0].amount = payment.links[0].bankAmount = 7000;
  assert.equal(update(split, 9000).payments[0].amount, 7000);
  assert.equal(expenseAllocations(data, update(split, 5000)).invalid, true);
  assert.equal(update(draft, 12000).payments[0].amount, 11900);
});

test("fee and period suggestions stay local and manual VAT dates survive a receipt date change", () => {
  const { data, draft } = purchase();
  draft.expense.vatDate = null;
  const start = startingExpenseDraft(draft);
  assert.equal(draft.expense.vatDate, null);
  assert.equal(start.expense.vatDate, day);
  const changeDate = (manualPeriod: boolean) =>
    patchExpense(
      start,
      data,
      { received: "2026-04-04" },
      expenseReview(data, start, { pendingFiles: false }),
      { manualPeriod, created: false, manualStatus: false, sameDates: false },
    );
  assert.equal(changeDate(false).expense.vatDate, "2026-04-04");
  assert.equal(changeDate(true).expense.vatDate, day);
  assert.equal(changeDate(true).expense.invoiceChecked, false);
  Object.assign(draft.expense.items[0], { category: "bank", vat: "pending" });
  assert.equal(startingExpenseDraft(draft).expense.items[0].vat, "exempt");
  assert.equal(draft.expense.items[0].vat, "pending");
});

test("single items can set a total, mixed bills keep it and fully matched payments disappear from suggestions", () => {
  const { draft, row } = purchase();
  const change = () =>
    expenseItemChange(
      draft,
      draft.expense.items[0],
      { amount: 10000, inclusive: false },
      { fee: false, created: true, domestic: true },
    );
  assert.equal(change().update.total, 11900);
  draft.expense.items.push(newItem(100));
  assert.equal(change().update.total, undefined);
  assert.equal(rankExpenseMatches([draft], row, false).length, 1);
  const linked = proposeExpenseLink(draft, row, 11900, draft.payments[0].id);
  assert.deepEqual(rankExpenseMatches([linked], row, false), []);
});
