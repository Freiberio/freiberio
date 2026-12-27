/**
 * @file Follow the December invoice from Bank through Tax review to the
 * encrypted snapshot. Verify the one-time acknowledgement, receipt date
 * and read-only VAT period for each filing frequency.
 */

import assert from "node:assert/strict";
import type { Page } from "playwright-core";
import { translator, type Locale } from "../../src/lib/i18n";
import { formatVatPeriod } from "../../src/lib/vat-period";
import { finance } from "../../src/lib/ledger-validation";
import { taxOverview } from "../../src/lib/tax-overview";
import type { WorkspaceBackup } from "../../src/lib/workspace-backup";

/** The runner supplies a single allocated €119 payment and no other work. */
export async function checkSaleVatPeriod(
  page: Page,
  locale: Locale,
  snapshot: () => Promise<WorkspaceBackup>,
) {
  const t = translator(locale);
  const initial = await snapshot();
  const previous = initial.ledger!.conversions[0];
  const frequency = initial.businessProfile!.vatFrequency;
  const yearly = frequency === "YEARLY";
  const quarterly = frequency === "QUARTERLY";
  const expected = formatVatPeriod("2026-12-10", frequency, locale === "de" ? "de-DE" : "en-GB");
  await page.locator('a.tax-notice[href="/taxes/review"]').click();
  const record = page.locator("#review .tax-review-row").filter({
    hasText: initial.invoices[0].issued!.number,
  });
  await record.waitFor({ state: "attached" });
  const closed = page.locator("#review .review-group:not([open])");
  if (await closed.count()) await closed.locator("summary").click();
  await record.click();
  const drawer = page.locator("dialog.drawer");
  const period = drawer.getByRole("combobox", {
    name: t("VAT reporting period"),
    exact: true,
  });
  const confirm = drawer.getByRole("button", {
    name: t("Complete tax review"),
    exact: true,
  });
  const calculated = drawer.locator(".sale-vat-period strong");
  await calculated.waitFor();
  assert.equal(await period.count(), 0);
  assert.equal(await calculated.innerText(), expected);
  assert.equal(await drawer.locator(".sale-vat-period .posting-warning").count(),
    previous.confirmed ? 1 : 0);
  assert.equal(await confirm.count(), 0);
  const acknowledgement = drawer.getByLabel(t("I use cash-based VAT accounting (Istversteuerung) for these sales."));
  await acknowledgement.check();
  await drawer.locator(".payment-details > summary").click();
  const paid = drawer.getByLabel(t("Payment date"), { exact: true });
  await paid.fill("2027-01-11");
  assert.equal(await confirm.count(), 0);
  await paid.fill("2026-12-10");
  assert.equal(await calculated.innerText(), expected);
  await confirm.click();
  await drawer.waitFor({ state: "hidden" });
  await page
    .getByText(t("No saved records are waiting for tax review."))
    .waitFor();

  const saved = await snapshot();
  const [sale] = saved.ledger!.conversions;
  assert.equal(sale.confirmed, true);
  assert.equal(sale.rule, "DE-2026.4");
  assert.deepEqual(JSON.parse(saved.ledger!.history.at(-1)!.before).conversion, previous);
  assert.deepEqual(saved.ledger!.matches, initial.ledger!.matches);
  assert.equal(sale.vatDate, "2026-12-10");
  assert.equal(saved.ledger!.cashVatAcknowledged, true);
  assert.deepEqual(saved.ledger!.payments, initial.ledger!.payments);
  const report = taxOverview(finance(saved), quarterly ? "Q4" : "12", 2026);
  assert.equal(report.incomplete, false);
  assert.equal(report.annual?.totals?.sales, 1900);
  if (yearly) assert.equal(report.period, null);
  else
    assert.equal(
      report.period?.fields.find((field) => field.field === 81)?.amount,
      10000,
    );
}
