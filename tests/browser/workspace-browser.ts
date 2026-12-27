/**
 * @file Exercise loading, Tracker selection, read-only reports and competing edits
 * using the disposable store in timer-browser.ts. Run with WORKSPACE_TEST=1.
 */

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import type { Page } from "playwright-core";
import { translator, type Locale } from "../../src/lib/i18n";
import { hours } from "../../src/lib/types";
import {
  retryEditMessage,
  staleProfileMessage,
  staleRecordMessage,
  type VaultEnvelope,
} from "../../src/lib/vault/format";
import type { WorkspaceBackup } from "../../src/lib/workspace-backup";
import { switchLanguage } from "./language-browser";
import { goToSection } from "./workspace-navigation";

/** Keep the reserved entry on page one. The second page has two unreserved rows. */
export function addReportEntries(backup: WorkspaceBackup) {
  for (let i = 0; i < 51; i++) {
    const start = Date.UTC(2026, 10, 2, 10, i);
    backup.entries.push({
      ...backup.entries[0],
      id: "minute-" + i,
      description: "Studio minute " + i,
      startedAt: new Date(start).toISOString(),
      endedAt: new Date(start + 60_000).toISOString(),
      durationSeconds: 60,
      invoiceLineId: null,
    });
  }
}

/** Tracker fills the standard workspace even when Home would stop at 1,200px. */
async function checkTrackerWidth(page: Page) {
  const original = page.viewportSize()!;
  for (const width of [2160, original.width]) {
    await page.setViewportSize({ ...original, width });
    const layout = await page.getByRole("main").evaluate((main) => {
      const style = getComputedStyle(main);
      const workspace = Math.min(main.parentElement!.clientWidth, 1640);
      const available =
        workspace -
        parseFloat(style.paddingLeft) -
        parseFloat(style.paddingRight);
      return {
        available,
        bar: main.querySelector(".entry-bar")!.getBoundingClientRect().width,
        entries: main.querySelector(".day-group")!.getBoundingClientRect()
          .width,
        overflow: document.documentElement.scrollWidth > window.innerWidth,
      };
    });
    assert.equal(layout.bar, layout.available, `Tracker bar at ${width}px`);
    assert.equal(
      layout.entries,
      layout.available,
      `Tracker entries at ${width}px`,
    );
    assert.equal(layout.overflow, false, `Tracker overflow at ${width}px`);
  }
}

/** Keep the same mounted Tracker and unsaved work across both local boundaries. */
async function checkTrackerRollover(page: Page, locale: Locale) {
  const t = translator(locale);
  const description = page.getByLabel(t("Work description"), { exact: true });
  const totals = page.locator(".tracker-summary strong");

  async function expectTotals(today: number, week: number) {
    const expected = [hours(today, locale), hours(week, locale)];
    for (const [index, value] of expected.entries()) {
      await totals
        .nth(index)
        .filter({ hasText: value })
        .waitFor({ timeout: 5000 });
    }
    assert.deepEqual(await totals.allTextContents(), expected);
  }

  await expectTotals(3601, 3601);
  await description.fill("Unsaved work");
  // The clock tick alone should update Today, even before a manual refresh.
  await page.clock.setSystemTime(new Date("2026-12-01T23:01:00Z"));
  await expectTotals(0, 3601);

  // Simulate returning to a sleeping tab just after midnight on Monday.
  await page.clock.setSystemTime(new Date("2026-12-06T23:01:00Z"));
  await page.evaluate(() => {
    document.dispatchEvent(new Event("visibilitychange"));
    window.dispatchEvent(new Event("focus"));
  });
  await expectTotals(0, 0);
  const refreshed = page.waitForResponse("**/api/vault");
  await page.getByRole("button", { name: t("Refresh workspace") }).click();
  await refreshed;
  await expectTotals(0, 0);
  assert.equal(await description.inputValue(), "Unsaved work");
  await description.clear();
}

