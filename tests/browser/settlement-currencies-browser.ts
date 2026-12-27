/**
 * @file Exercise full conversions into EUR and retained foreign balances
 * in both languages. Read saved values from the encrypted browser fixture.
 */

import assert from "node:assert/strict";
import type { Page } from "playwright-core";
import { translator, type Locale } from "../../src/lib/i18n";
import { unsupportedSettlement } from "../../src/lib/accounting/2026/eligibility";
import { finance } from "../../src/lib/ledger-validation";
import { summary } from "../../src/lib/accounting";
import type { WorkspaceBackup } from "../../src/lib/workspace-backup";

/** Check a monthly USD suggestion and a manually evidenced KWD rate. */
export async function checkConvertedReceipt(
  page: Page,
  locale: Locale,
  snapshot: () => Promise<WorkspaceBackup>,
) {
  const t = translator(locale);
  const original = await snapshot();
  const number = original.invoices[0].issued!.number;
  const currency = original.invoices[0].currencyCode;
  const manual = currency === "KWD";
  await page.locator('a.tax-notice[href="/taxes/review"]').click();
  const row = page.locator(".tax-review-row").filter({ hasText: number });
  await row.waitFor({ state: "attached" });
  const group = page.locator(".review-group:not([open])").filter({ has: row });
  if (await group.count()) await group.locator("summary").click();
  await row.click();
  const drawer = page.locator("dialog.drawer");
  const vat = drawer.locator(".sale-valuation").first();
  const confirm = drawer.getByRole("button", { name: t("Complete tax review"), exact: true });
  const checked = drawer.getByLabel(t("I’ve checked the figures. This conversion covers only invoice {number}.", { number }));
  if (manual) {
    await vat.getByText(t("No BMF monthly rate is listed for this currency. Enter a documented rate for the VAT date.")).waitFor();
    assert.equal(await confirm.count(), 0);
    assert.equal(await vat.getByLabel(t("Valuation date")).inputValue(), "2026-12-01");
    await vat.getByLabel(t("Exchange rate"), { exact: true }).fill(locale === "de" ? "0,32" : "0.32");
    assert.equal(await checked.count(), 0);
    await vat.getByLabel(t("Rate source")).fill("Example bank rate sheet");
    await checked.waitFor();
    // Both events are in December, but a daily quote cannot follow a
    // change of VAT day. Returning to the original event keeps the input.
    const event = drawer.getByRole("combobox", { name: t("VAT valuation date") });
    await event.selectOption("2026-12-10");
    assert.equal(await checked.count(), 0);
    await event.selectOption("2026-12-01");
    assert.equal(await vat.getByLabel(t("Rate source")).inputValue(), "Example bank rate sheet");
  } else {
    await vat.locator(".valuation-comparison").filter({ hasText: "USD" }).waitFor();
  }
  await checked.waitFor();
  // An edited draft hides confirmation until reviewed. An untouched
  // suggestion keeps its disabled confirmation beside “Finish later”.
  if (manual) assert.equal(await confirm.count(), 0);
  else assert.equal(await confirm.isDisabled(), true);
  await checked.check();
  await confirm.click();
  await drawer.waitFor({ state: "hidden" });
  const saved = await snapshot();
  const [sale] = saved.ledger!.conversions;
  assert.equal(sale.confirmed, true);
  assert.equal(sale.fxReviewed, true);
  assert.equal(sale.rule, "DE-2026.5");
  assert.deepEqual(sale.valuations.find((quote) => quote.purpose === "vat"), {
    purpose: "vat", currency, date: "2026-12-01", direction: "unitsPerEur",
    rate: manual ? "0.32" : "1.25", source: manual ? "Example bank rate sheet" : "BMF 2026-12",
  });
  assert.deepEqual(sale.valuations.find((quote) => quote.purpose === "income"), {
    purpose: "income", currency, date: "2026-12-10", direction: "eurPerUnit",
    rate: manual ? "3.1" : "0.9", source: "Conversion statement",
  });
  const report = summary(finance(saved), "");
  assert.deepEqual(report.pending, []);
  assert.equal(report.fields.find((field) => field.field === 45)?.amount, manual ? 31250 : 80000);
  assert.equal(report.fields.find((field) => field.field === 103)?.amount, manual ? 31000 : 90000);
  assert.deepEqual(saved.invoices, original.invoices);
}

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
