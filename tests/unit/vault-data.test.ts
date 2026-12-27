/**
 * @file Run local workspace commands directly through the browser dispatcher. Test
 * relationships and persistence across edits independently of HTTP storage.
 */

import test from "node:test";
import assert from "node:assert/strict";
import { exampleBackup } from "../fixtures/workspace-backup";
import { readData, writeData } from "../../src/lib/vault/data";
import {
  parseWorkspaceBackup,
  readWorkspaceBackup,
  type WorkspaceBackup,
} from "../../src/lib/workspace-backup";
import { linesFromEntries, type Candidate } from "../../src/lib/invoices";
import { rateInput, type CurrencyCode } from "../../src/lib/billing";
import { dashboardPeriod } from "../../src/lib/dashboard";

function empty() {
  const data = exampleBackup();
  data.businessProfile = null;
  data.clients = [];
  data.projects = [];
  data.entries = [];
  data.invoices = [];
  return data;
}

function harness(initial = empty()) {
  let snapshot = initial;
  return {
    get data() {
      return snapshot;
    },
    write(path: string, input: unknown) {
      const result = writeData(snapshot, "/api/" + path, input);
      snapshot = result.backup;
      return result.result as any;
    },
    read(path: string, locale: "en" | "de" = "en") {
      return readData(
        snapshot,
        new URL("https://test.invalid/api/" + path),
        locale,
      );
    },
  };
}

function populated() {
  const h = harness();
  h.write("workspace", {
    action: "save-client",
    name: "Customer Home",
    billingCurrency: "GBP",
    hourlyRate: "60.00",
  });
  const client = h.data.clients[0];
  h.write("workspace", {
    action: "save-project",
    name: "Project",
    clientId: client.id,
    billable: true,
  });
  const project = h.data.projects[0];
  return { h, client, project };
}

function manual(projectId: string, description = "Work", seconds = 3601) {
  const end = Date.now() - 60000;
  return {
    action: "manual",
    projectId,
    description,
    status: "UNBILLED",
    startedAt: new Date(end - seconds * 1000).toISOString(),
    endedAt: new Date(end).toISOString(),
  };
}

function edit(invoice: WorkspaceBackup["invoices"][number]) {
  return {
    action: "save",
    id: invoice.id,
    version: invoice.version,
    clientId: invoice.clientId,
    currencyCode: invoice.currencyCode,
    notes: invoice.notes,
    lines: invoice.lines.map((l) => ({
      id: l.id,
      description: l.description,
      quantity: l.quantity,
      unit: l.unit,
      unitRate: rateInput(
        l.unitRateMinor,
        invoice.currencyCode as CurrencyCode,
      ),
      entries: l.sourceEntries.map(({ id, updatedAt }) => ({ id, updatedAt })),
    })),
  };
}

