/**
 * @file Follow full foreign receipts through tax review, fee evidence and
 * workspace backup validation. See docs/accounting.md#settlement-currencies-in-2026.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { summary } from "../../src/lib/accounting";
import { currencyCodes } from "../../src/lib/billing";
import { type Rates, type Valuation } from "../../src/lib/exchange";
import { finance } from "../../src/lib/ledger-validation";
import { reviewSettlement, saleReview } from "../../src/lib/sale-review";
import { taxOverview } from "../../src/lib/tax-overview";
import { bankWrite } from "../../src/lib/vault/bank";
import { parseWorkspaceBackup, type WorkspaceBackup } from "../../src/lib/workspace-backup";
import { convertedReceipt } from "../fixtures/converted-receipt";

const receipt = "2026-12-10";
const service = "2026-12-01";

/** The fixture contains one sale plus the optional fee payment. */
function review(
  data: WorkspaceBackup, rates: Rates, entered: Valuation[] = [],
  { reviewed = true, oneOff = false } = {},
) {
  const { invoices: [invoice], rows: [row], ledger } = finance(data);
  const [sale] = ledger.conversions;
  const payment = ledger.payments.find((entry) => entry.id === sale.paymentId)!;
  const settlement = reviewSettlement(row, invoice, sale, {
    date: payment.date, conversionDate: sale.date, source: sale.source,
  });
  return saleReview(ledger, payment, settlement, rates, {
    selectedDate: sale.vatDate, entered, oneOff, reviewed,
  });
}

function confirmFee(data: WorkspaceBackup) {
  return bankWrite(data, {
    action: "confirm", ids: [data.ledger!.expenses[0].id], revision: data.ledger!.revision,
  }).backup;
}

test("all foreign currencies require independent VAT evidence before confirmation", () => {
  for (const currency of currencyCodes) {
    if (currency === "EUR") continue;
    const manual = ["KWD", "BHD", "OMR", "TND"].includes(currency);
    const credit = currency === "JPY" ? 10000000 : manual ? 10000 : 100000;
    const matched = convertedReceipt(currency, "1", credit);
    const missing = review(matched, {});
    assert.equal(missing.eligible, false, currency);
    assert.deepEqual(missing.suggestions.map((v) => v.purpose), ["income"]);
    assert.throws(() => bankWrite(matched, missing.command(true)));
    // Include a spurious quote for each manual currency. Even if a response
    // contains it, that must not silently replace documented evidence.
    const rates = { ["2026-12-" + currency]: "1.25" };
    const suggested = review(matched, rates);
    assert.equal(suggested.eligible, !manual, currency);
    assert.deepEqual(suggested.command(false).valuations, []);
    if (!manual) {
      assert.deepEqual(suggested.suggestions.map((v) => [v.purpose, v.currency, v.rate]), [
        ["vat", currency, "1.25"], ["income", currency, "1"],
      ]);
    }
    const vat: Valuation = {
      currency, purpose: "vat", direction: "unitsPerEur", rate: "2",
      source: "Documented quotation", date: service,
    };
    const wrongDay = review(matched, rates, [{ ...vat, date: receipt }]);
    assert.equal(wrongDay.eligible, !manual, currency);
    if (manual) assert.throws(() => bankWrite(matched, wrongDay.command(true)));
    const decision = review(matched, rates, [vat]);
    assert.equal(decision.eligible, true, currency);
    const saved = bankWrite(matched, decision.command(true)).backup;
    assert.deepEqual(saved.ledger!.conversions[0].valuations.find((v) => v.purpose === "vat"), vat);
    const report = summary(finance(saved), "");
    assert.equal(report.fields.find((field) => field.field === 45)?.amount, credit / 2);
    assert.equal(report.fields.find((field) => field.field === 103)?.amount, credit);
  }
});

