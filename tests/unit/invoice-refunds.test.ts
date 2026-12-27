/**
 * @file Match actual debits to cancelled EUR invoices. The credit follows
 * bank evidence while the original receipt keeps its tax review and source.
 */

import test from "node:test";
import assert from "node:assert/strict";
import { prepareAdjustment } from "../../src/lib/invoice-adjustment";
import { refundLimits } from "../../src/lib/invoice-refunds";
import { classificationReview } from "../../src/lib/bank-workflow";
import { bankBalances, invoiceBalances, type Classification } from "../../src/lib/ledger";
import { finance } from "../../src/lib/ledger-validation";
import { annualBalance, taxOverview } from "../../src/lib/tax-overview";
import { bankWrite } from "../../src/lib/vault/bank";
import { writeData } from "../../src/lib/vault/data";
import { invoicesRead } from "../../src/lib/vault/invoices";
import { parseWorkspaceBackup, type WorkspaceBackup } from "../../src/lib/workspace-backup";
import { decryptWorkspace, encryptWorkspace, generateRecoveryKey, importRecoveryKey } from "../../src/lib/vault/crypto";
import { allocate, receivables } from "../fixtures/receivables";
import { convertedReceipt } from "../fixtures/converted-receipt";
import { foreignCredit } from "../fixtures/foreign-credit";

function cancel(data: WorkspaceBackup, index = 0, kind: "cancel" | "replace" | "details" = "cancel") {
  const invoice = data.invoices[index];
  const document = prepareAdjustment(invoice, data.businessProfile!.numbering!, [], {
    id: crypto.randomUUID(), kind, reason: "Order changed", address: "Example Lane 4",
  });
  return writeData(data, "/api/invoices", {
    action: "adjust", id: invoice.id, confirmed: true, format: "pdf", reuse: true,
    received: balance(data, index).received, document,
  }).backup;
}

function balance(data: WorkspaceBackup, index = 0) {
  const invoice = data.invoices[index];
  return invoiceBalances(data.ledger).balance(invoice.id, invoice.totalMinor!);
}

/** One full statement debit can return part or all of an invoice credit. */
function refund(data: WorkspaceBackup, row: number, target = 0) {
  const { id: bankId, amountMinor } = data.transactions![row];
  const entry = {
    id: crypto.randomUUID(), bankId, kind: "refund", status: "REGULAR",
    amount: Math.abs(amountMinor), reference: "Order", vatDate: null, vatMinor: null,
    confirmed: false, refundInvoiceId: data.invoices[target].id,
  } as const;
  return { action: "classify", bankId, revision: data.ledger!.revision, entry };
}

function confirmSale(allocated: WorkspaceBackup) {
  return bankWrite(allocated, {
    action: "reviewSale", revision: allocated.ledger!.revision, id: allocated.ledger!.conversions[0].id,
    confirmed: true, vatDate: "2026-12-10", acknowledgeCashVat: true, valuations: [],
  }).backup;
}

