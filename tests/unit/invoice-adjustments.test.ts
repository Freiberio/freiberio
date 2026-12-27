/**
 * @file Check correction history and reversal constraints across backup versions.
 * Preserve the issued original and account separately for any credit still held.
 */

import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PDFDocument } from "pdf-lib";
import {
  prepareAdjustment,
  type Adjustment,
} from "../../src/lib/invoice-adjustment";
import { renderInvoice } from "../../src/lib/invoice-pdf";
import { type DraftInvoice } from "../../src/lib/invoices";
import { bundle, unpack, sealFile, inspect } from "../../src/lib/vault/receipts";
import { initialReview, prepareDocument } from "../../src/lib/invoice-issue";
import { invoiceBalances, newExpense } from "../../src/lib/ledger";
import { finance } from "../../src/lib/ledger-validation";
import { annualBalance, taxOverview } from "../../src/lib/tax-overview";
import { bankWrite } from "../../src/lib/vault/bank";
import { writeData } from "../../src/lib/vault/data";
import {
  parseWorkspaceBackup,
  type WorkspaceBackup,
} from "../../src/lib/workspace-backup";
import {
  encryptWorkspace,
  encode,
  generateRecoveryKey,
  importRecoveryKey,
} from "../../src/lib/vault/crypto";
import { receivables, allocate } from "../fixtures/receivables";

const post = (data: WorkspaceBackup, request: object) =>
  writeData(data, "/api/invoices", request).backup;

const balance = (d: WorkspaceBackup) =>
  invoiceBalances(d.ledger).balance(d.invoices[0].id, 59500);

function change(data: WorkspaceBackup, kind: Adjustment["kind"]) {
  const i = data.invoices[0];
  return {
    action: "adjust",
    id: i.id,
    format: "pdf",
    confirmed: true,
    reuse: true,
    received: balance(data).received,
    document: prepareAdjustment(
      i,
      data.businessProfile!.numbering!,
      data.ledger?.adjustments ?? [],
      {
        id: crypto.randomUUID(),
        kind,
        reason: "Change of order",
        address: "Example Street 2",
      },
    ),
  };
}

/** A reviewed December receipt of €500 plus €95 VAT, with no other bank entries. */
function paidInvoice() {
  const data = allocate(receivables([50000], [59500]), 0, 59500);
  return bankWrite(data, {
    action: "reviewSale",
    revision: data.ledger!.revision,
    id: data.ledger!.conversions[0].id,
    confirmed: true,
    acknowledgeCashVat: true,
    vatDate: "2026-12-10",
    valuations: [],
  }).backup;
}

/** A new document must not silently move a receipt or add a second tax source. */
function checkDecemberReceipt(data: WorkspaceBackup, bankId: string) {
  const report = taxOverview(finance(data), "Q4", 2026);
  const fields = [...report.income.fields, ...report.period!.fields, ...report.annual!.fields];
  assert.deepEqual(fields.map((field) => [field.form, field.field, field.amount]), [
    ["EÜR", 112, 50000], ["EÜR", 140, 9500], ["UStVA", 81, 50000], ["USt 2 A", 177, 50000],
  ]);
  for (const field of fields) {
    assert.deepEqual(
      field.contributions.map((source) => [source.kind, source.id, source.date, source.amount]),
      [["bank", bankId, "2026-12-10", field.amount]],
    );
  }
  assert.equal(report.period!.totals?.net, 9500);
  assert.equal(report.annual!.totals?.net, 9500);
  return report;
}

function issueReplacement(linked: WorkspaceBackup) {
  const replacement = linked.invoices[1];
  const profile = linked.businessProfile!;
  const review = initialReview(replacement as DraftInvoice, profile, "en");
  return post(linked, {
    action: "issue",
    id: replacement.id,
    version: replacement.version,
    review,
    document: prepareDocument(
      replacement,
      { profile, customer: linked.clients[0] },
      review,
    ),
    confirmed: true,
  });
}

