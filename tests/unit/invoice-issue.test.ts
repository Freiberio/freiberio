/**
 * @file Exercise the transition from draft to frozen document and billed time. Check
 * sequence consumption, snapshot independence and subsequent payment handling.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PDFDocument } from "pdf-lib";
import { exampleBackup } from "../fixtures/workspace-backup";
import { vaultObjects } from "../fixtures/vault-objects";
import {
  parseWorkspaceBackup,
  type WorkspaceBackup,
} from "../../src/lib/workspace-backup";
import { initialReview, prepareDocument } from "../../src/lib/invoice-issue";
import { invoiceNumber, defaultNumbering } from "../../src/lib/invoice-number";
import { renderInvoice } from "../../src/lib/invoice-pdf";
import { invoiceTotals, type DraftInput, type DraftInvoice } from "../../src/lib/invoices";
import { allocate } from "../fixtures/receivables";
import { writeData, readData } from "../../src/lib/vault/data";
import { invoicesRead, previewInvoice } from "../../src/lib/vault/invoices";
import {
  generateRecoveryKey,
  importRecoveryKey,
  encryptWorkspace,
  decryptWorkspace,
} from "../../src/lib/vault/crypto";
import {
  lockVault,
  openVault,
  workspaceRequest,
} from "../../src/lib/vault/client";
import { summary } from "../../src/lib/accounting";
import { finance } from "../../src/lib/ledger-validation";
import { dashboardPeriod } from "../../src/lib/dashboard";

function sample() {
  const data = exampleBackup();
  const i = data.invoices[0] as DraftInvoice;
  const profile = data.businessProfile!,
    customer = data.clients[0];
  profile.taxNumber = "123/456/78901";
  const ctx = { profile, customer };
  const review = initialReview(i, profile, "de");
  const document = () => prepareDocument(i, ctx, review);
  const request = () => ({
    action: "issue",
    version: i.version,
    id: i.id,
    review,
    document: document(),
    confirmed: true,
  });
  const issue = () => writeData(data, "/api/invoices", request()).backup;
  return { data, i, profile, customer, review, request, issue, document };
}

/** Review the same hour either directly from Tracker or as an edit to a saved draft. */
function unsavedReview(editing: boolean) {
  const { data: original, i } = sample();
  const data = editing ? original : writeData(original, "/api/invoices", {
    action: "delete", id: i.id, version: i.version,
  }).backup;
  const entry = data.entries[0];
  const draft: DraftInput = {
    ...(editing ? { id: i.id, version: i.version } : {}),
    clientId: i.clientId,
    currencyCode: "GBP",
    notes: "Reviewed notes",
    lines: [{
      ...(editing ? { id: i.lines[0].id } : {}),
      description: "Design work",
      quantity: "1.000278",
      unit: "HOUR",
      unitRate: "75.00",
      vatRate: "19",
      entries: [{ id: entry.id, updatedAt: entry.updatedAt }],
    }],
  };
  const before = structuredClone(data);
  const preview = previewInvoice(data, draft).invoice as DraftInvoice;
  assert.deepEqual(data, before);
  const context = { profile: data.businessProfile, customer: data.clients[0] };
  const review = initialReview(preview, context.profile, "en");
  const command = {
    action: "issue-preview", draft, preview, review, confirmed: true,
    document: prepareDocument(preview, context, review),
  };
  return { data, command };
}

test("unsaved reviews issue new and edited invoices without an intermediate draft", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-20") });
  for (const editing of [false, true]) {
    const { data, command } = unsavedReview(editing);
    t.mock.timers.tick(1000);
    const saved = writeData(data, "/api/invoices", command).backup;
    assert.equal(saved.invoices.length, 1);
    const invoice = saved.invoices[0];
    assert.equal(invoice.notes, "Reviewed notes");
    assert.equal(invoice.totalMinor, 8927);
    assert.equal(invoice.issued!.number, command.document.number);
    assert.equal(saved.businessProfile!.numbering!.next, command.document.numbering.next + 1);
    assert.equal(saved.entries[0].status, "BILLED");
    assert.equal(saved.entries[0].invoiceLineId, invoice.lines[0].id);
    if (editing) {
      assert.equal(invoice.id, data.invoices[0].id);
      assert.equal(invoice.lines[0].id, data.invoices[0].lines[0].id);
    }
    assert.throws(() => writeData(saved, "/api/invoices", command));
    assert.equal(data.entries[0].status, "UNBILLED");
  }
});

