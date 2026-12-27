/**
 * @file Check sign-in branding, registration and recovery in isolation under
 * first-account, open and closed signup settings. See docs/testing.md.
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { build } from "esbuild";
import { chromium, type Page } from "playwright-core";
import { translator, type Message } from "../../src/lib/i18n";
import { confirmationRequired, registrationConfirmation, supportedAudience } from "../../src/lib/registration";

/** A manual theme must override the device. Narrow headers keep both controls. */
async function checkLogo(page: Page) {
  const logo = page.getByRole("img", { name: "Freiberio", exact: true });
  const asset = () => logo.evaluate((element) => {
    const style = getComputedStyle(element, "::before");
    return style.maskImage === "none" ? style.backgroundImage : style.maskImage;
  });
  assert.match(await asset(), /\/icon\.svg/);
  await page.setViewportSize({ width: 900, height: 800 });
  assert.match(await asset(), /\/logo-light\.svg/);
  await page.locator(".theme-toggle").click();
  assert.match(await asset(), /\/logo-dark\.svg/);
  await page.locator(".theme-toggle").click();
  await page.emulateMedia({ colorScheme: "dark" });
  assert.match(await asset(), /\/logo-light\.svg/);
  await page.emulateMedia({ colorScheme: "light" });
  await page.setViewportSize({ width: 360, height: 800 });
  assert.ok(await logo.evaluate((element) => {
    const controls = document.querySelector(".auth-header-actions")!.getBoundingClientRect();
    const mark = element.getBoundingClientRect();
    return mark.right <= controls.left && mark.bottom > controls.top && mark.top < controls.bottom;
  }));
}

// Render each registration policy without changing the user count or signup
// policy on a running instance. Only Next's router and links need stand-ins.
async function main() {
  const bundle = await build({
    write: false, bundle: true, platform: "browser", jsx: "automatic",
    define: { "process.env.NODE_ENV": '"production"', "process.env": "{}" },
    stdin: {
      loader: "tsx", resolveDir: process.cwd(),
      contents: `
        import { createRoot } from "react-dom/client";
        import { LanguageProvider } from "@/components/language-provider";
        import { NavigationProvider } from "@/components/navigation";
        import { SignIn } from "@/components/sign-in";
        const [, locale, policy] = location.pathname.split("/");
        createRoot(document.getElementById("root")).render(
          <LanguageProvider initialLocale={locale}>
            <NavigationProvider>
              <SignIn firstUser={policy === "first"} allowSignup={policy !== "closed"}
                returnTo="/" emailAvailable={true} linkError={false} />
            </NavigationProvider>
          </LanguageProvider>
        );
      `,
    },
    plugins: [{
      name: "standalone",
      setup(builder) {
        builder.onResolve({ filter: /^next\/(navigation|link)$/ }, ({ path }) => ({ path, namespace: "stub" }));
        builder.onLoad({ filter: /.*/, namespace: "stub" }, ({ path }) => ({
          contents: path === "next/link" ? 'export default "a"' : "export const useRouter = () => ({ refresh() {} })",
        }));
      },
    }],
  });
  const css = readFileSync("src/app/globals.css", "utf8");
  const logos = new Map([
    ["/icon.svg", readFileSync("src/app/icon.svg")],
    ["/logo-light.svg", readFileSync("public/logo-light.svg")],
    ["/logo-dark.svg", readFileSync("public/logo-dark.svg")],
  ]);
  const browser = await chromium.launch({
    executablePath: process.env.PASSKEY_TEST_BROWSER || "/usr/bin/brave-browser",
    headless: true,
  });
  try {
    const page = await browser.newPage({ viewport: { width: 360, height: 800 }, colorScheme: "light" });
    page.setDefaultTimeout(5000);
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const sent: Record<string, unknown>[] = [];
    await page.route("**/*", (route) => {
      const request = route.request();
      const logo = logos.get(new URL(request.url()).pathname);
      if (logo) return route.fulfill({ contentType: "image/svg+xml", body: logo });
      if (request.isNavigationRequest()) return route.fulfill({
        contentType: "text/html", body: `<!DOCTYPE html><style>${css}</style><div id="root"></div>`,
      });
      if (request.method() === "POST" && new URL(request.url()).pathname === "/api/auth/sign-in/magic-link") {
        sent.push(request.postDataJSON());
        return route.fulfill({ json: { status: true } });
      }
      return route.abort();
    });
    for (const locale of ["en", "de"] as const) {
      const t = translator(locale);
      const button = (label: Message) => page.getByRole("button", { name: t(label), exact: true });
      const open = async (policy: "first" | "open" | "closed") => {
        await page.goto(`https://registration.example.test/${locale}/${policy}`);
        await page.addScriptTag({ content: bundle.outputFiles[0].text });
        await page.getByRole("heading", { name: t(policy === "first" ? "Create account" : "Sign in"), exact: true }).waitFor();
      };
      const declaration = page.getByRole("checkbox", { name: t(registrationConfirmation), exact: true });
      const signup = button("New here? Create an account");
      const send = button("Send sign-in link");
      const email = page.locator("input[name=email]");
      const name = page.locator("input[name=name]");
      const notice = page.locator(".auth-form-wrap > [role=status]");
      await open("first");
      await checkLogo(page);
      assert.equal(await declaration.isChecked(), false);
      const scope = page.locator(".business-scope");
      assert.ok((await scope.innerText()).includes(t(supportedAudience)));
      assert.equal(await scope.getByRole("link").getAttribute("href"), "https://www.gesetze-im-internet.de/estg/__18.html");
      assert.match(await scope.getByRole("link").innerText(), locale === "de"
        ? /§ 18 Abs\. 1 Nr\. 1 EStG/ : /§ 18\(1\) no\. 1 EStG/);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await button("Back to sign-in").click();
      assert.equal(await declaration.count(), 0);
      await signup.click();
      assert.equal(await declaration.isChecked(), false);
      const before = sent.length;
      await email.fill("review@example.test");
      await name.fill("Fictional Example");
      await send.click();
      assert.ok(await declaration.evaluate((input: HTMLInputElement) => input.validity.valueMissing));
      // Exercise the React submit guard independently of native validation.
      await page.locator("form").evaluate((form: HTMLFormElement) => {
        form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      });
      assert.equal(await page.getByRole("alert").innerText(), t(confirmationRequired));
      await declaration.check();
      await name.fill("   ");
      await send.click();
      assert.ok(await name.evaluate((input: HTMLInputElement) => input.validity.patternMismatch));
      assert.equal(sent.length, before);
      await name.fill("  Fictional Example  ");
      await send.click();
      await notice.waitFor();
      assert.equal(sent.length, before + 1);
      assert.equal(sent.at(-1)!.name, "Fictional Example");
      assert.deepEqual(sent.at(-1)!.metadata, { freiberuflerEuer: true });

      await open("open");
      await signup.click();
      assert.equal(await declaration.isChecked(), false);
      await open("closed");
      assert.equal(await signup.count(), 0);
      await button("Lost your passkey? Email me a sign-in link").click();
      assert.equal(await page.getByRole("checkbox").count(), 0);
      await email.fill("review@example.test");
      await send.click();
      await notice.waitFor();
      assert.equal(sent.length, before + 2);
      assert.ok(!("name" in sent.at(-1)!) && !("metadata" in sent.at(-1)!));
      assert.deepEqual(errors, []);
      console.log("Registration and email recovery passed", locale);
    }
  } finally { await browser.close(); }
}

void main();
