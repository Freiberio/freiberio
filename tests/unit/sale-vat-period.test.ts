/**
 * @file Follow DE-2026.5 sales from receipt or service through the VAT
 * worksheets. Restore DE-2026.2 decisions without changing historical facts.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { classificationReview } from "../../src/lib/bank-workflow";
import type { Valuation } from "../../src/lib/exchange";
import type { Classification } from "../../src/lib/ledger";
import { finance } from "../../src/lib/ledger-validation";
import { reviewSettlement, saleReview } from "../../src/lib/sale-review";
import { taxOverview } from "../../src/lib/tax-overview";
import { bankWrite } from "../../src/lib/vault/bank";
import { writeData } from "../../src/lib/vault/data";
import {
  parseWorkspaceBackup,
  type WorkspaceBackup,
} from "../../src/lib/workspace-backup";
import { allocate, receivables } from "../fixtures/receivables";
import { exampleBackup } from "../fixtures/workspace-backup";

const receipt = "2026-12-10";
const decemberSale = () => allocate(receivables([10000], [11900]), 0, 11900);

/** Each example has one payment and one invoice, including externally issued sales. */
function review(
  workspace: WorkspaceBackup,
  selectedDate: string | null,
  entered: Valuation[] = [],
) {
  const { ledger, invoices, rows } = finance(workspace);
  const [payment] = ledger.payments;
  const [sale] = ledger.conversions;
  const settlement = reviewSettlement(rows[0], invoices[0], sale, {
    date: payment.date,
    conversionDate: sale.date,
    source: sale.source,
  });
  return saleReview(
    ledger,
    payment,
    settlement,
    {},
    {
      selectedDate,
      entered,
      oneOff: false,
      reviewed: entered.length > 0,
    },
  );
}

/** Read the stored decision back through the same graph validation as a restored backup. */
function confirm(workspace: WorkspaceBackup, day: string | null) {
  const decision = review(workspace, day);
  assert.equal(decision.eligible, true);
  const { backup } = bankWrite(workspace, decision.command(true, true));
  return parseWorkspaceBackup(JSON.parse(JSON.stringify(backup)));
}

function standardBase(workspace: WorkspaceBackup, period: string) {
  const report = taxOverview(finance(workspace), period, 2026);
  return report.period?.fields.find((field) => field.field === 81)?.amount ?? 0;
}

test("a manual Q1 choice cannot move a December receipt, even via the local command", () => {
  const linked = decemberSale();
  const decision = review(linked, "2026-01-01");
  assert.equal(decision.vatDate, receipt);
  assert.throws(() => bankWrite(linked, decision.command(true)), /Istversteuerung/);
  const draft = bankWrite(linked, decision.command(false, true)).backup;
  assert.equal(draft.ledger!.cashVatAcknowledged, undefined);
  for (const vatDate of ["2026-01-01", "2026-12-01", null]) {
    assert.throws(() => bankWrite(linked, {
      ...decision.command(true, true), vatDate,
    }), /Check payment amounts/);
  }
  const saved = confirm(linked, null);
  const [sale] = saved.ledger!.conversions;
  assert.equal(sale.vatDate, receipt);
  assert.equal(sale.rule, "DE-2026.5");
  assert.equal(saved.ledger!.cashVatAcknowledged, true);
  assert.equal(standardBase(saved, "Q1"), 0);
  assert.equal(standardBase(saved, "Q4"), 10000);
  const report = taxOverview(finance(saved), "Q4");
  assert.equal(report.period?.totals?.sales, 1900);
  assert.equal(report.period?.collected, 1900);
  assert.equal(report.incomplete, false);
  assert.deepEqual(report.period?.fields[0].contributions.map(({ id, date, amount }) =>
    [id, date, amount]), [[linked.transactions![0].id, receipt, 10000]]);
  assert.equal(report.annual?.fields.find((field) => field.field === 177)?.amount, 10000);
  assert.deepEqual(report.income.fields.map(({ field, date, amount }) => [field, date, amount]),
    [[112, receipt, 10000], [140, receipt, 1900]]);
});

test("undoing the first confirmation restores the previous acknowledgement state", () => {
  const linked = decemberSale();
  const saved = bankWrite(linked, review(linked, null).command(true, true));
  assert.equal(saved.backup.ledger!.cashVatAcknowledged, true);
  const undone = bankWrite(saved.backup, saved.result.undo).backup;
  assert.equal(undone.ledger!.cashVatAcknowledged, undefined);
  assert.deepEqual(undone.ledger!.conversions, linked.ledger!.conversions);
  assert.throws(() => bankWrite(undone, review(undone, null).command(true)), /Istversteuerung/);
});