test("replacing reserved time with a manual item releases the time only on issue", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-20") });
  const { data, command } = unsavedReview(true);
  const draft: DraftInput = {
    ...command.draft,
    lines: [{
      description: "Design work", unit: "ITEM", quantity: "1",
      unitRate: "55", vatRate: "19", entries: [],
    }],
  };
  const preview = previewInvoice(data, draft).invoice as DraftInvoice;
  assert.equal(data.entries[0].invoiceLineId, data.invoices[0].lines[0].id);
  const context = { profile: data.businessProfile, customer: data.clients[0] };
  const review = initialReview(preview, context.profile, "en");
  assert.throws(() => prepareDocument(preview, context, review), /service period/);
  review.from = review.to = "2026-12-01";
  const document = prepareDocument(preview, context, review);
  const saved = writeData(data, "/api/invoices", {
    action: "issue-preview", draft, preview, review, document, confirmed: true,
  }).backup;
  assert.equal(saved.entries[0].invoiceLineId, null);
  assert.equal(saved.entries[0].status, "UNBILLED");
  assert.equal(saved.invoices[0].totalMinor, 6545);
  assert.equal(saved.invoices[0].issued!.number, document.number);
});

test("a stale or altered preview cannot reserve time, replace a draft or consume a number", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-20") });
  const { data, command } = unsavedReview(false);
  const before = structuredClone(data);
  const issue = (changes: object) => writeData(data, "/api/invoices", { ...command, ...changes });
  assert.throws(() => issue({ confirmed: false }), /confirm the review/);
  assert.throws(() => issue({ preview: undefined }), /details changed/);
  assert.throws(() => issue({ draft: { ...command.draft, notes: "Other notes" } }), /details changed/);
  const altered = structuredClone(command.preview);
  altered.lines[0].amountMinor++;
  assert.throws(() => issue({ preview: altered }), /details changed/);
  assert.deepEqual(data, before);

  data.clients[0].billingName = "Changed client";
  assert.throws(() => issue({}), /details changed/);
  data.entries[0].updatedAt = "2026-12-20T01:00:00.000Z";
  assert.throws(() => issue({}), /selected time changed/);
  assert.equal(data.entries[0].invoiceLineId, null);
  assert.equal(data.invoices.length, 0);

  const edited = unsavedReview(true);
  edited.data.invoices[0].version++;
  assert.throws(() => writeData(edited.data, "/api/invoices", edited.command), /another window/);
  assert.equal(edited.data.invoices[0].notes, "Saved invoice text");
});

test("issue commits one sequence number, party and language snapshots and Billed links together", async (t) => {
  t.mock.timers.enable({
    apis: ["Date"],
    now: new Date("2026-12-31T23:05:00Z"),
  });
  const { data, profile, review, issue, request } = sample();
  assert.equal(review.date, "2027-01-01");
  assert.equal(review.due, "2027-01-15");
  profile.numbering = { ...defaultNumbering, next: 48 };
  data.version = 2;
  const saved = issue(),
    invoice = saved.invoices[0],
    doc = invoice.issued!;
  assert.equal(doc.number, "INV-2027-0048");
  assert.equal(invoice.currencyCode, "GBP");
  assert.equal(saved.businessProfile!.numbering!.next, 49);
  assert.equal(saved.entries[0].status, "BILLED");
  assert.equal(data.entries[0].status, "UNBILLED");
  assert.equal(doc.labels.title, "Rechnung");
  saved.businessProfile!.legalName = "Changed";
  saved.clients[0].billingName = "Changed";
  assert.equal(doc.seller.name, "Example freelancer");
  assert.equal(doc.buyer.name, "Example client Ltd");
  for (const action of ["save", "delete", "issue"]) {
    assert.throws(
      () =>
        writeData(saved, "/api/invoices", {
          ...request(),
          action,
          version: invoice.version,
        }),
      /Issued invoices/,
    );
  }
  assert.equal(
    invoicesRead(saved, new URLSearchParams("q=inv-2027&status=issued")).count,
    1,
  );
  assert.equal(
    invoicesRead(saved, new URLSearchParams("status=draft")).count,
    0,
  );
  const url = new URL(
    "https://example.test/api/dashboard?" +
      new URLSearchParams(dashboardPeriod(new Date())),
  );
  assert.equal((await readData(saved, url, "en").json()).draftCount, 0);
  assert.throws(
    () =>
      writeData(saved, "/api/business-profile", {
        section: "billing",
        fields: {
          defaultHourlyRate: "",
          paymentTermsDays: 14,
          currencyCode: "GBP",
          numbering: defaultNumbering,
        },
      }),
    /backwards/,
  );
  assert.equal(
    invoiceNumber(
      { ...defaultNumbering, year: false, prefix: "", next: 12345 },
      "2027-01-01",
    ),
    "12345",
  );
});

