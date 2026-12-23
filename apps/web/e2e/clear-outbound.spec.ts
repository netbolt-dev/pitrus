import { type BrowserContext, expect, type Page, test } from "@playwright/test";

import { en } from "../src/i18n/en.ts";
import { fr } from "../src/i18n/fr.ts";
import type { Messages } from "../src/i18n/messages.ts";
import { expectAccessible } from "./accessibility.ts";
import { addAuthenticator } from "./authenticator.ts";
import { languageOf, portOf, SETUP_TOKEN } from "./settings.ts";
import { finishKeySetup, finishMasterKey } from "./steps.ts";

// A development server that may call one public host over plain http (docs/adr/0034,
// PITRUS_ALLOW_CLEAR_OUTBOUND_HOSTS=203.0.113.7): every page says so, the host listed is saved as the panel's address,
// and any other host stays refused in clear.

test.describe.configure({ mode: "serial" });

const MESSAGES: Record<string, Messages> = { en, fr };
const LISTED = "203.0.113.7";

function format(text: string, values: Record<string, string>): string {
  return text.replace(/\{(\w+)\}/gu, (_, name: string) => values[name] ?? "");
}

let m: Messages;
let context: BrowserContext;
let page: Page;

test.beforeAll(async ({ browser }, testInfo) => {
  const language = languageOf(testInfo.project.name);
  m = MESSAGES[language.name] ?? en;
  context = await browser.newContext({
    baseURL: `http://localhost:${String(portOf(testInfo.project.name))}`,
    locale: language.locale,
    acceptDownloads: true,
  });
  page = await context.newPage();
  await addAuthenticator(page, { prf: true });
  await page.goto("/setup");
  await page.getByLabel(m.setup.tokenLabel).fill(SETUP_TOKEN);
  await page.getByLabel(m.setup.nameLabel).fill("Ada Lovelace");
  await page.getByRole("button", { name: m.setup.submit }).click();
  await expect(page.getByTestId("recovery-codes").locator("code")).toHaveCount(10);
  await page.getByLabel(m.recoveryCodes.confirm).check();
  await page.getByRole("button", { name: m.recoveryCodes.continue }).click();
  await finishKeySetup(page, m);
  await finishMasterKey(page, m);
});

test.afterAll(async () => {
  await context.close();
});

test("warns on every page that the server calls a public host in clear", async () => {
  const warning = page.getByTestId("clear-outbound");
  await expect(warning).toHaveText(format(m.app.clearOutbound, { hosts: LISTED }));
  await expect(warning).toHaveClass(/ui-banner--err/u);
  await expectAccessible(page);
  for (const link of [m.nav.databases, m.nav.agents, m.nav.settings]) {
    await page.getByRole("navigation", { name: m.nav.label }).getByRole("link", { name: link, exact: true }).click();
    await expect(warning).toBeVisible();
  }
});

test("saves the listed host as the panel's address over http, and refuses any other in clear", async () => {
  const access = page.locator("#access");
  const panel = access.getByLabel(format(m.settings.panelLabel, { platform: "Dokploy" }));
  await access.getByLabel(m.settings.modeSealed).check();
  await panel.fill("http://203.0.113.8:3000");
  await access.getByRole("button", { name: m.settings.saveAccess }).click();
  await expect(page.getByText(m.errors.outbound_address_in_clear)).toBeVisible();
  await panel.fill(`http://${LISTED}:3000`);
  await access.getByRole("button", { name: m.settings.saveAccess }).click();
  await expect(page.getByTestId("platform-key-state")).toHaveText(m.settings.keyMissingState);
  await page.reload();
  await expect(panel).toHaveValue(`http://${LISTED}:3000`);
});