test("one acknowledgement covers later payments and an unpaid balance does not block VAT", () => {
  const invoices = receivables([10000], []);
  assert.equal(taxOverview(finance(invoices), "Q4").incomplete, false);
  const first = confirm(allocate(receivables([10000], [5950]), 0, 5950), null);
  const report = taxOverview(finance(first), "Q4");
  assert.equal(report.period?.totals?.sales, 950);
  assert.equal(report.incomplete, false);
  assert.equal(report.invoiceChecks, 0);
  const sale = first.ledger!.conversions[0];
  const reopened = bankWrite(first, {
    action: "reopen", kind: "sale", id: sale.id, revision: first.ledger!.revision,
  }).backup;
  assert.ok(bankWrite(reopened, review(reopened, null).command(true)).backup.ledger!.cashVatAcknowledged);
});

/**
 * Simulate the saved facts independently of whether a future editor still
 * lets a user submit the Q1 choice. The review history holds the prior state.
 */
function restoreEarlySale(omitRule = false) {
  const saved = confirm(decemberSale(), null);
  const [sale] = saved.ledger!.conversions;
  sale.vatDate = "2026-01-01";
  delete saved.ledger!.cashVatAcknowledged;
  if (omitRule) delete sale.rule;
  else sale.rule = "DE-2026.2";
  return parseWorkspaceBackup(JSON.parse(JSON.stringify(saved)));
}

test("a compatible historical month survives unchanged without weakening new confirmations", () => {
  const saved = restoreEarlySale();
  const sale = saved.ledger!.conversions[0];
  sale.vatDate = "2026-12-01";
  const restored = parseWorkspaceBackup(saved);
  assert.equal(standardBase(restored, "Q4"), 10000);
  assert.equal(taxOverview(finance(restored), "Q4").incomplete, false);
  assert.equal(review(restored, sale.vatDate).preserved, true);
  assert.deepEqual(restored.ledger, saved.ledger);
  saved.ledger!.cashVatAcknowledged = true;
  for (const rule of ["DE-2026.3", "DE-2026.4", "DE-2026.5"]) {
    sale.rule = rule;
    assert.throws(() => parseWorkspaceBackup(saved), /Check payment amounts/);
  }
});

test("reopening and correcting the period preserves settlement and archives the old decision", () => {
  const saved = restoreEarlySale();
  const ledger = saved.ledger!;
  const [sale] = ledger.conversions;
  const prior = taxOverview(finance(saved), "Q1");
  assert.equal(prior.incomplete, true);
  assert.equal(prior.pending[0].reasons[0], "Review the VAT date against the original payment date.");
  assert.equal(standardBase(saved, "Q1"), 0);
  const proposed = review(saved, sale.vatDate);
  assert.equal(proposed.changed, false);
  assert.equal(proposed.preserved, false);
  assert.equal(proposed.vatDate, receipt);
  const directCorrection = bankWrite(saved, proposed.command(true, true)).backup;
  assert.equal(standardBase(directCorrection, "Q4"), 10000);
  assert.equal(JSON.parse(directCorrection.ledger!.history.at(-1)!.before).conversion.vatDate, sale.vatDate);
  const opened = bankWrite(saved, {
    action: "reopen",
    kind: "sale",
    id: sale.id,
    revision: ledger.revision,
  }).backup;
  assert.equal(taxOverview(finance(opened), "Q1").incomplete, true);
  assert.equal(standardBase(opened, "Q1"), 0);
  assert.equal(opened.ledger!.conversions[0].vatDate, "2026-01-01");
  const history = opened.ledger!.history.at(-1)!;
  assert.equal(history.action, "reopen");
  assert.deepEqual(JSON.parse(history.before), sale);

  const corrected = confirm(opened, "2026-12-01");
  assert.deepEqual(corrected.ledger!.matches, ledger.matches);
  assert.deepEqual(corrected.ledger!.payments, ledger.payments);
  assert.deepEqual(corrected.ledger!.allocations, ledger.allocations);
  assert.equal(standardBase(corrected, "Q1"), 0);
  assert.equal(standardBase(corrected, "Q4"), 10000);
  assert.equal(taxOverview(finance(corrected), "Q4").incomplete, false);
});

