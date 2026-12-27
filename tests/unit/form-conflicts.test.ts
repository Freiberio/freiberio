/**
 * @file Cases where a refresh can advance the unlocked snapshot under a form.
 * See vault-client.test.ts for ordering and workspace-browser.ts for recovery.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { sectionValues, toDraft } from "../../src/lib/profile-draft";
import { checkForm } from "../../src/lib/vault/form-conflicts";
import {
  staleProfileMessage,
  staleRecordMessage,
} from "../../src/lib/vault/format";
import { writeData } from "../../src/lib/vault/data";
import { exampleBackup } from "../fixtures/workspace-backup";

const workspace = "/api/workspace";
const profile = "/api/business-profile";
const staleRecord = { status: 409, message: staleRecordMessage };
const staleSection = { status: 409, message: staleProfileMessage };

test("client and project edits compare saved fields only, including zero rates and missing baselines", () => {
  const data = exampleBackup();
  const client = data.clients[0];
  const project = data.projects[0];
  const editClient = {
    action: "save-client",
    id: client.id,
    original: { ...client, _count: { projects: 0 } },
  };
  const editProject = {
    action: "save-project",
    id: project.id,
    original: { ...project, client: { ...client }, _count: { entries: 0 } },
  };
  checkForm(data, workspace, editClient);
  checkForm(data, workspace, editProject);
  assert.throws(
    () => checkForm(data, workspace, { ...editClient, original: undefined }),
    staleRecord,
  );
  client.hourlyRateMinor = null;
  assert.throws(() => checkForm(data, workspace, editClient), staleRecord);
  // A changed parent and entry count do not rewrite any project fields.
  checkForm(data, workspace, editProject);
  project.currencyCode = "EUR";
  assert.throws(() => checkForm(data, workspace, editProject), staleRecord);
  checkForm(data, workspace, { action: "save-project", name: "Another job" });
  checkForm(data, workspace, { action: "save-client", name: "Another client" });
});

test("editing and deleting check the opened time entry even when timestamps match", () => {
  const data = exampleBackup();
  const row = data.entries[0];
  row.invoiceLineId = null;
  const original = { ...row };
  for (const action of ["edit-entry", "delete-entry"]) {
    const input = { action, id: row.id, original };
    checkForm(data, workspace, input);
    row.status = "BILLED";
    assert.throws(() => checkForm(data, workspace, input), staleRecord);
    row.status = original.status;
  }
});

test("a running timer start edit only replaces the instant it opened", () => {
  const data = exampleBackup();
  const row = data.entries[0];
  row.invoiceLineId = null;
  row.endedAt = null;
  row.durationSeconds = null;
  const input = {
    action: "set-start",
    id: row.id,
    originalStart: row.startedAt,
  };
  row.description = "Changed in another tab";
  checkForm(data, workspace, input);
  row.startedAt = "2026-12-01T10:00:00.001Z";
  assert.throws(() => checkForm(data, workspace, input), staleRecord);
  const original = { ...row };
  row.endedAt = "2026-12-01T11:00:00.001Z";
  row.durationSeconds = 3600;
  assert.throws(
    () =>
      checkForm(data, workspace, {
        action: "edit-entry",
        id: row.id,
        original,
      }),
    staleRecord,
  );
});

test("profile edits use the selected date and section, including scheduled settings", () => {
  const data = exampleBackup();
  const current = data.businessProfile!;
  const draft = toDraft({ ...current, currencyCode: "GBP" });
  const original = sectionValues(draft, "tax");
  const input = { section: "tax", original, effectiveFrom: "2026-09-01" };
  const changed = writeData(data, profile, {
    section: "tax",
    effectiveFrom: input.effectiveFrom,
    fields: { ...original, vatFrequency: "YEARLY" },
  }).backup;
  assert.throws(() => checkForm(changed, profile, input), staleSection);
  const before = { ...input, effectiveFrom: "2026-08-31" };
  checkForm(changed, profile, before);
  // A full-year edit would also touch later snapshots, even if the selected
  // day still shows precisely the fields that the other tab opened.
  const annual = { ...before, annualFrequency: true, originalTaxHistory: current.history?.tax };
  checkForm(data, profile, annual);
  assert.throws(() => checkForm(changed, profile, annual), staleSection);
  checkForm(changed, profile, {
    section: "details",
    original: sectionValues(draft, "details"),
  });
  checkForm(changed, profile, {
    section: "payment",
    original: sectionValues(draft, "payment"),
  });
  changed.businessProfile!.accountHolder = "New name";
  assert.throws(
    () =>
      checkForm(changed, profile, {
        section: "payment",
        original: sectionValues(draft, "payment"),
      }),
    staleSection,
  );
});

test("billing checks the sequence by value even if another tab issued an invoice", () => {
  const data = exampleBackup();
  const current = data.businessProfile!;
  const original = sectionValues(
    toDraft({ ...current, currencyCode: "GBP" }),
    "billing",
  );
  const input = { section: "billing", original };
  checkForm(data, profile, input);
  current.numbering = { next: 1, digits: 4, year: true, prefix: "INV" };
  checkForm(data, profile, input);
  current.numbering.next++;
  assert.throws(() => checkForm(data, profile, input), staleSection);
});