test("two refund debits settle one customer credit without changing the sale or posting tax", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-15") });
  const allocated = allocate(receivables([50000], [59500, -11900, -47600, -1]), 0, 59500);
  const paid = confirmSale(allocated);
  const cancelled = cancel(paid);
  const original = taxOverview(finance(paid), "Q4");
  const request = refund(cancelled, 1);
  const first = bankWrite(cancelled, request);
  const partial = first.backup;
  assert.equal(balance(partial).credit, 47600);
  assert.equal(balance(partial).received, 59500);
  assert.equal(balance(partial).outstanding, 0);
  assert.equal(bankBalances(partial.ledger!).get(request.bankId), 11900);
  assert.throws(() => bankWrite(partial, request), { status: 409 });
  assert.equal(balance(bankWrite(partial, first.result.undo).backup).credit, 59500);
  const replay = bankWrite(partial, { ...request, revision: partial.ledger!.revision }).backup;
  assert.equal(balance(replay).credit, 47600);
  assert.equal(replay.ledger!.classifications.length, 1);

  const full = bankWrite(partial, refund(partial, 2)).backup;
  assert.equal(balance(full).credit, 0);
  assert.equal(balance(full).paid, false);
  assert.throws(() => bankWrite(full, refund(full, 3)));
  assert.deepEqual(full.invoices, paid.invoices);
  assert.deepEqual(full.ledger!.allocations, paid.ledger!.allocations);
  assert.deepEqual(full.ledger!.conversions, paid.ledger!.conversions);
  assert.deepEqual(full.ledger!.matches, paid.ledger!.matches);
  const key = await importRecoveryKey(generateRecoveryKey());
  const restored = await decryptWorkspace(key, await encryptWorkspace(key, full, {
    workspaceId: "refund", keyId: crypto.randomUUID(), revision: 1,
  }));
  assert.deepEqual(restored, full);
  const report = taxOverview(finance(restored), "Q4");
  assert.deepEqual(report.income, original.income);
  assert.deepEqual(report.period, original.period);
  assert.deepEqual(report.annual, original.annual);
  assert.deepEqual(report.pending.map((p) => p.id), restored.transactions!.slice(1, 3).map((r) => r.id));
  assert.equal(annualBalance(report, "0").balance, null);
  const detail = invoicesRead(restored, new URLSearchParams({ id: full.invoices[0].id }));
  assert.ok(detail.invoice && "credit" in detail.invoice);
  assert.equal(detail.invoice.credit, 0);
});

test("refund capacity respects earlier receipts, later refunds and corrections to the payment date", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-20") });
  const first = allocate(receivables([50000], [23800, 35700, -11900, -11901, -11900]), 0, 23800);
  first.transactions![2].date = "2026-12-13";
  first.transactions![3].date = "2026-12-11";
  first.transactions![4].date = "2026-12-09";
  const invoiceId = first.invoices[0].id;
  const paid = bankWrite(first, {
    action: "allocate", bankId: first.transactions![1].id, revision: first.ledger!.revision,
    date: "2026-12-15", parts: [{ invoiceId, amount: 35700 }],
  }).backup;
  const cancelled = cancel(paid);
  const linked = bankWrite(cancelled, refund(cancelled, 2)).backup;
  assert.equal(balance(linked).credit, 47600);
  const books = finance(linked);
  assert.equal(refundLimits(books, "2026-12-09").get(invoiceId), 0);
  assert.equal(refundLimits(books, "2026-12-10").get(invoiceId), 11900);
  assert.equal(refundLimits(books, "2026-12-15").get(invoiceId), 47600);
  // Each earlier debit would leave enough credit today, but at least
  // one refund would be uncovered before the 15 December receipt.
  assert.throws(() => bankWrite(linked, refund(linked, 3)));
  assert.throws(() => bankWrite(linked, refund(linked, 4)));
  const ledger = linked.ledger!;
  const reverse = { action: "reverse", revision: ledger.revision, bankId: linked.transactions![0].id };
  assert.throws(() => bankWrite(linked, reverse), /Check the linked refund/);
  assert.throws(() => bankWrite(linked, {
    action: "reviewSale", revision: ledger.revision, id: ledger.conversions[0].id,
    payment: { date: "2026-12-14", conversionDate: "2026-12-14", source: "Studio" },
    confirmed: false, vatDate: "2026-12-14", valuations: [],
  }), /Check the linked refund/);
  const reversed = bankWrite(linked, { ...reverse, bankId: linked.transactions![1].id });
  assert.equal(balance(reversed.backup).credit, 11900);
  assert.deepEqual(reversed.backup.ledger!.classifications, ledger.classifications);
});