test("browser workspace preserves CRUD, rate inheritance, colour allocation and atomic failures", async () => {
  const { h, client, project } = populated();
  assert.equal(project.currencyCode, "GBP");
  assert.equal(project.hourlyRateMinor, null);
  h.write("workspace", {
    action: "save-project",
    id: project.id,
    clientId: client.id,
    name: project.name,
    billable: true,
    color: "#000000",
    currencyCode: "GBP",
    hourlyRate: "0",
  });
  assert.equal(h.data.projects[0].hourlyRateMinor, 0);
  h.write("workspace", {
    action: "save-project",
    id: project.id,
    clientId: client.id,
    name: "Renamed",
    billable: true,
  });
  assert.equal(h.data.projects[0].color, "#000000");
  const before = structuredClone(h.data);
  assert.throws(() =>
    h.write("workspace", {
      action: "save-client",
      name: client.name.toUpperCase(),
    }),
  );
  assert.throws(() =>
    h.write("workspace", {
      action: "save-client",
      id: client.id,
      name: client.name,
      billingCurrency: "EUR",
    }),
  );
  assert.throws(() =>
    h.write("workspace", {
      action: "save-project",
      name: "Foreign",
      clientId: "foreign",
      billable: true,
    }),
  );
  assert.deepEqual(h.data, before);
  h.write("workspace", manual(project.id));
  h.write("workspace", {
    action: "set-status",
    ids: [h.data.entries[0].id],
    status: "BILLED",
  });
  assert.equal(h.data.entries[0].status, "BILLED");
  assert.throws(() =>
    h.write("workspace", {
      action: "set-status",
      ids: [h.data.entries[0].id, "foreign"],
      status: "NON_BILLABLE",
    }),
  );
  const result = await h.read("workspace?completed=true").json();
  assert.equal(result.entries.length, 1);
  assert.equal(result.entries[0].project.client.name, client.name);
  for (let n = 0; n < 12; n++)
    h.write("workspace", {
      action: "save-project",
      name: `Palette ${n}`,
      clientId: client.id,
      billable: true,
    });
  assert.equal(new Set(h.data.projects.slice(1).map((p) => p.color)).size, 12);
});
test("browser timer and archive rules retain exact duration and prevent duplicate or orphaned work", () => {
  const { h, client, project } = populated();
  h.write("workspace", {
    action: "start",
    projectId: project.id,
    description: "Timer",
    status: "UNBILLED",
  });
  assert.throws(() =>
    h.write("workspace", {
      action: "start",
      projectId: project.id,
      description: "Duplicate",
      status: "UNBILLED",
    }),
  );
  assert.throws(() =>
    h.write("workspace", {
      action: "archive-client",
      id: client.id,
      archived: true,
    }),
  );
  const id = h.data.entries[0].id;
  h.write("workspace", { action: "stop", id });
  assert.equal(h.data.entries[0].durationSeconds, 1);
  assert.throws(() => h.write("workspace", { action: "stop", id }));
  h.write("workspace", {
    action: "archive-project",
    id: project.id,
    archived: true,
  });
  assert.throws(() => h.write("workspace", manual(project.id)));
  h.write("workspace", {
    action: "edit-entry",
    id,
    projectId: project.id,
    description: "Kept",
    status: "NON_BILLABLE",
    startedAt: h.data.entries[0].startedAt,
    endedAt: h.data.entries[0].endedAt,
  });
  h.write("workspace", { action: "save-client", name: "Other" });
  assert.throws(() =>
    h.write("workspace", {
      action: "save-project",
      id: project.id,
      name: project.name,
      clientId: h.data.clients[1].id,
      billable: true,
    }),
  );
});
test("timers can be backdated and adjusted without changing other fields", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-14T10:00:00Z") });
  const { h, project } = populated();
  const start = { action: "start", projectId: project.id, description: "Forgot to start", status: "UNBILLED" };
  for (const startedAt of ["invalid", "2026-12-14T10:01:00Z"]) {
    assert.throws(() => h.write("workspace", { ...start, startedAt }));
    assert.equal(h.data.entries.length, 0);
  }
  h.write("workspace", { ...start, startedAt: "2026-12-13T23:30:25.123Z" });
  const original = { ...h.data.entries[0] };
  assert.equal(original.startedAt, "2026-12-13T23:30:25.123Z");
  const edit = { action: "set-start", id: original.id };
  assert.throws(() => h.write("workspace", { ...edit, startedAt: "2026-12-14T10:01:00Z" }));
  assert.deepEqual(h.data.entries[0], original);
  h.write("workspace", { ...edit, startedAt: "2026-12-14T09:00:00Z" });
  assert.deepEqual(h.data.entries[0], { ...original, startedAt: "2026-12-14T09:00:00Z" });
  assert.throws(() => h.write("workspace", start));
  h.write("workspace", { action: "stop", id: original.id });
  assert.equal(h.data.entries[0].durationSeconds, 3600);
  assert.throws(() => h.write("workspace", { ...edit, startedAt: original.startedAt }));
  h.write("workspace", start);
  assert.equal(h.data.entries[1].startedAt, "2026-12-14T10:00:00.000Z");
});

