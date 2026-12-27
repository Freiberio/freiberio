/**
 * @file Exercise local report boundaries, page queries and invoice selection
 * with the same workspaceRead data shape used by the unlocked screens.
 */

import assert from "node:assert/strict";
import test from "node:test";
import type { Data, Entry } from "../../src/lib/types";
import { workspaceRead } from "../../src/lib/vault/workspace";
import {
  emptyFilters,
  invoiceSelectionClient,
  localMidnight,
  reportDates,
  workspaceQuery,
} from "../../src/lib/workspace-time";
import { exampleBackup } from "../fixtures/workspace-backup";

test("report shortcuts run from the local Monday or first of the month through today", () => {
  const sunday = new Date(2026, 2, 1, 23, 45);
  assert.deepEqual(reportDates("week", sunday), {
    from: "2026-02-23",
    to: "2026-03-01",
  });
  assert.deepEqual(reportDates("month", sunday), {
    from: "2026-03-01",
    to: "2026-03-01",
  });
  assert.deepEqual(reportDates("all", sunday), { from: "", to: "" });
  const { query, weekStart } = workspaceQuery(
    "reports",
    2,
    emptyFilters,
    sunday,
  );
  const params = new URLSearchParams(query);
  assert.equal(weekStart, new Date(2026, 1, 23).getTime());
  assert.equal(params.get("week"), new Date(weekStart).toISOString());
  assert.equal(params.get("today"), new Date(2026, 2, 1).toISOString());
  assert.equal(params.get("page"), "2");
  assert.ok(!params.has("from") && !params.has("to"));
});

test("Reports and Tracker agree on local midnight across both clock-change Sundays", () => {
  const zone = process.env.TZ;
  process.env.TZ = "Europe/Berlin";
  try {
    for (const [date, from, to] of [
      ["2026-03-29", "2026-03-28T23:00:00.000Z", "2026-03-29T22:00:00.000Z"],
      ["2026-10-25", "2026-10-24T22:00:00.000Z", "2026-10-25T23:00:00.000Z"],
    ]) {
      const { query } = workspaceQuery("reports", 1, {
        ...emptyFilters,
        from: date,
        to: date,
      });
      const params = new URLSearchParams(query);
      assert.equal(params.get("from"), from);
      assert.equal(params.get("to"), to);

      const start = Date.parse(from);
      const next = Date.parse(to);
      const tracker = (time: number) =>
        workspaceQuery("tracker", 2, emptyFilters, localMidnight(time));
      const sunday = tracker(start);
      assert.equal(new URLSearchParams(sunday.query).get("today"), from);
      assert.deepEqual(tracker(next - 1), sunday);

      const monday = tracker(next);
      const boundaries = new URLSearchParams(monday.query);
      assert.equal(boundaries.get("today"), to);
      assert.equal(boundaries.get("week"), to);
      assert.equal(monday.weekStart, next);
      assert.equal(boundaries.get("page"), "2");
    }
  } finally {
    if (zone === undefined) delete process.env.TZ;
    else process.env.TZ = zone;
  }
});

test("Reports alone uses the filters and Tracker alone requests completed time", () => {
  const filters = {
    ...emptyFilters,
    q: "A&B + C",
    client: "studio",
    project: "one",
    status: "BILLED",
    from: "invalid",
  };
  const report = new URLSearchParams(
    workspaceQuery("reports", 1, filters).query,
  );
  assert.equal(report.get("q"), filters.q);
  assert.equal(report.get("client"), filters.client);
  assert.equal(report.get("project"), filters.project);
  assert.equal(report.get("status"), filters.status);
  assert.ok(
    !report.has("from") && !report.has("completed") && !report.has("bank"),
  );
  for (const tab of [
    "tracker",
    "projects",
    "bank",
    "taxes",
    "expenses",
  ] as const) {
    const { query, financePage } = workspaceQuery(tab, 1, filters);
    const params = new URLSearchParams(query);
    for (const key of Object.keys(filters)) assert.ok(!params.has(key));
    assert.equal(params.has("completed"), tab === "tracker");
    assert.equal(financePage, ["bank", "taxes", "expenses"].includes(tab));
    assert.equal(params.has("bank"), financePage);
  }
});

test("invoice staging needs all selected entries to be completed, unreserved and Billable for one client and currency", async () => {
  const data: Data = await workspaceRead(
    exampleBackup(),
    new URLSearchParams(),
    "en",
  ).json();
  const reserved = data.entries[0];
  const first = { ...reserved, invoiceLine: null };
  const other = {
    ...first,
    id: "second",
    projectId: "another",
    project: { ...first.project, id: "another" },
  };
  const ids = [other.id, first.id];
  assert.equal(
    invoiceSelectionClient([first, other], ids),
    first.project.clientId,
  );
  assert.equal(invoiceSelectionClient([first, other], []), undefined);
  assert.equal(invoiceSelectionClient([first], ids), undefined);
  assert.equal(invoiceSelectionClient([reserved], [reserved.id]), undefined);
  for (const entry of [
    { ...other, status: "BILLED" },
    { ...other, status: "NON_BILLABLE" },
    { ...other, endedAt: null, durationSeconds: null },
    { ...other, project: { ...other.project, clientId: "another-client" } },
    { ...other, project: { ...other.project, currencyCode: "EUR" } },
  ] satisfies Entry[]) {
    assert.equal(invoiceSelectionClient([first, entry], ids), undefined);
  }
});