test("corrections, cancellations and replacements have independent send records", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-20") });
  const data = receivables([50000], []);
  const original = data.invoices[0];
  const mark = {
    action: "delivery",
    invoiceId: original.id,
    number: original.issued!.number,
    previousId: null,
    sentOn: "2026-12-03",
  };
  const sent = post(data, mark);
  const corrected = post(sent, change(sent, "details"));
  const correction = corrected.ledger!.adjustments![0];
  assert.throws(() => post(corrected, { ...mark, number: correction.number }));
  const sentCorrection = post(corrected, {
    ...mark, number: correction.number, sentOn: correction.date,
  });
  const linked = post(sentCorrection, change(sentCorrection, "replace"));
  const cancellation = linked.ledger!.adjustments![1];
  const sentCancellation = post(linked, {
    ...mark, number: cancellation.number, sentOn: cancellation.date,
  });
  const replacement = issueReplacement(sentCancellation);
  assert.deepEqual(
    replacement.invoiceDeliveries!.map((d) => d.number),
    [mark.number, correction.number, cancellation.number],
  );
  assert.deepEqual(replacement.invoices[0], original);
  const next = replacement.invoices[1];
  const sentReplacement = post(replacement, {
    ...mark, invoiceId: next.id, number: next.issued!.number, sentOn: next.issued!.date,
  });
  assert.deepEqual(sentReplacement.invoices, replacement.invoices);
  assert.equal(sentReplacement.invoiceDeliveries!.length, 4);
});

test("an adjustment accepts reordered fields but rejects a changed original number", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-20") });
  const data = receivables([50000], []);
  const input = change(data, "details");
  const { originalNumber, numbering, ...rest } = input.document;
  const { prefix, ...sequence } = numbering;
  const document = { ...rest, numbering: { ...sequence, prefix }, originalNumber };
  const saved = post(data, { ...input, document });
  assert.deepEqual(saved.ledger!.adjustments, [input.document]);
  assert.throws(
    () => post(data, { ...input, document: { ...document, originalNumber: "Other" } }),
    { status: 409 },
  );
});

test("a reversal cannot be duplicated, issued from a stale counter or replace the original", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-20") });
  const d = receivables([50000], []);
  const req = change(d, "cancel");
  for (const patch of [
    { confirmed: false },
    { format: "xml" },
    { document: { ...req.document, version: 0 } },
  ])
    assert.throws(() => post(d, { ...req, ...patch }));
  const cancelled = post(d, req);
  assert.equal(balance(cancelled).outstanding, 0);
  assert.deepEqual(cancelled.invoices, d.invoices);
  assert.deepEqual(cancelled.entries, d.entries);
  assert.throws(() => post(cancelled, req));
  assert.throws(() => post(post(d, change(d, "details")), req));
  const replace = change(d, "replace");
  assert.throws(() => post(d, { ...replace, reuse: false }));
  const linked = post(d, replace);
  const replacement = linked.invoices[1];
  assert.equal(replacement.replacementOf, d.invoices[0].id);
  assert.deepEqual(
    replacement.lines[0].sourceEntries,
    d.invoices[0].lines[0].sourceEntries,
  );
  const issued = issueReplacement(linked);
  assert.deepEqual(issued.entries, d.entries);
  assert.equal(issued.invoices[1].replacementOf, d.invoices[0].id);
  assert.ok(issued.invoices[1].issued);
  const deleted = post(linked, {
    action: "delete",
    id: replacement.id,
    version: 1,
  });
  assert.deepEqual(deleted.entries, d.entries);
  assert.equal(balance(deleted).cancelled, true);
});

test("a January address correction preserves the December receipt and exposes both years", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2027-01-12") });
  const paid = paidInvoice();
  const bankId = paid.transactions![0].id;
  const before = checkDecemberReceipt(paid, bankId);
  assert.equal(annualBalance(before, "0").balance, 9500);
  const corrected = post(paid, change(paid, "details"));
  const restored = parseWorkspaceBackup(JSON.parse(JSON.stringify(corrected)));
  assert.deepEqual(restored.invoices, paid.invoices);
  assert.deepEqual(balance(restored), balance(paid));
  assert.deepEqual(restored.ledger!.conversions, paid.ledger!.conversions);
  const [document] = restored.ledger!.adjustments!;
  assert.equal(document.previous, paid.invoices[0].issued!.buyer.addressLine1);
  assert.equal(document.date, "2027-01-12");
  const after = checkDecemberReceipt(restored, bankId);
  assert.deepEqual(after.pending, []);
  assert.equal(after.incomplete, false);
  assert.deepEqual(after.financialAdjustments, []);
  assert.equal(annualBalance(after, "0").balance, 9500);
  assert.deepEqual(after.years, [2027, 2026]);
  const next = taxOverview(finance(restored), "Q1", 2027);
  assert.equal(next.period, null);
  assert.equal(next.annual, null);
  assert.equal(next.income.totals, null);
});