test("a stopped 32-day timer keeps its exact interval through restore and a description edit", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-03T10:00:00.789Z") });
  const { h, project } = populated();
  const start = {
    action: "start",
    projectId: project.id,
    description: "Long timer",
    status: "UNBILLED",
    startedAt: "2026-11-01T10:00:00.789Z",
  };
  h.write("workspace", start);
  const id = h.data.entries[0].id;
  h.write("workspace", { action: "stop", id });
  const stopped = h.data.entries[0];
  assert.equal(stopped.durationSeconds, 2_764_800);
  assert.equal(stopped.endedAt, "2026-12-03T10:00:00.789Z");

  const restored = harness(readWorkspaceBackup(JSON.stringify(h.data)));
  t.mock.timers.tick(1000);
  const change = {
    ...start,
    action: "edit-entry",
    id,
    endedAt: stopped.endedAt,
    description: "Corrected description",
  };
  restored.write("workspace", change);
  assert.deepEqual(restored.data.entries[0], {
    ...stopped,
    description: change.description,
    updatedAt: new Date().toISOString(),
  });

  // Neither a claimed original nor an equal duration at different dates
  // makes a new interval eligible for the saved timer's exception.
  const before = structuredClone(restored.data);
  const shifted = {
    ...change,
    startedAt: "2026-10-31T10:00:00.789Z",
    endedAt: "2026-12-02T10:00:00.789Z",
  };
  for (const command of [
    { ...start, action: "manual", endedAt: stopped.endedAt },
    { ...shifted, original: shifted },
    { ...change, startedAt: "2026-11-02T10:00:00.788Z" },
    { ...change, endedAt: "2026-12-02T10:00:00.790Z" },
  ]) {
    assert.throws(() => restored.write("workspace", command), /at most 31 days/);
    assert.deepEqual(restored.data, before);
  }
  restored.write("workspace", { ...change, startedAt: "2026-11-02T10:00:00.789Z" });
  assert.equal(restored.data.entries[0].durationSeconds, 31 * 86400);
});

test("the timer storage limit rejects impossible starts and leaves an old timer correctable", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-03T10:00:00Z") });
  const { h, project } = populated();
  const start = {
    action: "start",
    projectId: project.id,
    description: "Long running timer",
    status: "UNBILLED",
  };
  // The format stores whole seconds. The final 999 ms still fit.
  const maxSeconds = 2_147_483_647;
  const earliest = new Date(Date.now() - maxSeconds * 1000 - 999).toISOString();
  const tooEarly = new Date(Date.parse(earliest) - 1).toISOString();
  const error = /Choose a later start time/;
  assert.throws(() => h.write("workspace", { ...start, startedAt: tooEarly }), error);
  h.write("workspace", { ...start, startedAt: earliest });
  const { id } = h.data.entries[0];
  assert.throws(() => h.write("workspace", { action: "set-start", id, startedAt: tooEarly }), error);
  assert.throws(() => h.write("workspace", {
    ...start, action: "edit-entry", id, startedAt: tooEarly, endedAt: null,
  }), error);
  const atLimit = harness(h.data);
  atLimit.write("workspace", { action: "stop", id });
  assert.equal(atLimit.data.entries[0].durationSeconds, maxSeconds);

  t.mock.timers.tick(1);
  const before = structuredClone(h.data);
  const restored = harness(readWorkspaceBackup(JSON.stringify(before)));
  assert.throws(() => restored.write("workspace", { action: "stop", id }), error);
  assert.deepEqual(restored.data, before);
  const startedAt = new Date(Date.now() - 60000).toISOString();
  restored.write("workspace", { action: "set-start", id, startedAt });
  restored.write("workspace", { action: "stop", id });
  assert.equal(restored.data.entries[0].durationSeconds, 60);
});

