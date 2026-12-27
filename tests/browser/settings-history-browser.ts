/**
 * @file Check Settings navigation, locked account access and dated profile
 * changes with the fictional bank browser fixture.
 */

import assert from "node:assert/strict";
import type { Page } from "playwright-core";
import { translator, type Locale, type Message } from "../../src/lib/i18n";
import { profileOn } from "../../src/lib/profile-history";
import type { WorkspaceBackup } from "../../src/lib/workspace-backup";
import { goToSection } from "./workspace-navigation";

/** Exercise the shared Settings tabs and the same account URL in a locked tab. */
async function checkAccountTab(page: Page, locale: Locale) {
  const t = translator(locale);
  const tabs = page.getByRole("navigation", { name: t("Settings"), exact: true });
  const account = tabs.getByRole("link", { name: t("Account access"), exact: true });
  await tabs.waitFor();
  assert.deepEqual(await tabs.locator("a").allTextContents(), [
    t("Business profile"), t("Account access"), t("Backups"),
  ]);
  assert.equal(await page.locator('.sidebar a[href="/account"]').count(), 0);

  await goToSection(page, "/account");
  await page.locator(".main-content .account-password-form").waitFor();
  await page.getByRole("heading", { name: t("Passkeys"), exact: true }).waitFor();
  assert.equal(await account.getAttribute("aria-current"), "page");
  const activeSection = page.locator('.sidebar .nav-item[aria-current="location"]');
  assert.equal(await activeSection.getAttribute("href"), "/business-profile");
  assert.equal(await page.locator(".language-switcher").count(), 1);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  if (process.env.BANK_TEST_SCREENSHOTS)
    await page.screenshot({ path: "/tmp/freiberio-account-" + locale + ".png", fullPage: true });

  const locked = await page.context().newPage();
  try {
    await locked.goto(page.url() + "?next=%2Freports");
    await locked.locator(".encryption-gate .account-password-form").waitFor();
    assert.equal(await locked.locator(".app-shell").count(), 0);
    const resume = locked.getByRole("link", { name: t("Go to your workspace") });
    assert.equal(await resume.getAttribute("href"), "/reports");
  } finally {
    await locked.close();
  }

  await goToSection(page, "/backups");
  await page.locator(".workspace-backups").waitFor();
  await goToSection(page, "/business-profile");
}