test("address corrections cannot clear another review or hide a later cancellation", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-15") });
  const pending = allocate(receivables([50000], [59500]), 0, 59500);
  const remaining = taxOverview(finance(post(pending, change(pending, "details"))), "Q4");
  assert.equal(remaining.incomplete, true);
  assert.equal(remaining.pending.length, 1);
  assert.deepEqual(remaining.financialAdjustments, []);

  const paid = paidInvoice();
  const corrected = post(paid, change(paid, "details"));
  const report = checkDecemberReceipt(corrected, paid.transactions![0].id);
  assert.equal(annualBalance(report, "20").balance, 7500);
  const cancelled = post(corrected, change(corrected, "cancel"));
  const [address, cancellation] = cancelled.ledger!.adjustments!;
  assert.equal(cancellation.previous, address.address);
  const blocked = checkDecemberReceipt(cancelled, paid.transactions![0].id);
  assert.deepEqual(blocked.financialAdjustments, [cancellation]);
  assert.equal(annualBalance(blocked, "20").balance, null);
});

test("a refund reference alone cannot reduce the credit after a paid cancellation", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-14") });
  const paid = paidInvoice();
  const bankId = paid.transactions![0].id;
  const request = change(paid, "cancel");
  assert.throws(() => post(paid, { ...request, received: 0 }), { status: 409 });
  const cancelled = post(paid, request);
  assert.deepEqual(balance(cancelled), {
    received: 59500, outstanding: 0, cancelled: true, credit: 59500, paid: false,
  });
  assert.deepEqual(cancelled.transactions, paid.transactions);
  assert.deepEqual(cancelled.ledger!.matches, paid.ledger!.matches);
  assert.equal(annualBalance(checkDecemberReceipt(cancelled, bankId), "0").balance, null);

  // €595 received less €119 returned leaves €476 in the bank. The refund
  // classification has no link to the cancellation or the customer's credit.
  const imported = bankWrite(cancelled, {
    action: "import", expectedIndices: [0],
    rows: [{
      account: "Studio", date: "2026-12-17", currencyCode: "EUR", amountMinor: -11900,
      description: "Partial refund", externalId: "returned",
    }],
  }).backup;
  const refund = imported.transactions!.at(-1)!;
  const entry = {
    id: crypto.randomUUID(), bankId: refund.id, kind: "refund", status: "REGULAR",
    reference: request.document.number, amount: 11900, vatMinor: null, vatDate: null, confirmed: false,
  };
  const command = { action: "classify", bankId: refund.id, revision: imported.ledger!.revision, entry };
  assert.throws(() => bankWrite(imported, { ...command, entry: { ...entry, confirmed: true } }));
  const saved = bankWrite(imported, command).backup;
  const restored = parseWorkspaceBackup(JSON.parse(JSON.stringify(saved)));
  assert.equal(restored.transactions!.reduce((sum, row) => sum + row.amountMinor, 0), 47600);
  assert.deepEqual(balance(restored), balance(cancelled));
  const report = checkDecemberReceipt(restored, bankId);
  assert.deepEqual(report.pending.map((item) => [item.id, item.reasons]), [
    [refund.id, ["Check the tax treatment."]],
  ]);
  assert.equal(annualBalance(report, "0").balance, null);
});