test("issue accepts reordered review fields without an optional logo", () => {
  const { data, request } = sample();
  const input = request();
  input.document.seller.logo = undefined;
  const wire = JSON.parse(JSON.stringify(input));
  assert.equal("logo" in wire.document.seller, false);
  const expected = writeData(data, "/api/invoices", wire).backup;

  const { number, seller, labels, ...rest } = wire.document;
  const { name, ...address } = seller;
  const { title, ...otherLabels } = labels;
  const reordered = {
    ...rest,
    labels: { ...otherLabels, title },
    seller: { ...address, name },
    number,
  };
  assert.deepEqual(reordered, wire.document);
  const saved = writeData(data, "/api/invoices", {
    ...wire,
    document: reordered,
  }).backup;
  assert.deepEqual(saved.invoices[0].issued, expected.invoices[0].issued);
  assert.equal(saved.businessProfile!.numbering!.next, 2);
  assert.equal(saved.entries[0].status, "BILLED");
});

test("an invalid or changed review still conflicts before consuming a number", () => {
  const { data, request } = sample();
  const input = request();
  const doc = input.document;
  const { buyer, ...withoutBuyer } = doc;
  for (const document of [
    undefined,
    withoutBuyer,
    { ...doc, extra: true },
    { ...doc, seller: { ...doc.seller, logo: null } },
    { ...doc, buyer: { ...buyer, city: buyer.city + " " } },
    { ...doc, buyer: { ...buyer, extra: "unexpected" } },
    { ...doc, labels: { ...doc.labels, total: "Changed" } },
    { ...doc, labels: { ...doc.labels, extra: "unexpected" } },
    { ...doc, numbering: { ...doc.numbering, next: 2 } },
  ]) {
    assert.throws(
      () => writeData(data, "/api/invoices", { ...input, document }),
      {
        status: 409,
        message: "The invoice details changed. Reload and review them again.",
      },
    );
  }
  assert.equal(data.businessProfile!.numbering, undefined);
  assert.equal(data.entries[0].status, "UNBILLED");
});

test("issue keeps each approved notice with its invoice line", () => {
  const { data, request } = sample();
  const [i] = data.invoices;
  i.lines.push({
    ...i.lines[0],
    id: "exempt",
    position: 1,
    description: "Second service",
    quantity: "1",
    trackedSeconds: null,
    sourceEntries: [],
    amountMinor: 6000,
    vatRateBasisPoints: 0,
    vatReasonCode: "EXEMPT",
    vatReasonText: "Example explanation",
    vatAmountMinor: 0,
  });
  i.subtotalMinor += 6000;
  i.totalMinor! += 6000;
  const input = request();
  assert.notEqual(input.document.notices[0], input.document.notices[1]);
  assert.ok(writeData(data, "/api/invoices", input).backup.invoices[0].issued);
  input.document.notices.reverse();
  assert.throws(
    () => writeData(data, "/api/invoices", input),
    /invoice details changed/,
  );
});

test("a restored draft with a conflicting rate cannot consume an invoice number or bill time", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-15T12:00:00Z") });
  const { data, request, i } = sample();
  const approved = request();
  // The totals still add up. Only the relationship between the saved
  // rate and the amount for 3,601 seconds has changed.
  i.lines[0].unitRateMinor = 6001;
  const restored = parseWorkspaceBackup(data);
  assert.deepEqual(restored.invoices, data.invoices);
  assert.throws(
    () => writeData(restored, "/api/invoices", approved),
    /Check the invoice amounts and VAT treatment/,
  );
  assert.deepEqual(restored, data);
  assert.equal(restored.businessProfile!.numbering, undefined);
  assert.equal(restored.entries[0].status, "UNBILLED");
});