test("USD, JPY and KWD fees reconcile to the cent, with reversal and independent evidence", () => {
  for (const [currency, rate, credit, fee, unit, cost, vatRate, base] of [
    ["USD", "0.9", 89550, 500, "USD", 450, "1.25", 80000],
    ["USD", "0.9", 89550, 450, "EUR", 450, "1.25", 80000],
    ["JPY", "0.006", 59999, 1, "JPY", 1, "200", 50000],
    ["KWD", "3.1", 30617, 1234, "KWD", 383, "0.32", 31250],
  ] as const) {
    const matched = convertedReceipt(currency, rate, credit, { fee, unit });
    const unsupported = structuredClone(matched);
    delete unsupported.transactions![0].fee;
    assert.throws(() => confirmFee(unsupported));
    const withFee = confirmFee(matched);
    assert.deepEqual(summary(finance(withFee), "").fields.map((f) => [f.field, f.amount]), [[183, cost]]);
    const vat: Valuation = {
      currency, date: service, purpose: "vat", source: "Example VAT evidence",
      direction: "unitsPerEur", rate: vatRate,
    };
    const decision = review(withFee, {}, [vat]);
    const confirmed = bankWrite(withFee, decision.command(true)).backup;
    const restored = parseWorkspaceBackup(JSON.parse(JSON.stringify(confirmed)));
    assert.deepEqual(restored, confirmed);
    const totals = taxOverview(finance(restored), "Q4");
    assert.equal(totals.income.totals?.profit, credit);
    assert.equal(totals.period?.fields.find((field) => field.field === 45)?.amount, base);
    assert.deepEqual(totals.pending, []);
    if (unit !== "EUR") {
      const wrongRelease = structuredClone(restored);
      wrongRelease.ledger!.expenses[0].rule = "DE-2026.4";
      assert.throws(() => parseWorkspaceBackup(wrongRelease));
    }
    const reversed = bankWrite(restored, {
      action: "reverse", bankId: restored.transactions![0].id, revision: restored.ledger!.revision,
    });
    assert.deepEqual(reversed.backup.ledger!.expenses, []);
    assert.deepEqual(summary(finance(reversed.backup), "").fields, []);
    const undone = bankWrite(reversed.backup, reversed.result.undo).backup;
    assert.deepEqual(summary(finance(undone), ""), summary(finance(restored), ""));
  }
});

test("a daily quote cannot use a matching but unrelated date or a fabricated foreign fee", () => {
  const data = convertedReceipt("BHD", "2.5", 25000, { fee: 1 });
  // BHD 0.001 rounds away in this exchange. Keep the charge for review
  // instead of inventing a one-cent deduction or using a second rate.
  assert.throws(() => confirmFee(data));
  const decision = review(data, {}, [{
    purpose: "vat", currency: "BHD", date: service, rate: "0.4",
    direction: "unitsPerEur", source: "Daily quote",
  }]);
  assert.equal(decision.eligible, true);
  const command = decision.command(true);
  const vatDate = "2026-12-03";
  assert.throws(() => bankWrite(data, {
    ...command, vatDate,
    valuations: command.valuations.map((v) => v.purpose === "vat" ? { ...v, date: vatDate } : v),
  }));
  const saved = bankWrite(data, command).backup;
  const report = summary(finance(saved), "");
  assert.equal(report.fields.find((f) => f.field === 183), undefined);
  assert.deepEqual(report.pending.map((item) => item.id), [data.ledger!.expenses[0].id]);
});

test("a later USD conversion needs a receipt-day quote and keeps gains and losses out of VAT", () => {
  const linked = convertedReceipt("USD", "0.9", 90000, { converted: "2026-12-14" });
  const rates = { "2026-12-USD": "1.25", "2026-12-GBP": "0.8" };
  const withoutIncome = review(linked, rates);
  assert.deepEqual(withoutIncome.suggestions.map((v) => v.purpose), ["vat"]);
  assert.equal(withoutIncome.eligible, false);
  for (const [rate, value, difference, line] of [
    ["0.88", 88000, 2000, 16], ["0.93", 93000, 3000, 61],
  ] as const) {
    const quote: Valuation = {
      currency: "USD", date: receipt, purpose: "income", source: "Receipt evidence",
      direction: "eurPerUnit", rate,
    };
    const unreviewed = review(linked, rates, [quote], { reviewed: false });
    assert.equal(unreviewed.eligible, false);
    assert.throws(() => bankWrite(linked, unreviewed.command(true)));
    for (const wrong of [{ date: "2026-12-14" }, { currency: "GBP" }, { source: "" }] as const) {
      const decision = review(linked, rates, [{ ...quote, ...wrong }]);
      assert.equal(decision.eligible, false);
      assert.throws(() => bankWrite(linked, decision.command(true)));
    }
    const decision = review(linked, rates, [quote]);
    const saved = bankWrite(linked, decision.command(true)).backup;
    const fields = summary(finance(saved), "").fields;
    const income = fields.filter((f) => f.form === "EÜR");
    const movements = income.flatMap((f) => f.contributions.map((c) => [f.line, c.date, c.amount]));
    assert.deepEqual(movements, [[16, receipt, value], [line, "2026-12-14", difference]]);
    assert.equal(fields.find((f) => f.field === 45)?.amount, 80000);
    assert.equal(fields.find((f) => f.field === 205)?.amount, 80000);
  }
});

test("year-end checks apply to non-sterling sales and conversion charges separately", () => {
  const data = convertedReceipt("CHF", "1.1", 109890, { fee: 100, paid: "2026-12-22" });
  const rates = { "2026-12-CHF": "0.9" };
  assert.throws(() => bankWrite(data, review(data, rates).command(true)));
  const checked = review(data, rates, [], { oneOff: true });
  const saved = bankWrite(data, checked.command(true)).backup;
  assert.equal(saved.ledger!.conversions[0].oneOff, true);
  assert.throws(() => confirmFee(saved));
  assert.equal(summary(finance(saved), "").pending[0].kind, "expense");
});
