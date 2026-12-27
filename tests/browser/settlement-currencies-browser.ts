/**
 * @file Follow a USD credit from Bank to the separate-reporting queue.
 * Check both a new match and a saved DE-2026.3 confirmation in each language.
 */

import assert from "node:assert/strict";
import type { Page } from "playwright-core";
import { translator, type Locale } from "../../src/lib/i18n";
import { unsupportedSettlement } from "../../src/lib/accounting/2026/eligibility";
import { finance } from "../../src/lib/ledger-validation";
import { summary } from "../../src/lib/accounting";
import type { WorkspaceBackup } from "../../src/lib/workspace-backup";

/** A date correction can update payment evidence without confirming the sale. */
export async function checkForeignCredit(
  page: Page,
  locale: Locale,
  snapshot: () => Promise<WorkspaceBackup>,
) {
  const t = translator(locale);
  const original = await snapshot();
  const number = original.invoices[0].issued!.number;
  await page.locator('a.tax-notice[href="/taxes/review"]').click();
  const group = page.locator("#review-separate");
  const row = group.locator(".tax-review-row").filter({ hasText: number });
  await row.waitFor({ state: "attached" });
  if (!(await group.evaluate((node) => node.hasAttribute("open"))))
    await group.locator("summary").click();
  await row.getByText(t(unsupportedSettlement), { exact: true }).waitFor();
  await row.click();
  const drawer = page.locator("dialog.drawer");
  await drawer.getByText(t(unsupportedSettlement), { exact: true }).waitFor();
  await drawer.locator(".conversion-breakdown .conversion-net").waitFor();
  assert.equal(await drawer.locator(".preview-status, .sale-vat-period, .sale-valuation").count(), 0);
  assert.equal(await drawer.getByLabel(t("I use cash-based VAT accounting (Istversteuerung) for these sales.")).count(), 0);
  const confirm = drawer.getByRole("button", { name: t("Complete tax review"), exact: true });
  assert.equal(await confirm.count(), 0);
  await drawer.getByRole("button", { name: t("Done"), exact: true }).click();
  await drawer.waitFor({ state: "hidden" });
  assert.deepEqual(await snapshot(), original);

  await row.click();
  await drawer.locator(".payment-details > summary").click();
  await drawer.getByLabel(t("Original payment received"), { exact: true }).fill("2026-12-09");
  assert.equal(await confirm.count(), 0);
  await drawer.getByRole("button", { name: t("Save for review"), exact: true }).click();
  await drawer.waitFor({ state: "hidden" });
  const saved = await snapshot();
  assert.equal(saved.ledger!.payments[0].date, "2026-12-09");
  assert.deepEqual(saved.ledger!.matches, original.ledger!.matches);
  assert.deepEqual(saved.transactions, original.transactions);
  const [sale] = saved.ledger!.conversions;
  assert.equal(sale.confirmed, false);
  assert.equal(sale.vatDate, original.ledger!.conversions[0].vatDate);
  assert.deepEqual(JSON.parse(saved.ledger!.history.at(-1)!.before).conversion,
    original.ledger!.conversions[0]);
  const report = summary(finance(saved), "");
  assert.deepEqual(report.fields, []);
  assert.deepEqual(report.pending.map((item) => item.reasons), [[unsupportedSettlement]]);
}