/** A slow Sunday save must not restore last week's totals on Monday. */
async function checkPendingStop(page: Page, locale: Locale) {
  const t = translator(locale);
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const totals = page.locator(".tracker-summary strong");
  const empty = [hours(0, locale), hours(0, locale)];

  await page.clock.setSystemTime(new Date("2026-12-13T21:59:00Z"));
  await goToSection(page, "/tracker");
  await button(t("Timer mode")).click();
  await page
    .getByLabel(t("Work description"), { exact: true })
    .fill("Sunday work");
  await page.getByLabel(t("Project for time entry"), { exact: true }).click();
  await page.getByRole("option", { name: /Example work/ }).click();
  await button(t("Start")).click();
  await button(t("Stop")).waitFor();
  await page.clock.setSystemTime(new Date("2026-12-13T22:59:30Z"));
  await totals.first().filter({ hasText: hours(3600, locale) }).waitFor();

  const release = Promise.withResolvers<void>();
  await page.route("**/api/vault", async (route) => {
    if (route.request().method() === "PUT") await release.promise;
    await route.fallback();
  });
  try {
    const pending = page.waitForRequest(
      (request) =>
        request.method() === "PUT" && request.url().endsWith("/api/vault"),
    );
    await button(t("Stop")).click();
    await pending;
    await page.clock.setSystemTime(new Date("2026-12-13T23:01:00Z"));
    // Let Monday's debounced read join the queue behind Sunday's PUT.
    await page.getByText(t("Updating…"), { exact: true }).waitFor();
    await page.clock.runFor(300);
    assert.deepEqual(await totals.allTextContents(), empty);
  } finally {
    release.resolve();
  }
  await button("Sunday work").waitFor();
  await page.unroute("**/api/vault");
  assert.deepEqual(await totals.allTextContents(), empty);
}

/** Hold the first Bank read so the loading check is independent of network speed. */
async function checkWorkspaceRetry(page: Page, locale: Locale) {
  const t = translator(locale);
  const main = page.getByRole("main");
  const loading = main.getByText(t("Loading workspace…"), { exact: true });
  const error = "Could not load your workspace.";
  const failure = Promise.withResolvers<void>();
  await page.route("**/api/vault", async (route) => {
    await failure.promise;
    await route.fulfill({ status: 503, json: { error } });
  });
  try {
    await goToSection(page, "/bank");
    await loading.waitFor();
  } finally {
    failure.resolve();
  }
  await main
    .getByRole("alert")
    .filter({ hasText: t(error) })
    .waitFor();
  assert.equal(await loading.count(), 0);

  await page.unroute("**/api/vault");
  await page.getByRole("button", { name: t("Refresh workspace") }).click();
  await main.getByRole("heading", { name: t("Bookkeeping") }).waitFor();
  assert.equal(await loading.count(), 0);
}

async function checkReports(page: Page, locale: Locale) {
  const t = translator(locale);
  const table = page.locator(".report-table");
  const rows = table.locator(".entry-row");
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });

  await goToSection(page, "/reports");
  await rows.first().waitFor();
  assert.equal(await rows.count(), 50);
  // Include hidden mobile menus and disabled controls in the check.
  assert.equal(await table.locator("button, input, [role=button]").count(), 0);
  assert.equal(await page.locator(".bulk-toolbar").count(), 0);
  assert.equal(await page.locator(".project-breakdown").count(), 0);
  assert.equal(await button(t("Create invoice")).count(), 0);
  const layout = await rows.first().evaluate((row) => {
    const boxes = Array.from(
      row.querySelectorAll(".status-badge, .entry-times > span, .duration"),
      (item) => item.getBoundingClientRect(),
    );
    return {
      count: boxes.length,
      oneLine: Math.max(...boxes.map((box) => box.top)) <
        Math.min(...boxes.map((box) => box.bottom)),
      fits: row.scrollWidth <= row.clientWidth,
    };
  });
  assert.deepEqual(layout, { count: 4, oneLine: true, fits: true });
  const draft = rows.first().getByRole("link", { name: t("In draft invoice"), exact: true });
  assert.equal(await draft.getAttribute("href"), "/invoices/invoice-1");
  assert.equal(
    await page.locator(".report-cards .metric strong").first().innerText(),
    hours(3601 + 51 * 60, locale),
  );

  await button(t("Next page")).click();
  await page.getByText("Studio minute 0", { exact: true }).waitFor();
  assert.equal(await rows.count(), 2);

  // An inclusive local date picks all 51 minutes, even when exporting from page two.
  await page.locator(".report-extra summary").click();
  await page.getByLabel(t("From"), { exact: true }).fill("2026-11-02");
  await page.getByLabel(t("To"), { exact: true }).fill("2026-11-02");
  await page.getByText("Studio minute 50", { exact: true }).waitFor();
  await page
    .getByText("Saved description", { exact: true })
    .waitFor({ state: "hidden" });
  assert.equal(
    await page.locator(".report-cards .metric strong").first().innerText(),
    hours(51 * 60, locale),
  );
  await button(t("Next page")).click();
  await page.getByText("Studio minute 0", { exact: true }).waitFor();
  assert.equal(await rows.count(), 1);
  const download = page.waitForEvent("download");
  await button(t("Export CSV")).click();
  const file = await download;
  assert.equal(file.suggestedFilename(), "freiberio-report.csv");
  const csv = await readFile(await file.path(), "utf8");
  assert.equal(csv.match(/Studio minute /g)?.length, 51);
  assert.doesNotMatch(csv, /Saved description/);
  assert.equal(await table.locator("button, input, [role=button]").count(), 0);
  await button(t("All time")).click();
  await page.getByText("Saved description", { exact: true }).waitFor();
}

