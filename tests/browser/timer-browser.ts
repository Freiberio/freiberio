/**
 * @file Host runner for tracker, reporting, profile navigation and locking scenarios.
 * Set WORKSPACE_TEST=1 for date rollover, report pagination and two-tab edits.
 */

import { goToSection } from "./workspace-navigation";
// Host-only browser check: fictional local account, in-memory encrypted vault,
// isolated Brave contexts. Never reads or changes the owner's workspace.
import "dotenv/config";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { chromium } from "playwright-core";
import { switchLanguage } from "./language-browser";
import { exampleBackup } from "../fixtures/workspace-backup";
import { translator } from "../../src/lib/i18n";
import { checkProfileTabs } from "./profile-browser";
import { addReportEntries, checkWorkspace } from "./workspace-browser";
import { conflictMessage } from "../../src/lib/vault/format";
import { generateRecoveryKey, importRecoveryKey, encryptWorkspace, decryptWorkspace, wrapRecoveryKey } from "../../src/lib/vault/crypto";

async function main() {
  const workspaceTest = process.env.WORKSPACE_TEST === "1";
  const origin = new URL(process.env.BETTER_AUTH_URL!).origin;
  if (!new URL(origin).hostname.endsWith(".ddev.site")) throw new Error("Local DDEV only");
  const run = randomUUID();
  const fixture = (operation: string) => execFileSync("ddev", ["exec", "npx", "tsx", "tests/fixtures/passkey-fixture.ts", operation, run], {
    encoding: "utf8", input: operation === "cleanup" ? "[]" : "", timeout: 30_000,
  }).trim();
  const browser = await chromium.launch({ executablePath: "/usr/bin/brave-browser", headless: true });
  try {
    fixture("create");
    const [name, ...parts] = fixture("session-primary").split("=");
    for (const locale of ["en", "de"] as const) {
      const context = await browser.newContext({ ignoreHTTPSErrors: true, locale, timezoneId: "Europe/Berlin",
        viewport: locale === "de" ? { width: 390, height: 844 } : { width: 1440, height: 1000 } });
      await context.addCookies([{ name, value: parts.join("="), url: origin }, { name: "freiberio-language", value: "en", url: origin }]);
      const backup = exampleBackup();
      backup.clients[0].archived = false;
      backup.projects[0].archived = false;
      // Berlin's second 02:03. The browser can submit both fields without
      // seconds. Re-parsing the start would add an hour to this timer.
      const longTimer = {
        ...backup.entries[0],
        id: "long-timer",
        description: "Restored timer",
        startedAt: "2026-10-25T01:03:00.789Z",
        endedAt: "2026-11-26T01:03:00.999Z",
        durationSeconds: 2_764_800,
        invoiceLineId: null,
      };
      if (workspaceTest) addReportEntries(backup);
      else backup.entries.push(longTimer);
      const secret = generateRecoveryKey();
      const key = await importRecoveryKey(secret);
      let stored = await encryptWorkspace(key, backup, { workspaceId: `passkey-qa-${run}`, keyId: randomUUID(), revision: 1 });
      let heldSave: Promise<void> | null = null;
      let saveArrived: (() => void) | undefined;
      await context.route("**/api/vault", async route => {
        if (route.request().method() === "PUT") {
          if (heldSave) {
            saveArrived?.();
            await heldSave;
          }
          const body = route.request().postDataJSON();
          if (workspaceTest && body.expectedRevision !== stored.revision)
            return route.fulfill({
              status: 409,
              json: { error: conflictMessage },
            });
          assert.equal(body.expectedRevision, stored.revision);
          stored = body.envelope;
          await route.fulfill({ json: { ok: true } });
        } else await route.fulfill({ json: { workspaceId: stored.workspaceId, envelope: stored } });
      });
      const page = await context.newPage();
      if (workspaceTest) {
        // Start on the Berlin evening of the fixture's one-hour entry.
        await page.clock.install({ time: new Date("2026-12-01T22:55:00Z") });
      }
      await page.goto(origin + "/tracker");
      await page.getByLabel("Recovery key", { exact: true }).fill(secret);
      await page.getByLabel("Remember an encrypted key on this device", { exact: true }).uncheck();
      await page.getByRole("button", { name: "Unlock workspace", exact: true }).click();
      if (workspaceTest) {
        await checkWorkspace(
          page,
          locale,
          secret,
          () => stored,
          () => decryptWorkspace(key, stored),
        );
        await context.close();
        console.log(
          "Workspace reports and two-tab client edits passed",
          locale,
        );
        continue;
      }
      async function checkBarAlignment() {
        const aligned = await page.locator(".entry-bar").evaluate(bar => {
          const submit = bar.querySelector(".entry-bar-submit")!.getBoundingClientRect();
          const modes = bar.querySelector(".entry-bar-modes")!.getBoundingClientRect();
          return submit.top === modes.top && submit.bottom === modes.bottom;
        });
        assert.ok(aligned, "The action and mode switches should share both edges");
      }
      await page.getByRole("button", { name: "Timer mode", exact: true }).click();
      await checkBarAlignment();
      await page.getByLabel("Work description", { exact: true }).fill("Fictional backdated timer");
      await page.getByLabel("Project for time entry", { exact: true }).click();
      await page.getByRole("option", { name: "Example work · Home", exact: true }).click();
      if (locale === "de") await switchLanguage(page, locale);
      const t = translator(locale);
      const labels = locale === "en"
        ? { edit: "Edit timer start", date: "Start date", time: "Start time", apply: "Apply", start: "Start", stop: "Stop" }
        : { edit: "Timer-Start bearbeiten", date: "Startdatum", time: "Startzeit", apply: "Übernehmen", start: "Start", stop: "Stopp" };
      const local = (ago: number) => {
        const d = new Date(Date.now() - ago);
        return new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Berlin", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(d).replace(" ", "T");
      };
      async function edit(ago: number) {
        await page.getByRole("button", { name: labels.edit, exact: true }).click();
        const dialog = page.getByRole("dialog");
        const date = dialog.getByLabel(labels.date, { exact: true });
        const apply = dialog.getByRole("button", { name: labels.apply, exact: true });
        const revision = stored.revision;
        await date.fill("1900-01-01");
        await apply.click();
        await dialog.getByText(t("This timer is too long to save. Choose a later start time.")).waitFor();
        assert.equal(stored.revision, revision);

        const value = local(ago);
        await date.fill(value.slice(0, 10));
        await dialog.getByLabel(labels.time, { exact: true }).fill(value.slice(11));
        await apply.click();
        await dialog.waitFor({ state: "hidden" });
      }
      await edit(3600_000);
      await page.getByRole("button", { name: labels.start, exact: true }).click();
      await page.getByRole("button", { name: labels.stop, exact: true }).waitFor();
      await checkBarAlignment();
      let entry = (await decryptWorkspace(key, stored)).entries.find(e => !e.endedAt)!;
      assert.ok(Date.now() - Date.parse(entry.startedAt) >= 3600_000);
      await edit(7200_000);
      entry = (await decryptWorkspace(key, stored)).entries.find(e => !e.endedAt)!;
      assert.ok(Date.now() - Date.parse(entry.startedAt) >= 7200_000);
      assert.equal(entry.description, "Fictional backdated timer");
      const runningRevision = stored.revision;
      await goToSection(page, "/reports");
      const running = page.locator(".entry-row.is-running");
      await running.getByText(entry.description, { exact: true }).waitFor();
      assert.equal(await running.locator("button, input").count(), 0);
      assert.ok((await running.locator(".entry-times").innerText()).includes(t("Now")));
      assert.equal(stored.revision, runningRevision);
      await goToSection(page, "/tracker");
      await page.getByRole("button", { name: labels.stop, exact: true }).click();
      await page.getByRole("button", { name: labels.start, exact: true }).waitFor();
      const ended = (await decryptWorkspace(key, stored)).entries.find(e => e.id === entry.id)!;
      assert.ok(ended.durationSeconds! >= 7200);

      await page.getByRole("button", { name: longTimer.description, exact: true }).click();
      const editor = page.getByRole("dialog");
      const saveEntry = editor.getByRole("button", { name: t("Save changes"), exact: true });
      await editor.locator('textarea[name="description"]').fill("Revised timer");
      await saveEntry.click();
      await editor.waitFor({ state: "hidden" });
      const revised = (await decryptWorkspace(key, stored)).entries.find(e => e.id === longTimer.id)!;
      assert.equal(revised.description, "Revised timer");
      assert.equal(revised.startedAt, longTimer.startedAt);
      assert.equal(revised.endedAt, longTimer.endedAt);
      assert.equal(revised.durationSeconds, longTimer.durationSeconds);

      const futureEnd = local(-24 * 3600_000);
      const warning = page.getByText(/ends in the future|endet in der Zukunft/);
      const tracked = page.getByRole("button", { name: entry.description, exact: true });
      await tracked.click();
      const endField = editor.getByLabel(t("End"), { exact: true });
      const revision = stored.revision;
      await endField.fill(local(-32 * 86400_000));
      await saveEntry.click();
      await editor.getByText(t("Enter a time range of at most 31 days.")).waitFor();
      assert.equal(stored.revision, revision);
      await endField.fill(futureEnd);
      await warning.waitFor();
      await endField.fill(local(600_000));
      await warning.waitFor({ state: "hidden" });
      await endField.fill(futureEnd);
      await warning.waitFor();
      await editor.getByLabel(t("Billing status"), { exact: true }).press("ArrowDown");
      await page.getByRole("option", { name: t("Non-billable"), exact: true }).click();
      await saveEntry.click();
      await editor.waitFor({ state: "hidden" });
      const edited = (await decryptWorkspace(key, stored)).entries.find(e => e.id === entry.id)!;
      assert.equal(edited.status, "NON_BILLABLE");
      assert.ok(Date.parse(edited.endedAt!) > Date.now());
      await page.getByRole("button", { name: t("Manual entry mode"), exact: true }).click();
      await checkBarAlignment();
      await page.getByRole("button", { name: t("Choose entry dates"), exact: true }).click();
      await page.getByLabel(t("End date"), { exact: true }).fill(futureEnd.slice(0, 10));
      await page.getByRole("button", { name: t("Done"), exact: true }).click();
      await warning.waitFor();
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
      await page.getByRole("button", { name: t("Timer mode"), exact: true }).click();
      const navigate = (path: string) => goToSection(page, path);
      await navigate("/reports");
      const description = page.getByText(entry.description, { exact: true });
      const billedElsewhere = page.getByText("Saved description", { exact: true });
      await billedElsewhere.waitFor();
      const overnight = page.locator(".entry-row").filter({ hasText: "Revised timer" });
      const dates = overnight.locator(".entry-date");
      assert.equal(await dates.count(), 2);
      const startDate = (await dates.first().boundingBox())!;
      const endDate = (await dates.last().boundingBox())!;
      assert.ok(endDate.y < startDate.y + startDate.height && endDate.x > startDate.x);
      assert.ok(await overnight.evaluate(row => row.scrollWidth <= row.clientWidth));
      assert.equal(await page.getByRole("combobox", { name: t("Billable"), exact: true }).count(), 0);
      await page.locator(".report-extra summary").click();
      await page.getByLabel(t("Billing status"), { exact: true }).press("ArrowDown");
      await page.getByRole("option", { name: t("Non-billable"), exact: true }).click();
      await billedElsewhere.waitFor({ state: "hidden" });
      await description.waitFor();
      assert.equal(await tracked.count(), 0);
      await page.getByRole("button", { name: t("Clear filters"), exact: true }).click();
      await billedElsewhere.waitFor();
      await description.waitFor();
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
      await navigate("/business-profile");
      await checkProfileTabs(
        page,
        locale,
        async () => (await decryptWorkspace(key, stored)).businessProfile!,
        () => {
          let release!: () => void;
          heldSave = new Promise<void>((resolve) => { release = resolve; });
          return () => {
            release();
            heldSave = null;
          };
        },
      );
      const profile = (await decryptWorkspace(key, stored)).businessProfile!;
      assert.equal(profile.legalName, "Example studio");
      assert.equal(profile.paymentTermsDays, 28);
      assert.equal(profile.taxNumber, "Sample tax number");
      assert.equal(profile.accountHolder, "Sample holder");
      await navigate("/");
      await page.locator('a[href="/business-profile/tax"]').click();
      await page.waitForURL("**/business-profile/tax");
      assert.equal(await page.locator('input[name="taxNumber"]').inputValue(), profile.taxNumber);
      await navigate("/tracker");
      console.log(`Future end warnings, editing and non-billable reports passed: ${locale}`);
      if (locale === "en") {
        const other = await context.newPage();
        async function unlockOther(target = other) {
          await target.getByLabel("Recovery key", { exact: true }).fill(secret);
          const remember = target.getByLabel("Remember an encrypted key on this device", { exact: true });
          if (await remember.isChecked()) await remember.uncheck();
          await target.getByRole("button", { name: "Unlock workspace", exact: true }).click();
          await target.getByRole("button", { name: "Lock workspace", exact: true }).waitFor();
        }
        // Internal navigation does not prompt, and locking works after returning.
        let internalPrompt = false;
        const trackPrompt = async (dialog: import("playwright-core").Dialog) => {
          internalPrompt = true;
          await dialog.dismiss();
        };
        page.on("dialog", trackPrompt);
        await page.locator('a[href="/reports"]').first().click();
        await page.waitForURL("**/reports");
        await page.locator('a[href="/tracker"]').first().click();
        await page.waitForURL("**/tracker");
        assert.equal(internalPrompt, false);
        page.off("dialog", trackPrompt);
        await page.getByLabel("Work description", { exact: true }).fill("Lock during pending save");
        await page.getByLabel("Project for time entry", { exact: true }).click();
        await page.getByRole("option", { name: "Example work · Home", exact: true }).click();
        let releaseSave!: () => void;
        heldSave = new Promise(resolve => { releaseSave = resolve; });
        const arrived = new Promise<void>(resolve => { saveArrived = resolve; });
        try {
          await page.getByRole("button", { name: "Start", exact: true }).click();
          await arrived;
          await page.getByRole("button", { name: "Lock workspace", exact: true }).click();
          await page.getByRole("heading", { name: "Unlock your workspace", exact: true }).waitFor({ timeout: 2000 });
          await page.getByLabel("Recovery key", { exact: true }).waitFor({ timeout: 2000 });
          assert.equal(await page.getByLabel("Work description", { exact: true }).isVisible(), false);
        } finally {
          releaseSave();
          heldSave = null;
        }
        await unlockOther(page);
        await other.goto(origin + "/tracker");
        await unlockOther();
        // A saved workspace reloads without a misleading unsaved-changes prompt.
        let cleanPrompt = false;
        const cleanReloadPrompt = async (dialog: import("playwright-core").Dialog) => {
          cleanPrompt = true;
          await dialog.accept();
        };
        other.on("dialog", cleanReloadPrompt);
        await other.reload();
        await other.getByRole("button", { name: "Unlock workspace", exact: true }).waitFor();
        assert.equal(cleanPrompt, false);
        other.off("dialog", cleanReloadPrompt);
        await unlockOther();
        // Real unsaved form edits retain the native confirmation.
        await other.locator('a[href="/business-profile"]').first().click();
        const legalName = other.getByLabel("Full legal name", { exact: true });
        await legalName.fill("Unsaved fictional name");
        await other.getByText("Unsaved changes", { exact: true }).waitFor();
        await other.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        let cancelledReload = false;
        other.once("dialog", async dialog => {
          assert.equal(dialog.type(), "beforeunload");
          cancelledReload = true;
          await dialog.dismiss();
        });
        await other.reload({ timeout: 5000 }).catch(() => {});
        assert.equal(cancelledReload, true);
        assert.equal(await legalName.inputValue(), "Unsaved fictional name");
        assert.equal(await other.getByRole("button", { name: "Lock workspace", exact: true }).isVisible(), true);
        let acceptedReload = false;
        other.once("dialog", async dialog => {
          assert.equal(dialog.type(), "beforeunload");
          acceptedReload = true;
          await dialog.accept();
        });
        await other.reload();
        assert.equal(acceptedReload, true);
        await other.getByRole("button", { name: "Unlock workspace", exact: true }).waitFor();
        assert.equal(await page.getByRole("button", { name: "Lock workspace", exact: true }).isVisible(), true);
        // Locked pages should reload without another confirmation.
        let lockedPrompt = false;
        const unexpectedPrompt = async (dialog: import("playwright-core").Dialog) => {
          lockedPrompt = true;
          await dialog.accept();
        };
        other.on("dialog", unexpectedPrompt);
        await other.reload();
        assert.equal(lockedPrompt, false);
        other.off("dialog", unexpectedPrompt);
        await unlockOther();
        await other.getByRole("button", { name: "Lock workspace", exact: true }).click();
        await page.getByRole("button", { name: "Unlock workspace", exact: true }).waitFor();
        await unlockOther(page);
        await unlockOther();
        await other.close();
        assert.equal(await page.getByRole("button", { name: "Lock workspace", exact: true }).isVisible(), true);

        // A simulated day verifies the actual gate timeout, without real waiting.
        await page.clock.install();
        await page.getByRole("button", { name: "Timer mode", exact: true }).click();
        await page.clock.fastForward(23 * 60 * 60_000);
        assert.equal(await page.getByRole("button", { name: "Lock workspace", exact: true }).isVisible(), true);
        await page.clock.fastForward(61 * 60_000);
        await page.getByRole("button", { name: "Unlock workspace", exact: true }).waitFor();
        console.log("Clean reload, unsaved-form protection, tab isolation and 24-hour inactivity lock passed");
      }
      // Exercise remembered-key Enter submission and autofill without an input event.
      const unlockPassphrase = "Fictional browser unlock phrase 2026";
      const storageKey = `freiberio-device-key:passkey-qa-${run}:${stored.workspaceId}:${stored.keyId}`;
      const wrapped = await wrapRecoveryKey(secret, unlockPassphrase, storageKey);
      await page.evaluate(([name, value]) => localStorage.setItem(name, value), [storageKey, wrapped]);
      await page.reload();
      const passphraseInput = page.locator("#data-unlock-passphrase");
      await passphraseInput.waitFor();
      assert.equal(await passphraseInput.getAttribute("autocomplete"), "current-password");
      page.on("request", request => {
        assert.equal((request.postData() ?? "").includes(unlockPassphrase), false);
      });
      await passphraseInput.fill("Wrong fictional passphrase");
      await passphraseInput.press("Enter");
      await page.getByRole("alert").waitFor();
      await passphraseInput.fill(unlockPassphrase);
      await passphraseInput.press("Enter");
      const lockButton = page.getByRole("button", { name: locale === "en" ? "Lock workspace" : "Arbeitsbereich sperren", exact: true });
      await lockButton.waitFor();
      await lockButton.click();
      await passphraseInput.waitFor();
      await passphraseInput.evaluate((input, value) => {
        const field = input as HTMLInputElement;
        field.value = value;
        field.form!.requestSubmit();
      }, unlockPassphrase);
      await lockButton.waitFor();
      await context.close();
      console.log(`Timer editing and password-manager-style unlock passed: ${locale}`);
    }
  } finally {
    await browser.close();
    fixture("cleanup");
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