test("Home ranks project time by local start date for the month and year", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date(2026, 6, 15, 12) });
  const { h, client, project } = populated();
  h.write("workspace", {
    action: "save-project",
    name: "Admin",
    clientId: client.id,
    billable: false,
  });
  const admin = h.data.projects[1];
  function record(projectId: string, start: Date, minutes: number) {
    h.write("workspace", {
      ...manual(projectId),
      status: "NON_BILLABLE",
      startedAt: start.toISOString(),
      endedAt: new Date(start.getTime() + minutes * 60_000).toISOString(),
    });
  }

  // Crossing midnight never splits the entry between periods.
  record(project.id, new Date(2025, 11, 31, 23, 45), 30);
  record(admin.id, new Date(2026, 0, 1), 60);
  record(admin.id, new Date(2026, 5, 30, 23, 45), 30);
  record(project.id, new Date(2026, 6, 1), 45);

  const { month, year } = await h
    .read("dashboard?" + new URLSearchParams(dashboardPeriod(new Date())))
    .json();
  assert.equal(month.projectTime.totalSeconds, 45 * 60);
  assert.equal(month.projectTime.totalSeconds, month.trackedSeconds);
  assert.equal(month.projectTime.topProjects.length, 1);
  assert.equal(month.projectTime.topProjects[0].id, project.id);
  assert.equal(year.projectTime.totalSeconds, 135 * 60);
  assert.equal(year.projectTime.totalSeconds, year.trackedSeconds);
  assert.equal(year.projectTime.topProjects[0].id, admin.id);
  assert.equal(year.projectTime.topProjects[0].seconds, 90 * 60);
});

test("Reports and draft selection include future ends while Home waits for the end instant", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-14T10:00:00Z") });
  const { h, client, project } = populated();
  const interval = {
    ...manual(project.id),
    startedAt: "2026-12-14T09:00:00Z",
    endedAt: "2026-12-14T11:00:00Z",
  };
  h.write("workspace", interval);
  const report = await h.read("workspace").json();
  assert.equal(report.groups[0]._sum.durationSeconds, 7200);
  const { entries } = await h.read(`invoices?view=entries&client=${client.id}`).json();
  assert.equal(entries[0].durationSeconds, 7200);
  const home = (workspace = h) =>
    workspace.read("dashboard?" + new URLSearchParams(dashboardPeriod(new Date()))).json();
  assert.deepEqual((await home()).readyToInvoice, { count: 0, seconds: 0 });
  assert.deepEqual((await home()).month.projectTime.topProjects, []);

  // A reservation excludes time from Ready to invoice but still counts
  // towards completed project time once the end instant has passed.
  const draft = harness(h.data);
  draft.write("invoices", {
    action: "save",
    clientId: client.id,
    currencyCode: "GBP",
    lines: linesFromEntries(entries, "ENTRY"),
  });
  assert.equal(draft.data.invoices[0].lines[0].trackedSeconds, 7200);
  assert.throws(
    () => draft.write("workspace", {
      ...interval,
      action: "edit-entry",
      id: draft.data.entries[0].id,
      description: "Already reserved",
    }),
    /Remove this time from its invoice draft/,
  );
  t.mock.timers.tick(3600_000);
  assert.deepEqual((await home()).readyToInvoice, { count: 1, seconds: 7200 });
  assert.deepEqual((await home(draft)).readyToInvoice, { count: 0, seconds: 0 });
  assert.equal((await home(draft)).month.projectTime.totalSeconds, 7200);
});