/** Bulk edits can include unlinked Billed and Non-billable time. Invoices cannot. */
async function checkTrackerSelection(page: Page, locale: Locale) {
  const t = translator(locale);
  const rows = page.locator(".entry-row");
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const selectAll = page.getByLabel(
    t("Select all completed entries on this page"),
  );
  const invoice = button(t("Create invoice"));
  const error = page.getByRole("main").getByRole("alert");

  await goToSection(page, "/tracker");
  await selectAll.check();
  assert.equal(await rows.count(), 50);
  assert.equal(await rows.locator(".row-check:checked").count(), 49);
  assert.ok(await rows.first().locator(".row-check").isDisabled());
  assert.ok(await invoice.isEnabled());
  await button(t("Next page")).click();
  const minute = rows.filter({ hasText: "Studio minute 0" });
  await minute.waitFor();
  assert.equal(await rows.count(), 2);
  assert.equal(await invoice.count(), 0);
  assert.ok(!(await selectAll.isChecked()));
  await selectAll.check();
  await button(t("Clear selection ({count})", { count: 2 })).click();
  assert.equal(await rows.locator(".row-check:checked").count(), 0);

  const checkbox = minute.locator(".row-check");
  await checkbox.check();
  await button(t("Non-billable")).click();
  await minute.getByText(t("Non-billable"), { exact: true }).waitFor();
  await checkbox.check();
  assert.ok(await invoice.isDisabled());
  await button(t("Mark billable")).click();
  await minute.getByText(t("Billable"), { exact: true }).waitFor();
  await checkbox.check();
  assert.ok(await invoice.isEnabled());

  // A refused write must leave the page selection available for retry.
  await page.route("**/api/vault", (route) =>
    route.request().method() === "PUT"
      ? route.fulfill({ status: 503, json: { error: "Unable to save." } })
      : route.fallback(),
  );
  await button(t("Mark billed")).click();
  await error.filter({ hasText: t("Unable to save.") }).waitFor();
  assert.ok(await checkbox.isChecked());
  await page.unroute("**/api/vault");
  await button(t("Mark billed")).click();
  await minute.getByText(t("Billed"), { exact: true }).waitFor();
  assert.equal(await error.count(), 0);
  assert.ok(!(await checkbox.isChecked()));
  await selectAll.check();
  assert.ok(await invoice.isDisabled());
  assert.equal(await rows.locator(".row-check:checked").count(), 2);
}

async function unlock(tab: Page, locale: Locale, secret: string) {
  const t = translator(locale);
  await tab.getByLabel(t("Recovery key"), { exact: true }).fill(secret);
  await tab
    .getByLabel(t("Remember an encrypted key on this device"), { exact: true })
    .uncheck();
  await tab
    .getByRole("button", { name: t("Unlock workspace"), exact: true })
    .click();
  await tab
    .getByRole("button", { name: t("Lock workspace"), exact: true })
    .waitFor();
}

