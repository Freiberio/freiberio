/**
 * @file Exercise loading, Tracker layout, reports and competing client edits
 * using the disposable store in timer-browser.ts. Run with WORKSPACE_TEST=1.
 */

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import type { Page } from "playwright-core";
import { translator, type Locale } from "../../src/lib/i18n";
import {
  conflictMessage,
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
        entries: main.querySelector(".day-group")!.getBoundingClientRect().width,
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
  await main.getByRole("alert").filter({ hasText: t(error) }).waitFor();
  assert.equal(await loading.count(), 0);

  await page.unroute("**/api/vault");
  await page.getByRole("button", { name: t("Refresh workspace") }).click();
  await main.getByRole("heading", { name: t("Bookkeeping") }).waitFor();
  assert.equal(await loading.count(), 0);
}

async function checkReports(page: Page, locale: Locale) {
  const t = translator(locale);
  const rows = page.locator(".entry-row");
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const selectAll = page.getByLabel(
    t("Select all completed entries on this page"),
  );
  const invoice = button(t("Create invoice"));
  const error = page.getByRole("main").getByRole("alert");

  await goToSection(page, "/reports");
  await rows.first().waitFor();
  assert.equal(await rows.count(), 50);
  await selectAll.check();
  assert.equal(await rows.locator(".row-check:checked").count(), 49);
  assert.ok(await rows.first().locator(".row-check").isDisabled());
  assert.ok(await invoice.isEnabled());

  await button(t("Next page")).click();
  await page.getByText("Studio minute 0", { exact: true }).waitFor();
  assert.equal(await rows.count(), 2);
  assert.equal(await invoice.count(), 0);
  await selectAll.check();

  // An inclusive local date picks all 51 minutes, even when exporting from page two.
  await page.locator(".report-extra summary").click();
  await page.getByLabel(t("From"), { exact: true }).fill("2026-11-02");
  await page.getByLabel(t("To"), { exact: true }).fill("2026-11-02");
  await page.getByText("Studio minute 50", { exact: true }).waitFor();
  await page
    .getByText("Saved description", { exact: true })
    .waitFor({ state: "hidden" });
  assert.equal(await invoice.count(), 0);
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

  await selectAll.check();
  // A refused write must leave the page selection available for retry.
  await page.route("**/api/vault", (route) =>
    route.request().method() === "PUT"
      ? route.fulfill({ status: 503, json: { error: "Unable to save." } })
      : route.fallback(),
  );
  await button(t("Mark billed")).click();
  await error.filter({ hasText: t("Unable to save.") }).waitFor();
  assert.ok(await selectAll.isChecked());
  await page.unroute("**/api/vault");
  await button(t("Mark billed")).click();
  await rows.getByText(t("Billed"), { exact: true }).waitFor();
  assert.equal(await error.count(), 0);
  assert.ok(!(await selectAll.isChecked()));
  await selectAll.check();
  assert.ok(await invoice.isDisabled());
  await button(t("All time")).click();
  await page.getByText("Saved description", { exact: true }).waitFor();
  assert.equal(await invoice.count(), 0);
}

/**
 * Compare an old revision with an old form on a refreshed revision. The latter
 * currently overwrites a rename. Change that expectation with the eventual fix.
 * See docs/codebase-review.md#confirmed-lost-edit-in-two-tabs.
 */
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
  await checkReports(page, locale);
  const billed = (await read()).entries.filter((e) => e.status === "BILLED");
  assert.deepEqual(
    billed.map((e) => e.id),
    ["minute-0"],
  );

  await goToSection(page, "/clients");
  const other = await page.context().newPage();
  await other.goto(page.url());
  await other.getByLabel(t("Recovery key"), { exact: true }).fill(secret);
  await other
    .getByLabel(t("Remember an encrypted key on this device"), { exact: true })
    .uncheck();
  await other
    .getByRole("button", { name: t("Unlock workspace"), exact: true })
    .click();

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
    .filter({ hasText: t(conflictMessage) })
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
  await save(page);
  await page.getByRole("dialog").waitFor({ state: "hidden" });
  const client = (await read()).clients[0];
  assert.equal(client.notes, "Edited in the first tab");
  assert.equal(client.name, "Home");
  assert.equal(current().revision, initial.revision + 3);
  await other.close();
  await checkWorkspaceRetry(page, locale);
}