test("future ends count in full and non-billable reports filter entries, totals and CSV", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-14T10:00:00Z") });
  const { h, client, project } = populated();
  h.write("workspace", manual(project.id, "Billable work"));
  const interval = {
    ...manual(project.id, "Admin"),
    status: "NON_BILLABLE",
    startedAt: "2026-12-14T09:00:00Z",
    endedAt: "2026-12-14T11:00:00Z",
  };
  h.write("workspace", interval);
  assert.equal(h.data.entries[1].durationSeconds, 7200);
  h.write("workspace", {
    ...interval,
    action: "edit-entry",
    id: h.data.entries[1].id,
    endedAt: "2026-12-15T01:00:00Z",
  });
  const filter = "workspace?status=NON_BILLABLE";
  const report = await h.read(filter).json();
  assert.equal(report.count, 1);
  assert.equal(report.entries[0].description, "Admin");
  assert.equal(report.groups[0]._sum.durationSeconds, 16 * 3600);
  assert.equal(report.entries[0].durationSeconds, 16 * 3600);
  assert.equal(report.running, null);
  const csv = await h.read(filter + "&export=csv", "de").text();
  assert.match(csv, /Admin.*Nicht abrechenbar/);
  assert.doesNotMatch(csv, /Billable work/);
  const candidates = await h.read(`invoices?view=entries&client=${client.id}`).json();
  assert.deepEqual(candidates.entries.map((e: Candidate) => e.description), ["Billable work"]);

  // Home includes Admin in project time once it ends, regardless of report filters.
  t.mock.timers.tick(15 * 3600_000);
  const home = await h
    .read("dashboard?" + new URLSearchParams(dashboardPeriod(new Date())))
    .json();
  assert.equal(home.month.projectTime.totalSeconds, 16 * 3600 + 3601);
});

// Capture the current discrepancy until the draft save prompts for review.
// A notes edit supplies no replacement price or VAT amount.
test("a notes-only save currently reprices a restored draft whose saved rate and amount disagree", () => {
  const backup = exampleBackup();
  backup.invoices[0].lines[0].unitRateMinor = 6001;
  const h = harness(readWorkspaceBackup(JSON.stringify(backup)));
  const draft = h.data.invoices[0];
  assert.deepEqual(draft, backup.invoices[0]);
  assert.equal(draft.subtotalMinor, 6002);
  assert.equal(draft.vatMinor, 1140);
  assert.equal(draft.totalMinor, 7142);

  // £60.01 per hour for 3,601 seconds rounds to £60.03. The extra penny
  // also moves 19% VAT from £11.40 to £11.41.
  const command = { ...edit(draft), notes: "Updated notes" };
  h.write("invoices", command);
  const saved = h.data.invoices[0];
  assert.equal(saved.lines[0].unitRateMinor, 6001);
  assert.equal(saved.subtotalMinor, 6003);
  assert.equal(saved.vatMinor, 1141);
  assert.equal(saved.totalMinor, 7144);
  assert.equal(saved.lines[0].trackedSeconds, 3601);
  assert.equal(h.data.entries[0].invoiceLineId, draft.lines[0].id);
  assert.equal(draft.totalMinor, 7142);
});

test("a notes-only save currently recalculates conflicting VAT even when the net line agrees", () => {
  const backup = exampleBackup();
  // The historical percentage is readable. Its stored VAT is still £11.40,
  // the amount from the original 19% fixture.
  backup.invoices[0].lines[0].vatRateBasisPoints = 1600;
  const h = harness(readWorkspaceBackup(JSON.stringify(backup)));
  const draft = h.data.invoices[0];
  assert.equal(draft.vatMinor, 1140);
  assert.equal(draft.totalMinor, 7142);

  h.write("invoices", { ...edit(draft), notes: "Updated notes" });
  const saved = h.data.invoices[0];
  assert.equal(saved.lines[0].vatRateBasisPoints, 1600);
  assert.equal(saved.subtotalMinor, 6002);
  assert.equal(saved.vatMinor, 960);
  assert.equal(saved.totalMinor, 6962);
});