/** A confirmed reload may discard only the selected section of the profile. */
async function checkProfileConflict(page: Page, other: Page, locale: Locale) {
  const t = translator(locale);
  const city = (tab: Page) => tab.locator('input[name="city"]');
  const save = (tab: Page) =>
    tab.getByRole("button", { name: t("Save business details"), exact: true });
  const billing = page.locator(
    '.profile-tabs a[href="/business-profile/billing"]',
  );
  const details = page.locator('.profile-tabs a[href="/business-profile"]');
  const terms = page.locator('input[name="paymentTermsDays"]');
  await goToSection(page, "/business-profile");
  await goToSection(other, "/business-profile");
  await city(page).fill("First city");
  await billing.click();
  await terms.fill("28");
  await details.click();
  await city(other).fill("Second city");
  await save(other).click();
  await other.locator(".profile-panel").getByText(t("Changes saved")).waitFor();

  // A refresh updates the shared snapshot while both section drafts stay open.
  const refreshed = page.waitForResponse("**/api/vault");
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await refreshed;
  await save(page).click();
  const panel = page.locator(".profile-panel");
  await panel
    .getByRole("alert")
    .filter({ hasText: t(staleProfileMessage) })
    .waitFor();
  assert.equal(await city(page).inputValue(), "First city");
  const reload = panel.getByRole("button", { name: t("Reload this section") });
  page.once("dialog", (dialog) => dialog.dismiss());
  await reload.click();
  assert.equal(await city(page).inputValue(), "First city");
  page.once("dialog", (dialog) => dialog.accept());
  await reload.click();
  await panel.getByText(t("Loading…")).first().waitFor({ state: "hidden" });
  assert.equal(await city(page).inputValue(), "Second city");
  await billing.click();
  assert.equal(await terms.inputValue(), "28");
  await panel.getByRole("button", { name: t("Save billing defaults") }).click();
  await panel.getByText(t("Changes saved")).waitFor();
  await goToSection(page, "/clients");
}

/** Hold one read across a lock. Let the independent unlock request through. */
async function checkQueuedEdit(
  page: Page,
  other: Page,
  locale: Locale,
  secret: string,
  current: () => VaultEnvelope,
) {
  const t = translator(locale);
  const edit = page.getByRole("button", {
    name: t("Edit client {name}", { name: "Third studio" }),
    exact: true,
  });
  const name = page.locator('dialog input[name="name"]');
  const save = page
    .getByRole("dialog")
    .getByRole("button", { name: t("Save changes"), exact: true });
  await edit.click();
  await name.fill("Queued studio");
  const before = current().revision;
  const release = Promise.withResolvers<void>();
  let held = false;
  let writes = 0;
  await page.route("**/api/vault", async (route) => {
    if (route.request().method() === "PUT") writes++;
    else if (!held) {
      held = true;
      await release.promise;
    }
    await route.fallback();
  });
  try {
    try {
      const requested = page.waitForRequest("**/api/vault");
      await page.evaluate(() => window.dispatchEvent(new Event("focus")));
      await requested;
      await save.click();
      await page
        .getByRole("dialog")
        .getByRole("button", { name: t("Saving…") })
        .waitFor();
      await other
        .getByRole("button", { name: t("Lock workspace"), exact: true })
        .click();
      await unlock(page, locale, secret);
      assert.equal(writes, 0);
    } finally {
      release.resolve();
    }
    // Rendering the directory requires a read behind the retired command.
    await page.locator(".client-card h2").first().waitFor();
    assert.equal(writes, 0);
    assert.equal(current().revision, before);
    await edit.click();
    await name.fill("Fresh studio");
    await save.click();
    await page.getByRole("dialog").waitFor({ state: "hidden" });
    assert.equal(writes, 1);
    assert.equal(current().revision, before + 1);
  } finally {
    await page.unroute("**/api/vault");
  }
}

/** The November minutes remain reachable before December's first entry ends. */
async function checkProjectTime(page: Page, locale: Locale) {
  const t = translator(locale);
  await page.clock.setSystemTime(new Date("2026-12-01T10:30:00Z"));
  await goToSection(page, "/");
  const chart = page.getByRole("region", { name: t("Time by project") });
  const projects = chart.getByRole("group", { name: t("Project time period") });
  const earnings = page.getByRole("group", { name: t("Earnings period") });
  const total = chart.locator(".bar-row strong");
  await chart.getByText(t("No completed time this month.")).waitFor();
  assert.equal(await chart.locator("summary").count(), 0);
  await projects.getByRole("button", { name: t("This year") }).click();
  assert.equal(await total.innerText(), hours(51 * 60, locale));
  assert.equal(
    await earnings.getByRole("button", { pressed: true }).innerText(),
    t("This month"),
  );

  await page.clock.setSystemTime(new Date("2026-12-06T23:01:00Z"));
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await total.filter({ hasText: hours(3601 + 51 * 60, locale) }).waitFor();
  await earnings.getByRole("button", { name: t("This year") }).click();
  await projects.getByRole("button", { name: t("This month") }).click();
  assert.equal(await total.innerText(), hours(3601, locale));
  assert.equal(
    await earnings.getByRole("button", { pressed: true }).innerText(),
    t("This year"),
  );
}