test("issue waits for the exact end of linked work even when its service day is covered", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-01T11:00:00.999Z") });
  const { data, issue } = sample();
  const before = structuredClone(data);
  assert.throws(issue, /work must have ended/);
  assert.deepEqual(data, before);
  t.mock.timers.tick(1);
  const issued = issue();
  assert.equal(issued.entries[0].status, "BILLED");
  assert.ok(issued.invoices[0].issued);
});

test("incomplete, stale and altered reviews cannot issue", () => {
  const { data, review, request, i, profile, customer, issue } = sample();
  const before = request();
  assert.throws(() =>
    writeData(data, "/api/invoices", { ...before, confirmed: false }),
  );
  assert.throws(() =>
    writeData(data, "/api/invoices", { ...before, version: 0 }),
  );
  customer.billingName = "Another client";
  assert.throws(() => writeData(data, "/api/invoices", before), /changed/);
  review.from = "2026-12-02";
  assert.throws(issue, /dates/);
  review.from = "2026-12-01";
  review.to = "2026-11-30";
  assert.throws(issue);
  review.to = review.from;
  profile.taxNumber = "";
  assert.throws(issue, /tax number/);
  profile.vatId = "DE123456789";
  customer.city = "";
  assert.throws(issue, /addresses/);
  customer.city = "Berlin";
  i.lines[0].vatRateBasisPoints = null;
  assert.throws(issue, /VAT/);
  assert.equal(data.entries[0].status, "UNBILLED");
  assert.equal(profile.numbering, undefined);
});

test("zero tax wording distinguishes reverse charge, non-domestic services, exemptions and § 19", () => {
  const { document, customer, i, profile, review } = sample();
  const line = i.lines[0];
  i.vatMinor = line.vatAmountMinor = line.vatRateBasisPoints = 0;
  i.totalMinor = i.subtotalMinor;
  line.vatReasonCode = "REVERSE_CHARGE_EU";
  assert.throws(document, /VAT IDs/);
  customer.countryCode = "FR";
  customer.vatId = "FR12345678901";
  profile.vatId = "DE123456789";
  assert.equal(
    document().notices[0],
    "Steuerschuldnerschaft des Leistungsempfängers",
  );
  review.language = "en";
  assert.match(document().notices[0], /Reverse charge/);
  line.vatReasonCode = "OUTSIDE_GERMANY";
  assert.throws(document, /country/);
  customer.countryCode = "GB";
  const exportNotice = document().notices[0];
  assert.match(exportNotice, /§ 3a/);
  for (const savedLabel of [
    "Services taxable outside Germany",
    "This is an export outside of the EU.",
    "This is an export outside of the EU",
  ]) {
    line.vatReasonText = savedLabel;
    assert.equal(document().notices[0], exportNotice);
  }
  line.vatReasonText = "Additional explanation";
  assert.match(document().notices[0], /Additional explanation/);
  line.vatReasonText = "";
  customer.countryCode = "DE";
  line.vatReasonCode = "REVERSE_CHARGE_DOMESTIC";
  assert.match(document().notices[0], /Steuerschuldnerschaft/);
  line.vatReasonCode = "EXEMPT";
  assert.throws(document, /explanation/);
  line.vatReasonText = "Saved basis";
  assert.match(document().notices[0], /§ 4 UStG. Saved basis/);
  line.vatReasonCode = "SMALL_BUSINESS";
  assert.throws(document, /VAT status/);
  profile.vatStatus = "SMALL_BUSINESS";
  assert.match(document().notices[0], /§ 19/);
});

