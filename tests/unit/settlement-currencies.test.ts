/**
 * @file The statement can settle an invoice in any supported currency pair.
 * Only EUR credits can reach 2026 tax totals. See docs/accounting.md.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { summary } from "../../src/lib/accounting";
import { currencyCodes, type CurrencyCode } from "../../src/lib/billing";
import type { Valuation } from "../../src/lib/exchange";
import { bankBalances, invoiceBalances } from "../../src/lib/ledger";
import { finance } from "../../src/lib/ledger-validation";
import { reviewSettlement, saleReview } from "../../src/lib/sale-review";
import { taxOverview } from "../../src/lib/tax-overview";
import { bankWrite } from "../../src/lib/vault/bank";
import { parseWorkspaceBackup, type WorkspaceBackup } from "../../src/lib/workspace-backup";
import { foreignCredit, previouslyConfirmedCredit } from "../fixtures/foreign-credit";
import { exampleBackup } from "../fixtures/workspace-backup";

const paid = "2026-12-10";
const separate = "Payment matched. Freiberio can’t include this currency combination in tax totals. Report the sale separately.";

/** Independent minor-unit expectations for the currencies in the matrix. */
function scale(currency: CurrencyCode) {
  if (currency === "JPY") return 1;
  return ["KWD", "BHD", "OMR", "TND"].includes(currency) ? 1000 : 100;
}

/** One external invoice for 119 whole units at a fictional 2:1 exchange rate. */
function settle(from: CurrencyCode, to: CurrencyCode) {
  const { backup } = bankWrite(exampleBackup(), {
    action: "import",
    rows: [{
      account: "Studio", date: paid, description: "Example credit",
      currencyCode: to, amountMinor: (from === to ? 119 : 238) * scale(to),
      externalId: "example",
    }],
    expectedIndices: [0],
  });
  return bankWrite(backup, {
    action: "receipt", revision: backup.ledger!.revision, bankId: backup.transactions![0].id,
    external: {
      number: "EXT-101", client: "Example", date: "2026-12-02", serviceDate: "2026-12-01",
      kind: "standard", status: "REGULAR", currency: from,
      total: 119 * scale(from), vatMinor: 19 * scale(from),
    },
    date: paid, conversionDate: paid, source: "Example statement",
    rate: from === to ? "1" : "2", fee: 0, feeCurrency: to, valuations: [],
  }).backup;
}

/** Supply both rates even for unsupported foreign invoices to rule out a missing rate. */
function review(data: WorkspaceBackup) {
  const { invoices: [invoice], rows: [row], ledger } = finance(data);
  const [sale] = ledger.conversions;
  const payment = ledger.payments.find((entry) => entry.id === sale.paymentId)!;
  const entered: Valuation[] = invoice.currency === "EUR" ? [] :
    (["income", "vat"] as const).map((purpose) => ({
      currency: invoice.currency, purpose, date: paid, source: "Example quote",
      direction: "eurPerUnit", rate: "2",
    }));
  const settlement = reviewSettlement(row, invoice, sale, {
    date: payment.date, conversionDate: sale.date, source: sale.source,
  });
  return saleReview(ledger, payment, settlement, {}, {
    selectedDate: sale.vatDate, entered, oneOff: false, reviewed: invoice.currency !== "EUR",
  });
}

test("every invoice currency can post into EUR while every foreign balance stays in review", () => {
  for (const from of currencyCodes) {
    for (const to of currencyCodes) {
      const pair = from + " → " + to;
      const linked = settle(from, to);
      const { ledger, invoices: [invoice], rows: [row] } = finance(linked);
      assert.equal(invoiceBalances(ledger).balance(invoice.id, invoice.total).paid, true, pair);
      assert.equal(bankBalances(ledger).get(row.id), row.amountMinor, pair);
      const decision = review(linked);
      const command = decision.command(true, true);
      assert.equal(decision.eligible, to === "EUR", pair);
      if (to === "EUR") {
        const done = bankWrite(linked, command).backup;
        assert.deepEqual(parseWorkspaceBackup(JSON.parse(JSON.stringify(done))), done, pair);
        assert.equal(done.ledger!.conversions[0].rule, "DE-2026.5", pair);
        const report = summary(finance(done), "");
        assert.deepEqual(report.pending, [], pair);
        const net = from === "EUR" ? 10000 : 20000;
        const vat = from === "EUR" ? 1900 : 3800;
        const amounts = Object.fromEntries(report.fields.map((field) =>
          [field.form + " " + field.field, field.amount]));
        assert.deepEqual(amounts, {
          "EÜR 112": net, "EÜR 140": vat, "UStVA 81": net, "USt 2 A 177": net,
        }, pair);
        continue;
      }
      // A caller can supply a plausible date and all acknowledgements by
      // hand. The command must check the actual invoice and statement.
      assert.throws(() => bankWrite(linked, {
        ...command, vatDate: paid, fxReviewed: true,
      }), { message: separate }, pair);
      assert.equal(decision.preview.reason, separate, pair);
      const report = summary(finance(linked), "");
      assert.deepEqual(report.fields, [], pair);
      assert.deepEqual(report.pending.map((item) => [item.id, item.reasons]), [[row.id, [separate]]], pair);
    }
  }
});