// BANK_TEST_HISTORY=1 node --import tsx tests/browser/bank-browser.ts
export async function checkSettingsHistory(
  page: Page, locale: Locale, narrow: boolean, original: WorkspaceBackup,
  snapshot: () => Promise<WorkspaceBackup>,
) {
  const t = translator(locale);
  const field = (name: string) => page.locator('input[name="' + name + '"]');
  const save = async (label: Message) => {
    await page.getByRole("button", { name: t(label), exact: true }).click();
    await page.getByText(t("Changes saved"), { exact: true }).waitFor();
  };
  const effective = field("effectiveFrom");
  await page.locator(".bank-row").first().waitFor();
  await goToSection(page, "/business-profile");
  await checkAccountTab(page, locale);
  const scope = page.locator(".profile-panel .business-scope");
  const checkScope = async () => {
    assert.match(await scope.innerText(), /Freiberufler.*EÜR/);
    assert.match(await scope.getByRole("link").innerText(), locale === "de"
      ? /§ 18 Abs\. 1 Nr\. 1 EStG/ : /§ 18\(1\) no\. 1 EStG/);
  };
  await checkScope();
  await page.getByLabel(t("Full legal name"), { exact: true }).waitFor();
  await page.getByLabel(t("Professional or practice name (optional)"), { exact: true }).waitFor();
  await effective.fill("2026-07-01");
  await field("city").fill("Hamburg");
  page.once("dialog", async (dialog) => {
    assert.equal(dialog.message(), t("Discard unsaved business profile changes?"));
    await dialog.dismiss();
  });
  await page.locator('.workspace-tabs a[href="/account"]').click();
  assert.equal(await field("city").inputValue(), "Hamburg");
  await save("Save business details");
  await effective.fill("2026-06-30");
  assert.equal(await field("city").inputValue(), "Berlin");
  await effective.fill("2026-07-01");
  assert.equal(await field("city").inputValue(), "Hamburg");
  await page.locator('.profile-tabs a[href="/business-profile/tax"]').click();
  await page.getByRole("group", { name: t("Tax details") }).waitFor();
  await checkScope();
  await page.getByText(t("Choose your VAT status. You set the VAT treatment separately on each invoice.")).waitFor();
  const choose = async (label: Message, option: Message) => {
    await page.getByRole("combobox", { name: t(label), exact: true }).press("ArrowDown");
    // "jährliche" also appears in the description of monthly filing.
    await page.getByRole("listbox").getByText(t(option), { exact: true }).click();
  };
  assert.equal(await effective.count(), 0);
  await page.getByText(t("Cash-based VAT accounting (Istversteuerung)"), { exact: true }).waitFor();
  const year = page.getByRole("combobox", { name: t("Tax year"), exact: true });
  const current = await year.inputValue();
  const next = String(Number(current) + 1);
  const number = field("taxNumber");
  const originalNumber = await number.inputValue();
  const before = await snapshot();
  await year.selectOption(next);
  await number.fill("123/456/98765");
  await choose("VAT frequency", "Yearly");

  // Cancel the year confirmation. Keep both edits in the form, but no
  // revision, history or transaction should have been written.
  page.once("dialog", async (dialog) => {
    assert.ok(dialog.message().includes(next));
    await dialog.dismiss();
  });
  await page.getByRole("button", { name: t("Save tax details"), exact: true }).click();
  assert.deepEqual(await snapshot(), before);
  assert.equal(await number.inputValue(), "123/456/98765");
  page.once("dialog", async (dialog) => {
    assert.ok(dialog.message().includes(next));
    await dialog.accept();
  });
  await save("Save tax details");
  const annual = (await snapshot()).businessProfile!;
  assert.equal(profileOn(annual, next + "-01-01").vatFrequency, "YEARLY");
  assert.equal(profileOn(annual, current + "-12-31").vatFrequency, "QUARTERLY");
  assert.equal(profileOn(annual, next + "-01-01").taxNumber, "123/456/98765");
  await year.selectOption(current);
  assert.equal(await number.inputValue(), originalNumber);
  await year.selectOption(next);
  assert.equal(await number.inputValue(), "123/456/98765");
  await page.getByRole("button", { name: t("Use an exact date") }).click();
  await effective.fill("2026-12-01");
  await choose("VAT status", "Small business (Kleinunternehmer)");
  assert.equal(await page.getByText(t("Cash-based VAT accounting (Istversteuerung)"), { exact: true }).count(), 0);
  await choose("VAT frequency", "Monthly");
  await save("Save tax details");
  await page.getByText(t("Settings history"), { exact: true }).click();
  assert.equal(await page.locator(".profile-dates li").count(), 3);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  if (process.env.BANK_TEST_SCREENSHOTS)
    await page.screenshot({ path: "/tmp/freiberio-history-" + locale + ".png", fullPage: true });

  const stored = await snapshot();
  const profile = stored.businessProfile!;
  assert.equal(profileOn(profile, "2026-11-30").vatFrequency, "QUARTERLY");
  assert.equal(profileOn(profile, "2026-12-01").vatFrequency, "MONTHLY");
  assert.equal(profileOn(profile, "2026-12-01").vatStatus, "SMALL_BUSINESS");
  assert.equal(profileOn(profile, "2026-12-01").taxNumber, originalNumber);
  assert.equal(profileOn(profile, next + "-01-01").taxNumber, "123/456/98765");
  assert.equal(profileOn(profile, next + "-01-01").vatFrequency, "YEARLY");
  assert.deepEqual(stored.invoices, original.invoices);
  assert.deepEqual(stored.ledger, JSON.parse(JSON.stringify(original.ledger)));
  assert.deepEqual(stored.entries, original.entries);

  await goToSection(page, "/bank");
  const row = page.getByRole("rowgroup", { name: "Cloud hosting" });
  if (narrow) {
    await row.locator(".bank-action-toggle").click();
    await row.getByRole("menuitem", { name: t("Create expense"), exact: true }).click();
  } else {
    await row.hover();
    await row.getByRole("button", { name: t("Create expense"), exact: true }).click();
  }
  const drawer = page.locator("dialog.drawer");
  const advanced = drawer.locator(".finance-advanced");
  const status = drawer.getByRole("combobox", { name: t("Your VAT status at purchase"), exact: true });
  const date = drawer.getByLabel(t("Expense date"), { exact: true });
  const open = async () => {
    await advanced.waitFor();
    if (!(await status.isVisible())) await advanced.locator("summary").first().click();
  };
  await open();
  assert.equal(await status.inputValue(), "SMALL_BUSINESS");
  await date.fill("2026-11-30");
  await open();
  assert.equal(await status.inputValue(), "REGULAR");
  await status.selectOption("OTHER_EXEMPT");
  await date.fill("2026-12-01");
  await open();
  assert.equal(await status.inputValue(), "OTHER_EXEMPT");
}