test("2026 review excludes the entire § 4 payment even when the first line is taxable", (t) => {
  const date = "2026-12-10";
  t.mock.timers.enable({ apis: ["Date"], now: new Date(date) });
  for (const mixed of [false, true]) {
    const { i, data, issue, customer, profile } = sample();
    customer.countryCode = "DE";
    i.currencyCode = "EUR";
    const lines = data.invoices[0].lines;
    if (mixed) {
      lines.push({
        ...lines[0], id: "line-2", position: 1, sourceEntries: [], trackedSeconds: null,
        quantity: "1", amountMinor: 6000,
      });
    } else profile.vatStatus = "OTHER_EXEMPT";
    Object.assign(lines.at(-1)!, {
      vatRateBasisPoints: 0, vatAmountMinor: 0, vatReasonCode: "EXEMPT", vatReasonText: "Example basis",
    });
    Object.assign(i, invoiceTotals(lines));
    const issued = issue();
    assert.match(issued.invoices[0].issued!.notices.at(-1)!, /§ 4 UStG/);
    const imported = writeData(issued, "/api/bank", {
      action: "import", expectedIndices: [0],
      rows: [{ account: "EUR", description: "Services", date, currencyCode: "EUR",
        externalId: "sale", amountMinor: i.totalMinor }],
    }).backup;
    const paid = allocate(imported, 0, i.totalMinor!);
    const preview = summary(finance(paid), "", 2026);
    assert.equal(preview.pending.length, 1);
    assert.deepEqual(preview.fields, []);
    assert.throws(() => writeData(paid, "/api/bank", {
      action: "reviewSale", revision: paid.ledger!.revision, id: paid.ledger!.conversions[0].id,
      vatDate: date, confirmed: true, valuations: [],
    }), /Check payment amounts, document links and classifications/);
    assert.equal(paid.ledger!.conversions[0].confirmed, false);
  }
});

test("manual send retries, reload and unlocked restore preserve one encrypted record", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-20") });
  const key = await importRecoveryKey(generateRecoveryKey());
  let envelope = await encryptWorkspace(key, sample().issue(), {
    workspaceId: "manual-send", keyId: crypto.randomUUID(), revision: 1,
  });
  const saved = await decryptWorkspace(key, envelope);
  const invoice = saved.invoices[0];
  const recipient = "fictional@example.test";
  const mark = () => workspaceRequest("/api/invoices", {
    method: "POST",
    body: JSON.stringify({
      action: "delivery", invoiceId: invoice.id, number: invoice.issued!.number,
      previousId: null, sentOn: invoice.issued!.date, recipient,
    }),
  });
  const restore = (backup: WorkspaceBackup) => workspaceRequest("/api/backups", {
    method: "POST", body: JSON.stringify({ backup, revision: "2" }),
  });
  const real = globalThis.fetch;
  let writes = 0;
  try {
    openVault("manual-send", key, envelope, saved);
    globalThis.fetch = async (path, init) => {
      assert.equal(path, "/api/vault");
      if (init?.method === "PUT") {
        const body = JSON.parse(String(init.body));
        assert.doesNotMatch(String(init.body), /fictional@example\.test|invoiceDeliveries/);
        assert.equal(body.expectedRevision, envelope.revision);
        envelope = body.envelope;
        // The server accepted the first write but the tab missed the acknowledgement.
        if (++writes === 1) throw new Error("Connection interrupted");
      }
      return Response.json({ envelope });
    };
    assert.equal((await mark()).status, 503);
    const refreshed = await (await workspaceRequest("/api/invoices?id=" + invoice.id)).json();
    assert.equal(refreshed.invoice.deliveries[0].recipient, recipient);
    assert.equal((await mark()).status, 409);
    const unlocked = await decryptWorkspace(key, envelope);
    assert.deepEqual(unlocked.invoices, saved.invoices);
    assert.equal(unlocked.invoiceDeliveries!.length, 1);
    const altered = structuredClone(unlocked);
    altered.invoiceDeliveries![0].recipient = "Somebody else";
    for (const backup of [saved, altered]) {
      const response = await restore(backup);
      assert.equal(response.ok, false);
      assert.match((await response.json()).error, /send records/);
    }
    assert.equal(writes, 1);
    assert.equal((await restore(unlocked)).ok, true);
    assert.equal(writes, 2);
    assert.deepEqual((await decryptWorkspace(key, envelope)).invoiceDeliveries, unlocked.invoiceDeliveries);
  } finally {
    lockVault(false);
    globalThis.fetch = real;
  }
});