test("an existing refund requires an explicit selection and changing category drops the saved link", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-16") });
  const data = cancel(allocate(receivables([10000], [11900, -11900]), 0, 11900));
  const command = refund(data, 1);
  const { refundInvoiceId, ...unmatched } = command.entry;
  const legacy = bankWrite(data, { ...command, entry: unmatched }).backup;
  assert.equal(balance(legacy).credit, 11900);
  const row = legacy.transactions![1];
  const ledger = legacy.ledger!;
  const original = ledger.classifications[0];
  const selected = { ...original, refundInvoiceId };
  const options = { incomeDay: row.date, validAmount: true, needsType: false };
  const match = classificationReview(row, ledger, original, selected, options);
  assert.equal(match.edited, true);
  assert.equal(match.entry.refundInvoiceId, refundInvoiceId);
  assert.equal(classificationReview(row, ledger, selected, { ...selected, kind: "other" }, options)
    .entry.refundInvoiceId, undefined);
  const linked = bankWrite(legacy, { ...command, revision: ledger.revision, entry: match.entry }).backup;
  assert.equal(balance(linked).credit, 0);
  assert.equal(refundLimits(finance(linked), row.date, row.id).get(refundInvoiceId), 11900);
});

test("reassigning or clearing a refund releases its old credit and keeps the previous link", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-15") });
  const data = allocate(receivables([50000, 10000], [71400, -11900]), 0, 59500, 11900);
  const cancelled = cancel(cancel(data), 1, "replace");
  const first = refund(cancelled, 1);
  const linked = bankWrite(cancelled, first).backup;
  const prior = linked.ledger!.classifications[0];
  const moved = bankWrite(linked, {
    ...first, revision: linked.ledger!.revision,
    entry: { ...prior, refundInvoiceId: data.invoices[1].id },
  }).backup;
  assert.equal(balance(moved).credit, 59500);
  assert.equal(balance(moved, 1).credit, 0);
  const ledger = moved.ledger!;
  assert.deepEqual(ledger.history.slice(-2).map((h) => [h.action, h.revision]), [
    ["unlinkRefund", ledger.revision], ["linkRefund", ledger.revision],
  ]);
  assert.deepEqual(JSON.parse(ledger.history.at(-2)!.before), prior);
  const clear = { action: "classify", bankId: first.bankId, revision: ledger.revision, entry: null };
  const cleared = bankWrite(moved, clear);
  assert.equal(balance(cleared.backup, 1).credit, 11900);
  assert.equal(bankBalances(cleared.backup.ledger!).has(first.bankId), false);
  assert.deepEqual(JSON.parse(cleared.backup.ledger!.history.at(-1)!.before), ledger.classifications[0]);

  // Retry at the new revision to isolate the missing link from the stale
  // revision check. The original clear must still be undoable.
  const afterClear = structuredClone(cleared.backup);
  assert.throws(
    () => bankWrite(cleared.backup, { ...clear, revision: cleared.backup.ledger!.revision }),
    { status: 409, message: "This transaction changed. Reopen it and try again." },
  );
  assert.deepEqual(cleared.backup, afterClear);
  assert.equal(balance(bankWrite(cleared.backup, cleared.result.undo).backup, 1).credit, 0);
  const changed = bankWrite(moved, {
    ...clear, entry: { ...first.entry, kind: "other", refundInvoiceId: undefined },
  }).backup;
  assert.equal(balance(changed, 1).credit, 11900);
});

function importRefund(data: WorkspaceBackup, date: string) {
  return bankWrite(data, {
    action: "import", expectedIndices: [0],
    rows: [{
      account: "Refunds EUR", description: "Customer refund", date,
      currencyCode: "EUR", amountMinor: -11900, externalId: "return",
    }],
  }).backup;
}