test("an unsupported VAT year permits a draft but both preview and ledger reject confirmation", () => {
  const linked = decemberSale();
  const day = "2027-01-11";
  const { ledger, invoices, rows } = finance(linked);
  const [payment] = ledger.payments;
  const [sale] = ledger.conversions;
  const decision = saleReview(ledger, payment,
    reviewSettlement(rows[0], invoices[0], sale, {date: day, conversionDate: day, source: sale.source}),
    {}, { selectedDate: null, entered: [], oneOff: false, reviewed: false });
  assert.equal(decision.eligible, false);
  assert.equal(decision.preview.reason, "No verified rules for this tax year.");
  assert.throws(() => bankWrite(linked, decision.command(true, true)), /No verified rules/);
  const draft = bankWrite(linked, decision.command(false)).backup;
  const report = taxOverview(finance(draft), "Q4");
  assert.equal(draft.ledger!.conversions[0].vatDate, day);
  assert.equal(report.incomplete, true);
  assert.deepEqual(report.pending[0].years, [2027, 2026]);
  assert.deepEqual(report.period?.fields, []);
  assert.deepEqual(report.income.fields, []);
  assert.deepEqual(report.annual?.fields, []);
});

/** A single bank credit with no issued invoice or other review affecting the totals. */
function statement() {
  return bankWrite(exampleBackup(), {
    action: "import",
    expectedIndices: [0],
    rows: [
      {
        account: "Studio",
        date: receipt,
        description: "Service",
        currencyCode: "EUR",
        amountMinor: 11900,
        externalId: "A",
      },
    ],
  }).backup;
}

/** The bank receives €119 on 10 December. A foreign receipt can predate conversion. */
function externalPayment(kind: "standard" | "eu", currency: "EUR" | "GBP", received = receipt) {
  const imported = statement();
  const total = currency === "EUR" ? 11900 : 10000;
  return bankWrite(imported, {
    action: "receipt",
    bankId: imported.transactions![0].id,
    revision: imported.ledger!.revision,
    date: received,
    conversionDate: receipt,
    source: "Studio",
    rate: currency === "EUR" ? "1" : "1.19",
    fee: 0,
    feeCurrency: "EUR",
    valuations: [],
    external: {
      number: "EXT-09",
      client: "Example",
      date: "2026-09-30",
      serviceDate: "2026-09-30",
      currency,
      total,
      kind,
      status: "REGULAR",
      vatMinor: kind === "eu" ? null : currency === "EUR" ? 1900 : 1597,
    },
  }).backup;
}

test("a September domestic service paid in December goes to Q4", () => {
  const paid = confirm(externalPayment("standard", "EUR"), "2026-09-30");
  assert.equal(paid.ledger!.conversions[0].vatDate, receipt);
  assert.equal(standardBase(paid, "Q3"), 0);
  assert.equal(standardBase(paid, "Q4"), 10000);
});

test("a GBP receipt in September stays in Q3 after conversion to EUR in December", () => {
  const received = "2026-09-30";
  const linked = externalPayment("standard", "GBP", received);
  const quoted = (month: string) => review(linked, receipt,
    (["income", "vat"] as const).map((purpose) => ({
      purpose, date: purpose === "vat" ? month : received,
      currency: "GBP", source: "Example", direction: "eurPerUnit", rate: "1.19",
    })));
  assert.match(quoted(receipt).preview.reason ?? "", /VAT rate and source/);
  const proposed = quoted(received);
  assert.equal(proposed.vatDate, received);
  assert.equal(proposed.eligible, true);
  const saved = bankWrite(linked, proposed.command(true, true)).backup;
  assert.equal(saved.ledger!.payments[0].date, received);
  assert.equal(saved.ledger!.conversions[0].date, receipt);
  assert.equal(saved.ledger!.conversions[0].vatDate, received);
  assert.equal(saved.transactions![0].date, receipt);
  assert.equal(standardBase(saved, "Q3"), 10000);
  assert.equal(standardBase(saved, "Q4"), 0);
  assert.equal(taxOverview(finance(saved), "Q3").period?.collected, 1900);
});

test("EU B2B services keep September even when paid in December in EUR or GBP", () => {
  const euro = externalPayment("eu", "EUR");
  const later = confirm(euro, receipt);
  assert.equal(later.ledger!.cashVatAcknowledged, undefined);
  assert.throws(() => bankWrite(euro, {...review(euro, receipt).command(true), vatDate: receipt}),
    /Check payment amounts/);
  const base = (workspace: WorkspaceBackup, period: string) =>
    taxOverview(finance(workspace), period).period?.fields.find(
      (field) => field.field === 21,
    )?.amount;
  assert.equal(base(later, "Q3"), 11900);
  assert.equal(base(later, "Q4"), undefined);

  // A receipt-month valuation cannot replace a service-month quote.
  const sterling = externalPayment("eu", "GBP");
  const valued = (vatDate: string) =>
    review(
      sterling,
      vatDate,
      (["income", "vat"] as const).map((purpose) => ({
        purpose,
        date: purpose === "vat" ? vatDate : receipt,
        currency: "GBP",
        source: "Example",
        direction: "eurPerUnit",
        rate: "1.19",
      })),
    );
  const refused = valued(receipt);
  assert.equal(refused.vatDate, "2026-09-30");
  assert.match(refused.preview.reason ?? "", /VAT rate and source/);
  assert.throws(
    () => bankWrite(sterling, refused.command(true)),
    /Check payment amounts/,
  );
  const proposed = valued("2026-09-30");
  assert.ok(proposed.eligible);
  const service = bankWrite(sterling, proposed.command(true)).backup;
  assert.equal(base(service, "Q3"), 11900);
  assert.equal(base(service, "Q4"), undefined);
});