test("v2 encrypted restore protects issued records, linked time and counter", async () => {
  const { issue, data } = sample();
  const saved = issue();
  const key = await importRecoveryKey(generateRecoveryKey());
  const envelope = await encryptWorkspace(key, saved, {
    workspaceId: "fixture",
    keyId: crypto.randomUUID(),
    revision: 2,
  });
  const unlocked = await decryptWorkspace(key, envelope);
  assert.deepEqual(unlocked, JSON.parse(JSON.stringify(saved)));
  for (const corrupt of [
    (s: WorkspaceBackup) => (s.entries[0].status = "UNBILLED"),
    (s: WorkspaceBackup) => (s.businessProfile!.numbering!.next = 1),
    (s: WorkspaceBackup) => (s.invoices[0].issued!.number = "INV-2000-9999"),
    (s: WorkspaceBackup) => s.invoices[0].lines[0].unitRateMinor++,
    (s: WorkspaceBackup) =>
      s.invoices.push({
        ...s.invoices[0],
        id: "second",
        lines: s.invoices[0].lines.map((l) => ({
          ...l,
          id: "second-line",
          sourceEntries: [],
          trackedSeconds: null,
        })),
      }),
  ]) {
    const broken = structuredClone(saved);
    corrupt(broken);
    assert.throws(() => parseWorkspaceBackup(broken));
  }
  const real = globalThis.fetch;
  try {
    openVault("fixture", key, envelope, unlocked);
    globalThis.fetch = async () => Response.json({ envelope });
    const result = await workspaceRequest("/api/backups", {
      method: "POST",
      body: JSON.stringify({ backup: data, revision: "2" }),
    });
    assert.equal(result.ok, false);
    assert.match((await result.json()).error, /restore/);
  } finally {
    lockVault(false);
    globalThis.fetch = real;
  }
});

test("restore parses equivalent keys but preserves the line order of an issued invoice", async (t) => {
  const { issue, data } = sample();
  const [i] = data.invoices;
  i.lines.push({
    ...i.lines[0],
    id: "second-line",
    position: 1,
    description: "Second service",
    quantity: "1",
    trackedSeconds: null,
    sourceEntries: [],
    unitRateMinor: 10000,
    amountMinor: 10000,
    vatAmountMinor: 1900,
  });
  i.subtotalMinor += 10000;
  i.vatMinor! += 1900;
  i.totalMinor! += 11900;
  const saved = issue();
  const key = await importRecoveryKey(generateRecoveryKey());
  const envelope = await encryptWorkspace(key, saved, {
    workspaceId: "restore-order",
    keyId: crypto.randomUUID(),
    revision: 1,
  });
  openVault("restore-order", key, envelope, saved);
  t.after(() => lockVault(false));
  let writes = 0;
  t.mock.method(
    globalThis,
    "fetch",
    async (path: string, init?: RequestInit) => {
      assert.equal(path, "/api/vault");
      if (init?.method === "PUT") writes++;
      return Response.json({ envelope });
    },
  );
  const restore = (backup: WorkspaceBackup) =>
    workspaceRequest("/api/backups", {
      method: "POST",
      body: JSON.stringify({ revision: "1", backup }),
    });

  // Both are valid in isolation. Only the unlocked workspace can tell
  // whether the restore changes a previously issued document.
  const changed = structuredClone(saved);
  changed.invoices[0].lines.reverse();
  parseWorkspaceBackup(changed);
  const conflict = await restore(changed);
  assert.equal(conflict.status, 400);
  assert.match(
    (await conflict.json()).error,
    /restore would change issued invoices/,
  );
  assert.equal(writes, 0);

  const edited = structuredClone(saved);
  edited.invoices[0].issued!.buyer.city = "Another city";
  parseWorkspaceBackup(edited);
  assert.equal((await restore(edited)).status, 400);
  assert.equal(writes, 0);

  const copy = structuredClone(saved);
  const { id, ...fields } = copy.invoices[0];
  copy.invoices[0] = { ...fields, id };
  const issued = copy.invoices[0].issued!;
  const { city, ...buyer } = issued.buyer;
  issued.buyer = { ...buyer, city };
  delete issued.seller.logo;
  assert.equal((await restore(copy)).ok, true);
  assert.equal(writes, 1);
});