test("browser invoices preserve exact seconds, VAT snapshots, reservations, stale-version protection and release", async () => {
  const { h, client, project } = populated();
  h.write("workspace", manual(project.id));
  const candidates = (
    await h.read(`invoices?view=entries&client=${client.id}`).json()
  ).entries as Candidate[];
  const lines = linesFromEntries(candidates, "ENTRY").map((l) => ({
    ...l,
    vatRate: "19",
  }));
  const { invoice } = h.write("invoices", {
    action: "save",
    clientId: client.id,
    currencyCode: "GBP",
    notes: "Snapshot",
    lines,
  });
  assert.equal(invoice.subtotalMinor, 6002);
  assert.equal(invoice.vatMinor, 1140);
  assert.equal(invoice.totalMinor, 7142);
  assert.equal(invoice.lines[0].trackedSeconds, 3601);
  const entry = h.data.entries[0];
  assert.ok(entry.invoiceLineId);
  assert.throws(() =>
    h.write("workspace", { action: "delete-entry", id: entry.id }),
  );
  assert.throws(() =>
    h.write("workspace", {
      action: "set-status",
      ids: [entry.id],
      status: "BILLED",
    }),
  );
  assert.throws(() =>
    h.write("invoices", {
      action: "save",
      clientId: client.id,
      currencyCode: "GBP",
      lines,
    }),
  );
  h.write("workspace", {
    action: "save-project",
    id: project.id,
    name: project.name,
    clientId: client.id,
    billable: true,
    currencyCode: "EUR",
    hourlyRate: "90",
  });
  const saved = h.write("invoices", edit(invoice)).invoice;
  assert.equal(saved.totalMinor, 7142);
  assert.equal(saved.currencyCode, "GBP");
  assert.equal(saved.lines[0].trackedSeconds, 3601);
  assert.throws(() => h.write("invoices", edit(invoice)));
  const changed = edit(saved);
  changed.lines[0].quantity = "2";
  const repriced = h.write("invoices", changed).invoice;
  assert.equal(repriced.lines[0].trackedSeconds, null);
  assert.equal(repriced.subtotalMinor, 12000);
  h.write("invoices", {
    action: "delete",
    id: repriced.id,
    version: repriced.version,
  });
  assert.equal(h.data.entries[0].invoiceLineId, null);
  assert.equal(h.data.entries[0].status, "UNBILLED");
  h.write("workspace", { action: "delete-entry", id: entry.id });
  assert.equal(h.data.entries.length, 0);
});
test("invoice input failures roll back every line and reservation in the browser", async () => {
  const { h, client, project } = populated();
  h.write("workspace", manual(project.id));
  const candidates = (
    await h.read(`invoices?view=entries&client=${client.id}`).json()
  ).entries as Candidate[];
  const line = linesFromEntries(candidates, "ENTRY")[0];
  const before = structuredClone(h.data);
  assert.throws(() =>
    h.write("invoices", {
      action: "save",
      clientId: client.id,
      currencyCode: "GBP",
      lines: [line, { ...line, entries: [], quantity: "bad" }],
    }),
  );
  assert.deepEqual(h.data, before);
  assert.throws(() =>
    h.write("invoices", {
      action: "save",
      clientId: client.id,
      currencyCode: "GBP",
      lines: [line, line],
    }),
  );
  assert.throws(() =>
    h.write("invoices", {
      action: "save",
      clientId: client.id,
      currencyCode: "GBP",
      lines: [
        {
          ...line,
          entries: [
            { id: candidates[0].id, updatedAt: "2020-01-01T00:00:00.000Z" },
          ],
        },
      ],
    }),
  );
});
test("all-time unbilled seconds include drafts while ready time excludes them", async () => {
  const { h, client, project } = populated();
  h.write("workspace", manual(project.id, "Reserved", 7 * 3600));
  const candidates = (
    await h.read(`invoices?view=entries&client=${client.id}`).json()
  ).entries as Candidate[];
  h.write("invoices", {
    action: "save",
    clientId: client.id,
    currencyCode: "GBP",
    lines: linesFromEntries(candidates, "ENTRY"),
  });
  for (let i = 0; i < 3; i++)
    h.write("workspace", manual(project.id, "Ready", 8 * 3600));
  const report = await h.read("workspace").json();
  const dashboard = await h
    .read("dashboard?" + new URLSearchParams(dashboardPeriod(new Date())))
    .json();
  assert.equal(dashboard.readyToInvoice.seconds, 24 * 3600);
  assert.equal(report.draftSeconds, 7 * 3600);
  assert.equal(report.groups[0]._sum.durationSeconds, 31 * 3600);
  assert.equal((await h.read("workspace?q=Ready").json()).draftSeconds, 0);
});
test("browser reports and dashboard include all entries, maintain currencies and translate only generated labels", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date(2026, 6, 15, 12) });
  const { h, client, project } = populated();
  for (let n = 0; n < 55; n++)
    h.write(
      "workspace",
      manual(project.id, n === 0 ? "=SUM(1,2)" : "Home", 60),
    );
  const page = await h.read("workspace?completed=true").json();
  assert.equal(page.entries.length, 50);
  assert.equal(page.count, 55);
  const csv = await h.read("workspace?completed=true&export=csv", "de").text();
  assert.match(csv, /Beschreibung/);
  assert.match(csv, /Customer Home/);
  assert.match(csv, /'=SUM/);
  assert.equal(csv.split("\r\n").length, 56);
  const dashboard = await h
    .read("dashboard?" + new URLSearchParams(dashboardPeriod(new Date())), "de")
    .json();
  assert.equal(dashboard.month.entryCount, 55);
  assert.equal(dashboard.month.earnings[0].amountMinor, 5500);
  assert.equal(dashboard.readyToInvoice.count, 55);
  assert.equal(dashboard.month.projectTime.topProjects[0].seconds, 55 * 60);
  h.write("workspace", {
    action: "archive-client",
    id: client.id,
    archived: true,
  });
  const archived = await h
    .read("dashboard?" + new URLSearchParams(dashboardPeriod(new Date())))
    .json();
  assert.equal(archived.month.entryCount, 55);
  assert.deepEqual(archived.month.projectTime, dashboard.month.projectTime);
});
test("profile sections can be saved before business details without changing other sections", () => {
  const h = harness();
  const save = (section: string, fields: unknown) =>
    h.write("business-profile", { section, fields });
  const tax = {
    taxNumber: "Example number",
    vatId: "",
    vatStatus: "REGULAR",
    vatFrequency: "MONTHLY",
  };
  save("tax", tax);
  const initial = h.data.businessProfile!;
  assert.equal(initial.legalName, "");
  assert.equal(initial.paymentTermsDays, 14);
  assert.equal(initial.vatFrequency, "MONTHLY");
  assert.deepEqual(parseWorkspaceBackup(h.data), h.data);
  const billing = {
    currencyCode: "EUR",
    defaultHourlyRate: "84,50",
    paymentTermsDays: 0,
  };
  save("billing", billing);
  save("payment", { accountHolder: "Example", iban: "", bic: "cobadeffxxx" });
  const saved = h.data.businessProfile!;
  assert.deepEqual(saved, {
    ...initial,
    updatedAt: saved.updatedAt,
    currencyCode: "EUR",
    defaultHourlyRateMinor: 8450,
    paymentTermsDays: 0,
    accountHolder: "Example",
    bic: "COBADEFFXXX",
  });
  assert.throws(() => save("tax", { ...tax, legalName: "Unrelated" }));
  assert.throws(() => save("unknown", tax));
  assert.throws(() => save("billing", { ...billing, defaultHourlyRate: "-1" }));
  assert.throws(() => save("payment", { accountHolder: "", iban: "invalid", bic: "" }));
  assert.deepEqual(h.data.businessProfile, saved);
});

test("business profile and historical backups preserve all fields through client mutations", () => {
  const h = harness(exampleBackup());
  assert.deepEqual(parseWorkspaceBackup(h.data), h.data);
  const profile = h.data.businessProfile!;
  const { updatedAt: _, defaultHourlyRateMinor: __, ...input } = profile;
  h.write("business-profile", {
    ...input,
    legalName: "Changed",
    defaultHourlyRate: "0",
    vatFrequency: "YEARLY",
  });
  assert.equal(h.data.businessProfile?.defaultHourlyRateMinor, 0);
  assert.equal(h.data.businessProfile?.vatFrequency, "YEARLY");
  const { vatFrequency: ___, ...oldForm } = input;
  h.write("business-profile", { ...oldForm, defaultHourlyRate: "60" });
  assert.equal(h.data.businessProfile?.vatFrequency, "YEARLY");
});