test("a new foreign receipt cannot claim a confirmation under an earlier release", () => {
  const linked = settle("USD", "EUR");
  const done = bankWrite(linked, review(linked).command(true, true)).backup;
  const [sale] = done.ledger!.conversions;
  for (const rule of ["DE-2026.2", "DE-2026.3", "DE-2026.4"]) {
    sale.rule = rule;
    assert.throws(() => parseWorkspaceBackup(done), /Check payment amounts/);
  }
  delete sale.rule;
  assert.throws(() => parseWorkspaceBackup(done), /Check payment amounts/);
});

test("an issued €119 sale credited as $130.90 stays paid and outside every tax worksheet", () => {
  const linked = foreignCredit();
  const decision = review(linked);
  assert.equal(decision.eligible, false);
  assert.equal(decision.preview.reason, separate);
  const original = structuredClone(linked);
  assert.throws(() => bankWrite(linked, decision.command(true, true)));
  assert.deepEqual(linked, original);
  const draft = bankWrite(linked, decision.command(false)).backup;
  assert.equal(draft.ledger!.conversions[0].vatDate, null);
  assert.deepEqual(draft.ledger!.matches, linked.ledger!.matches);
  assert.deepEqual(draft.invoices, linked.invoices);
  for (const rule of ["DE-2026.4", "DE-2026.5"]) {
    const forged = structuredClone(draft);
    forged.ledger!.cashVatAcknowledged = true;
    Object.assign(forged.ledger!.conversions[0], { confirmed: true, rule, vatDate: paid });
    assert.throws(() => parseWorkspaceBackup(forged), /Check payment amounts/);
  }
  const mismatch = structuredClone(draft);
  mismatch.transactions![0].amountMinor++;
  assert.throws(() => parseWorkspaceBackup(mismatch), /Check payment amounts/);
});

test("older confirmations survive restore, reversal and undo without re-entering totals", () => {
  for (const rule of [undefined, "DE-2026.2", "DE-2026.3"]) {
    const saved = previouslyConfirmedCredit();
    const [sale] = saved.ledger!.conversions;
    if (rule) sale.rule = rule;
    else delete sale.rule;
    const restored = parseWorkspaceBackup(JSON.parse(JSON.stringify(saved)));
    assert.deepEqual(restored, saved);
    const row = saved.transactions![0];
    const reversed = bankWrite(restored, {
      action: "reverse", bankId: row.id, revision: restored.ledger!.revision,
    });
    assert.deepEqual(reversed.backup.invoices, saved.invoices);
    assert.deepEqual(reversed.backup.ledger!.matches, []);
    assert.deepEqual(summary(finance(reversed.backup), "").toClassify, [row]);
    const undone = bankWrite(reversed.backup, reversed.result.undo).backup;
    for (const data of [restored, undone]) {
      assert.deepEqual(data.ledger!.conversions, [sale]);
      assert.equal(review(data).preserved, false);
      const report = summary(finance(data), "Q4");
      assert.deepEqual(report.fields, []);
      assert.deepEqual(report.pending.map((item) => [item.id, item.reasons]), [[row.id, [separate]]]);
      assert.equal(taxOverview(finance(data), "Q4", 2026).incomplete, true);
    }
  }
});

test("resolving an unknown fee still leaves the foreign balance for separate reporting", () => {
  const linked = settle("EUR", "GBP");
  const [sale] = linked.ledger!.conversions;
  sale.fee = null;
  sale.rateMethod = "net";
  const pending = parseWorkspaceBackup(linked);
  const correction = {
    fee: 0, feeCurrency: "GBP", rate: "2", rateMethod: "calculated", source: sale.source,
  };
  const draft = review(pending).command(false);
  assert.throws(() => bankWrite(pending, {
    ...draft, correction, confirmed: true, acknowledgeCashVat: true, vatDate: paid,
  }), { message: separate });
  const corrected = bankWrite(pending, { ...draft, correction }).backup;
  assert.equal(corrected.ledger!.conversions[0].fee, 0);
  assert.deepEqual(corrected.ledger!.payments, pending.ledger!.payments);
  assert.deepEqual(corrected.ledger!.matches, pending.ledger!.matches);
  assert.equal(review(corrected).eligible, false);
  assert.deepEqual(summary(finance(corrected), "").pending[0].reasons, [separate]);
});

test("a fee on a USD credit has its own currency, evidence and reversal", () => {
  for (const currency of ["EUR", "USD"] as const) {
    const data = foreignCredit(currency);
    const [fee] = data.ledger!.expenses;
    assert.equal(fee.total, currency === "EUR" ? 100 : 110);
    const confirm = { action: "confirm", revision: data.ledger!.revision, ids: [fee.id] };
    if (currency === "USD") assert.throws(() => bankWrite(data, confirm));
    const saved = currency === "EUR" ? bankWrite(data, confirm).backup : data;
    const report = summary(finance(saved), "");
    assert.deepEqual(report.fields.map((field) => [field.form, field.field, field.amount]),
      currency === "EUR" ? [["EÜR", 183, 100]] : []);
    assert.deepEqual(report.pending.find((item) => item.kind === "bank")?.reasons, [separate]);
    const reversed = bankWrite(saved, {
      action: "reverse", bankId: data.transactions![0].id, revision: saved.ledger!.revision,
    }).backup;
    assert.deepEqual(reversed.ledger!.expenses, []);
    assert.deepEqual(summary(finance(reversed), "").fields, []);
  }
});