test("PDF renders multilingual multipage service descriptions and rejects unsupported glyphs", async () => {
  const { i, document } = sample();
  const fonts = Promise.all(
    ["DejaVuSans", "DejaVuSans-Bold"].map(
      async (n) =>
        new Uint8Array(await readFile("public/fonts/" + n + ".ttf")).buffer,
    ),
  );
  i.lines[0].description = "Grüße Łódź – £ € " + "W".repeat(1950);
  const pdf = await PDFDocument.load(
    await renderInvoice(i, document(), false, fonts),
  );
  assert.ok(pdf.getPageCount() > 1);
  assert.match(pdf.getTitle()!, /Rechnung · INV/);
  i.lines[0].description = "東京";
  await assert.rejects(renderInvoice(i, document(), true, fonts), /character/);
});

/** Reject the first encrypted write, then deliver two identical confirmations. */
async function checkIssueRetry(data: WorkspaceBackup, request: unknown) {
  const objects = vaultObjects();
  const commits: string[] = [];
  const key = await importRecoveryKey(generateRecoveryKey());
  let envelope = await encryptWorkspace(key, data, {
    workspaceId: "issue-test",
    keyId: crypto.randomUUID(),
    revision: 1,
  });
  const real = globalThis.fetch;
  let writes = 0;
  try {
    openVault("issue-test", key, envelope, data);
    globalThis.fetch = async (path, init) => {
      if (typeof path === "string" && path.startsWith("/api/vault/objects"))
        return objects.request(path, init);
      if (path === "/fonts/DejaVuSans.ttf" || path === "/fonts/DejaVuSans-Bold.ttf")
        return new Response(new Uint8Array(await readFile("public" + path)));
      assert.equal(path, "/api/vault");
      if (init?.method === "PUT") {
        const body = JSON.parse(String(init.body));
        assert.deepEqual(Object.keys(body).sort(), [
          "commit",
          "envelope",
          "expectedRevision",
        ]);
        assert.equal(body.commit.length, 1);
        assert.ok(objects.files.has(body.commit[0]));
        commits.push(body.commit[0]);
        assert.equal(body.expectedRevision, 1);
        if (++writes === 1)
          return Response.json({ error: "Conflict" }, { status: 409 });
        envelope = body.envelope;
      }
      return Response.json({ envelope });
    };
    const issue = () =>
      workspaceRequest("/api/invoices", {
        method: "POST",
        body: JSON.stringify(request),
      });
    assert.equal((await issue()).status, 409);
    const afterFailure = await (await workspaceRequest("/api/backups")).json();
    assert.equal(afterFailure.backup.entries[0].status, "UNBILLED");
    assert.deepEqual(afterFailure.backup.invoices, data.invoices);
    assert.equal(afterFailure.backup.entries[0].invoiceLineId, data.entries[0].invoiceLineId);
    assert.equal(afterFailure.backup.businessProfile.numbering, undefined);
    assert.equal(afterFailure.backup.invoicePdfs, undefined);
    assert.deepEqual(
      (await Promise.all([issue(), issue()])).map((r) => r.status),
      [200, 409],
    );
    const saved = await decryptWorkspace(key, envelope);
    assert.equal(saved.entries[0].status, "BILLED");
    assert.equal(saved.invoices.length, 1);
    assert.equal(saved.businessProfile!.numbering!.next, 2);
    assert.equal(writes, 2);
    assert.notEqual(commits[0], commits[1]);
    assert.equal(saved.invoicePdfs?.length, 1);
    assert.equal(saved.invoicePdfs[0].file.objectId, commits[1]);
    assert.equal(objects.files.size, 2);
  } finally {
    lockVault(false);
    globalThis.fetch = real;
  }
}

test("conflicting issue saves do not publish billed time or consume a number, and retries issue only once", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-20") });
  const { data, request } = sample();
  await checkIssueRetry(data, request());
  const unsaved = unsavedReview(false);
  await checkIssueRetry(unsaved.data, unsaved.command);
});