/** Protect both an old envelope and an old form on a refreshed envelope. */
export async function checkWorkspace(
  page: Page,
  locale: Locale,
  secret: string,
  current: () => VaultEnvelope,
  read: () => Promise<WorkspaceBackup>,
) {
  const t = translator(locale);
  page.setDefaultTimeout(15_000);
  await page.locator(".entry-row").first().waitFor();
  if (locale === "de") await switchLanguage(page, locale);
  await checkTrackerWidth(page);
  const revision = current().revision;
  await checkTrackerRollover(page, locale);
  assert.equal(current().revision, revision);
  await checkReports(page, locale);
  await checkProjectTime(page, locale);
  assert.equal(current().revision, revision);
  await checkTrackerSelection(page, locale);
  const billed = (await read()).entries.filter((e) => e.status === "BILLED");
  assert.deepEqual(
    billed.map((e) => e.id),
    ["minute-0"],
  );

  await goToSection(page, "/clients");
  const other = await page.context().newPage();
  await other.goto(page.url());
  await unlock(other, locale, secret);

  const edit = (tab: Page, name: string) =>
    tab
      .getByRole("button", {
        name: t("Edit client {name}", { name }),
        exact: true,
      })
      .click();
  const save = (tab: Page) =>
    tab
      .getByRole("dialog")
      .getByRole("button", { name: t("Save changes"), exact: true })
      .click();
  const rename = async (before: string, after: string) => {
    await edit(other, before);
    await other.locator('dialog input[name="name"]').fill(after);
    await save(other);
    await other.getByRole("dialog").waitFor({ state: "hidden" });
  };
  await edit(page, "Home");
  const notes = page.locator('dialog textarea[name="notes"]');
  await notes.fill("Edited in the first tab");

  // Give the first tab the old envelope for every read until its first save.
  // PUTs still reach the shared revision check in the host runner.
  const initial = current();
  await page.route("**/api/vault", (route) =>
    route.request().method() === "GET"
      ? route.fulfill({
          json: { workspaceId: initial.workspaceId, envelope: initial },
        })
      : route.fallback(),
  );
  await rename("Home", "Second studio");
  await save(page);
  await page
    .getByRole("alert")
    .filter({ hasText: t(retryEditMessage) })
    .waitFor();
  assert.equal(await notes.inputValue(), "Edited in the first tab");
  assert.equal((await read()).clients[0].name, "Second studio");

  // A real storage notification now allows the list to advance under the open form.
  await page.unroute("**/api/vault");
  await rename("Second studio", "Third studio");
  await page
    .locator(".client-card h2")
    .filter({ hasText: "Third studio" })
    .waitFor();
  assert.equal(
    await page.locator('dialog input[name="name"]').inputValue(),
    "Home",
  );
  assert.equal(await notes.inputValue(), "Edited in the first tab");
  let writes = 0;
  await page.route("**/api/vault", (route) => {
    if (route.request().method() === "PUT") writes++;
    return route.fallback();
  });
  await save(page);
  await page
    .getByRole("dialog")
    .getByRole("alert")
    .filter({ hasText: t(staleRecordMessage) })
    .waitFor();
  const draft = await notes.inputValue();
  assert.equal(draft, "Edited in the first tab");
  assert.equal((await read()).clients[0].name, "Third studio");
  assert.equal(current().revision, initial.revision + 2);
  assert.equal(writes, 0);
  await page.unroute("**/api/vault");

  // Reopen the current record and deliberately reapply the retained note.
  await page
    .getByRole("dialog")
    .getByRole("button", { name: t("Cancel") })
    .click();
  await edit(page, "Third studio");
  await notes.fill(draft);
  await save(page);
  await page.getByRole("dialog").waitFor({ state: "hidden" });
  const client = (await read()).clients[0];
  assert.equal(client.notes, "Edited in the first tab");
  assert.equal(client.name, "Third studio");
  assert.equal(current().revision, initial.revision + 3);
  await checkProfileConflict(page, other, locale);
  const profile = (await read()).businessProfile!;
  assert.equal(profile.city, "Second city");
  assert.equal(profile.paymentTermsDays, 28);
  await checkQueuedEdit(page, other, locale, secret, current);
  assert.equal((await read()).clients[0].name, "Fresh studio");
  await other.close();
  await checkWorkspaceRetry(page, locale);
  await checkPendingStop(page, locale);
}