test("a January refund reduces credit without moving December amounts or assuming next year's rules", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-19") });
  const cancelled = cancel(confirmSale(allocate(receivables([10000], [11900]), 0, 11900)));
  t.mock.timers.setTime(Date.parse("2027-01-15"));
  const data = importRefund(cancelled, "2027-01-12");
  const linked = bankWrite(data, refund(data, 1)).backup;
  assert.equal(balance(linked).credit, 0);
  const books = finance(linked);
  const before = taxOverview(finance(cancelled), "Q4");
  const after = taxOverview(books, "Q4");
  assert.deepEqual(after.income.fields.map((field) => field.amount), [10000, 1900]);
  assert.deepEqual(after.income, before.income);
  assert.deepEqual(after.period, before.period);
  assert.deepEqual(after.annual, before.annual);
  const next = taxOverview(books, "Q1", 2027);
  assert.equal(next.annual, null);
  assert.equal(next.income.totals, null);
  assert.ok(next.pending.some((item) => item.id === data.transactions![1].id && item.years.includes(2027)));
});

test("a EUR debit cannot settle a foreign invoice or a EUR invoice paid into a foreign account", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-19") });
  for (const paid of [foreignCredit(), convertedReceipt("USD", "0.9", 90000)]) {
    const data = importRefund(cancel(paid), "2026-12-19");
    const command = refund(data, 1);
    assert.ok(balance(data).credit >= command.entry.amount);
    assert.equal(refundLimits(finance(data)).has(data.invoices[0].id), false);
    assert.throws(() => bankWrite(data, command), /Check the linked refund/);
  }
});

test("new saves and restore reject invented links, non-EUR debits, duplicate use and tax confirmation", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-15") });
  const data = allocate(receivables([50000], [35700, -23800, -11901, 23800]), 0, 35700);
  const request = refund(data, 1);
  assert.throws(() => bankWrite(data, request));
  const corrected = cancel(data, 0, "details");
  assert.throws(() => bankWrite(corrected, refund(corrected, 1)));
  const cancelled = cancel(data);
  assert.throws(() => bankWrite(cancelled, refund(cancelled, 3)));
  const linked = bankWrite(cancelled, refund(cancelled, 1)).backup;
  assert.throws(() => bankWrite(linked, refund(linked, 2)));
  assert.throws(() => bankWrite(linked, {
    action: "remove", revision: linked.ledger!.revision, id: request.bankId,
  }));
  for (const patch of [
    { kind: "other" }, { refundInvoiceId: "missing" }, { confirmed: true },
    { amount: 23799 }, { vatMinor: 3800 }, { vatDate: "2026-12-10" },
  ] satisfies Partial<Classification>[]) {
    const forged = structuredClone(linked);
    Object.assign(forged.ledger!.classifications[0], patch);
    assert.throws(() => parseWorkspaceBackup(forged));
    assert.throws(() => bankWrite(cancelled, {
      ...refund(cancelled, 1), entry: { ...request.entry, ...patch },
    }));
  }
  for (const patch of [
    { currencyCode: "USD" }, { amountMinor: 23800 }, { fee: { amount: 5, currency: "EUR" } },
    { original: { amount: 25000, currency: "USD" } }, { rate: "1.12" },
  ]) {
    const forged = structuredClone(linked);
    Object.assign(forged.transactions![1], patch);
    assert.throws(() => parseWorkspaceBackup(forged));
  }
  const plain = structuredClone(linked);
  Object.assign(plain.transactions![1], { rate: "1.0000", original: { currency: "EUR", amount: 23800 } });
  assert.equal(balance(parseWorkspaceBackup(plain)).credit, 11900);
  const duplicate = structuredClone(linked);
  duplicate.ledger!.classifications.push({ ...duplicate.ledger!.classifications[0], id: crypto.randomUUID() });
  assert.throws(() => parseWorkspaceBackup(duplicate));
  const overpaid = structuredClone(linked);
  overpaid.ledger!.classifications.push(refund(linked, 2).entry);
  assert.throws(() => parseWorkspaceBackup(overpaid));
  assert.equal(balance(linked).credit, 11900);
});