test("a replacement issued next year does not consume the original customer credit", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-18") });
  const paid = paidInvoice();
  const linked = post(paid, change(paid, "replace"));
  assert.equal(balance(linked).credit, 59500);
  assert.equal(finance(linked).invoices.length, 1);
  t.mock.timers.setTime(new Date("2027-01-12").getTime());
  const issued = issueReplacement(linked);
  const restored = parseWorkspaceBackup(JSON.parse(JSON.stringify(issued)));
  const [original, replacement] = restored.invoices;
  assert.deepEqual(original, paid.invoices[0]);
  assert.equal(replacement.replacementOf, original.id);
  assert.equal(replacement.issued!.date, "2027-01-12");
  assert.equal(balance(restored).credit, 59500);
  const balances = invoiceBalances(restored.ledger);
  assert.equal(balances.balance(replacement.id, replacement.totalMinor!).outstanding, 59500);
  assert.deepEqual(restored.ledger!.allocations, paid.ledger!.allocations);
  const report = checkDecemberReceipt(restored, paid.transactions![0].id);
  assert.equal(annualBalance(report, "0").balance, null);
  assert.deepEqual(report.financialAdjustments, restored.ledger!.adjustments);
  assert.deepEqual(taxOverview(finance(restored), "Q1", 2027).income.fields, []);
});

test("v5 encrypted restore, correction, €357 unresolved credit and v7 round trip", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-20") });
  const data = receivables([50000], [35700]);
  const legacy: WorkspaceBackup = {
    ...data,
    version: 5,
    bankAccounts: undefined,
    transactions: data.transactions!.map(({ accountId, ...row }) => row),
  };
  const key = await importRecoveryKey(generateRecoveryKey());
  const meta = {
    workspaceId: "fixture",
    keyId: crypto.randomUUID(),
    revision: 1,
  };
  const bytes = new TextEncoder().encode("%PDF-1.6\nFictional receipt");
  const objectId = crypto.randomUUID(),
    id = crypto.randomUUID();
  const { body, ...params } = await sealFile(key, meta, objectId, bytes);
  legacy.ledger!.documents.push({
    ...(await inspect("sample.pdf", bytes)),
    ...params,
    id,
    objectId,
  });
  legacy.ledger!.expenses.push({
    ...newExpense("REGULAR", "2026-12-01", 1200),
    supplier: "Paper",
    documents: [id],
  });
  async function roundTrip(d: WorkspaceBackup, revision: number) {
    const snapshot = await encryptWorkspace(key, d, { ...meta, revision });
    const result = await unpack(
      JSON.stringify(bundle(snapshot, { [objectId]: encode(body) })),
      key,
    );
    assert.deepEqual(result.objects, { [objectId]: encode(bytes) });
    return result.backup;
  }
  const restored = await roundTrip(legacy, 1);
  const partial = allocate(restored, 0, 35700);
  const corrected = post(partial, change(partial, "details"));
  assert.deepEqual(balance(corrected), balance(partial));
  const reversed = post(corrected, change(corrected, "cancel"));
  assert.equal(balance(reversed).credit, 35700);
  assert.equal(balance(reversed).outstanding, 0);
  assert.deepEqual(reversed.ledger!.matches, partial.ledger!.matches);
  assert.throws(() => allocate(reversed, 0, 1));
  const copy = await roundTrip(reversed, 2);
  assert.deepEqual(copy, reversed);
  assert.deepEqual(copy.invoices, data.invoices);
  const fonts = Promise.all(
    ["DejaVuSans", "DejaVuSans-Bold"].map(
      async (n) =>
        new Uint8Array(await readFile("public/fonts/" + n + ".ttf")).buffer,
    ),
  );
  const i = copy.invoices[0] as DraftInvoice;
  assert.deepEqual(
    await renderInvoice(i, i.issued!, false, fonts),
    await renderInvoice(
      data.invoices[0] as DraftInvoice,
      data.invoices[0].issued!,
      false,
      fonts,
    ),
  );
  for (const a of [undefined, ...copy.ledger!.adjustments!]) {
    const pdf = await PDFDocument.load(
      await renderInvoice(i, i.issued!, false, fonts, a),
    );
    assert.ok(pdf.getTitle()?.includes(a?.number ?? i.issued!.number));
  }
  copy.ledger!.adjustments![0].originalNumber = "wrong";
  assert.throws(() => parseWorkspaceBackup(copy));
});