test("GBP payment and fee settle once against an exact EUR credit without changing the invoice", (t) => {
  const date = "2026-12-20";
  t.mock.timers.enable({ apis: ["Date"], now: new Date(date) });
  const issued = sample().issue();
  const data = writeData(issued, "/api/bank", {
    action: "import",
    rows: [
      {
        account: "EUR",
        description: "FX",
        date,
        currencyCode: "EUR",
        externalId: "A",
        amountMinor: 7771,
      },
    ],
    expectedIndices: [0],
  }).backup;
  const bankId = data.transactions![0].id;
  const req = {
    action: "receipt",
    revision: 1,
    invoiceId: data.invoices[0].id,
    bankId,
    date,
    conversionDate: date,
    fee: 500,
    feeCurrency: "GBP",
    rate: "1.17",
    source: "FX",
    valuations: [],
  };
  assert.throws(() => writeData(data, "/api/bank", { ...req, rate: "1.18" }));
  const matched = writeData(data, "/api/bank", req).backup;
  assert.deepEqual(matched.invoices, issued.invoices);
  assert.equal(matched.ledger!.expenses[0].total, 500);
  assert.equal(
    matched.ledger!.payments.find((p) => p.method === "conversion")?.currency,
    "GBP",
  );
  assert.equal(matched.ledger!.matches.length, 1);
  assert.equal(matched.ledger!.allocations.length, 2);
  assert.throws(() => writeData(matched, "/api/bank", { ...req, revision: 2 }));
  const source = {
    account: "GBP",
    description: "Original receipt",
    date,
    currencyCode: "GBP",
    externalId: "A",
    amountMinor: 7142,
  };
  const extra = writeData(matched, "/api/bank", {
    action: "import",
    rows: [source, { ...source, externalId: "B" }],
    expectedIndices: [0, 1],
  }).backup;
  const link = (bankId: string, revision: number) => ({
    action: "classify",
    revision,
    bankId,
    entry: {
      id: crypto.randomUUID(),
      bankId,
      amount: source.amountMinor,
      kind: "transfer",
      reference: "FX",
      conversionId: extra.ledger!.conversions[0].id,
      status: "REGULAR",
      vatMinor: null,
      vatDate: null,
      confirmed: true,
    },
  });
  const documented = writeData(
    extra,
    "/api/bank",
    link(extra.transactions![1].id, 3),
  ).backup;
  assert.equal(documented.ledger!.payments.length, 2);
  assert.throws(() =>
    writeData(documented, "/api/bank", link(extra.transactions![2].id, 4)),
  );
  const undone = writeData(documented, "/api/bank", {
    action: "reverse",
    bankId,
    revision: 4,
  }).backup;
  assert.equal(undone.ledger!.classifications.length, 0);
  assert.deepEqual(undone.invoices, issued.invoices);
  assert.equal(undone.ledger!.expenses.length, 0);
  assert.equal(undone.ledger!.matches.length, 0);
  assert.equal(undone.ledger!.payments.length, 0);
  assert.equal(undone.ledger!.history.length, 1);
});

test("EUR invoice confirmation uses the full issued sale, excludes fee and does not create another credit", (t) => {
  const date = "2026-12-20";
  t.mock.timers.enable({ apis: ["Date"], now: new Date(date) });
  const s = sample();
  s.i.currencyCode = "EUR";
  const issued = s.issue();
  const data = writeData(issued, "/api/bank", {
    action: "import",
    rows: [
      {
        account: "EUR",
        description: "Sale",
        date,
        currencyCode: "EUR",
        externalId: "sale",
        amountMinor: 7042,
      },
    ],
    expectedIndices: [0],
  }).backup;
  const bankId = data.transactions![0].id;
  const req = {
    action: "receipt",
    revision: 1,
    invoiceId: data.invoices[0].id,
    bankId,
    date,
    conversionDate: date,
    fee: 100,
    feeCurrency: "EUR",
    rate: "1",
    source: "Bank",
    valuations: [],
  };
  const paid = writeData(data, "/api/bank", req).backup;
  assert.deepEqual(summary(finance(paid), "").fields, []);
  const confirm = {
    action: "reviewSale",
    acknowledgeCashVat: true,
    revision: 2,
    id: paid.ledger!.conversions[0].id,
    vatDate: date,
    confirmed: true,
    valuations: [],
  };
  assert.throws(() =>
    writeData(paid, "/api/bank", { ...confirm, vatDate: null }),
  );
  const reviewed = writeData(paid, "/api/bank", confirm).backup;
  const report = summary(finance(reviewed), "Q4");
  assert.deepEqual(
    report.fields.filter((f) => f.form === "EÜR").map((f) => f.amount),
    [6002, 1140],
  );
  assert.equal(report.fields.find((f) => f.field === 81)?.amount, 6002);
  assert.equal(reviewed.ledger!.matches[0].bankAmount, 7042);
  assert.equal(reviewed.ledger!.expenses[0].total, 100);
});