test("direct income follows the original receipt and EU services need a service date", () => {
  const imported = statement();
  const {
    ledger,
    rows: [row],
  } = finance(imported);
  const entry: Classification = {
    id: crypto.randomUUID(),
    bankId: row.id,
    kind: "standard",
    status: "REGULAR",
    reference: "Service",
    amount: 11900,
    vatMinor: 1900,
    vatDate: null,
    confirmed: false,
  };
  const draft = classificationReview(row, ledger, entry, entry, {
    incomeDay: "2026-03-01",
    needsType: false,
    validAmount: true,
  });
  assert.equal(draft.preview?.reason, null);
  assert.equal(draft.entry.vatDate, receipt);
  const request = {
    action: "classify", bankId: row.id, revision: ledger.revision,
    entry: { ...draft.entry, confirmed: true },
  };
  assert.throws(() => bankWrite(imported, request), /Istversteuerung/);
  const acknowledged = { ...request, acknowledgeCashVat: true };
  const saved = bankWrite(imported, acknowledged).backup;
  assert.equal(standardBase(saved, "Q1"), 0);
  assert.equal(standardBase(saved, "Q4"), 10000);
  const corrected = { ...request.entry, vatDate: "2026-03-11" };
  const oldEntry = { ...corrected, rule: "DE-2026.2" };
  const legacy = parseWorkspaceBackup({
    ...saved, ledger: { ...saved.ledger, classifications: [oldEntry], cashVatAcknowledged: undefined },
  });
  const held = taxOverview(finance(legacy), "Q1");
  assert.equal(held.incomplete, true);
  assert.equal(standardBase(legacy, "Q1"), 0);
  assert.equal(standardBase(legacy, "Q4"), 0);
  const correction = classificationReview(row, ledger, oldEntry, oldEntry, {
    incomeDay: corrected.vatDate, needsType: false, validAmount: true,
  });
  assert.equal(correction.preserved, false);
  assert.equal(correction.edited, false);
  assert.equal(correction.entry.vatDate, receipt);
  assert.throws(() => bankWrite(imported, { ...acknowledged, entry: corrected }), /Check payment amounts/);
  const earlier = bankWrite(imported, { ...acknowledged,
    entry: { ...corrected, receivedOn: corrected.vatDate } }).backup;
  assert.equal(standardBase(earlier, "Q1"), 10000);
  assert.equal(taxOverview(finance(earlier), "Q1").period?.collected, 1900);
  assert.deepEqual(earlier.transactions, imported.transactions);
  const eu = { ...corrected, kind: "eu", vatMinor: null };
  assert.throws(() => bankWrite(imported, { ...request, entry: eu }), /Check payment amounts/);
  const service = bankWrite(imported, { ...request, entry: { ...eu, serviceDate: eu.vatDate } }).backup;
  const report = taxOverview(finance(service), "Q1");
  assert.equal(report.period?.fields.find((field) => field.field === 21)?.amount, 11900);
  assert.equal(report.income.fields[0].date, receipt);
});

test("a dated frequency change never posts an old quarter marker as January", () => {
  // Early sales confirmations omitted the rule ID. They still resolve to DE-2026.2.
  const legacy = restoreEarlySale(true);
  const changed = writeData(legacy, "/api/business-profile", {
    section: "tax",
    effectiveFrom: "2026-01-01",
    fields: {
      vatStatus: "REGULAR",
      vatFrequency: "MONTHLY",
      taxNumber: "123/456/78901",
      vatId: "",
    },
  }).backup;
  const restored = parseWorkspaceBackup(JSON.parse(JSON.stringify(changed)));
  assert.deepEqual(restored.ledger, legacy.ledger);
  assert.equal(standardBase(restored, "01"), 0);
  assert.equal(standardBase(restored, "12"), 0);
  assert.equal(taxOverview(finance(restored), "01").incomplete, true);
  assert.equal(restored.ledger!.conversions[0].rule, undefined);
});
