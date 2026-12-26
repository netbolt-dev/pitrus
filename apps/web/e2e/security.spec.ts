import { type BrowserContext, expect, type Page, test } from "@playwright/test";

import { en } from "../src/i18n/en.ts";
import { es } from "../src/i18n/es.ts";
import { fr } from "../src/i18n/fr.ts";
import type { Messages } from "../src/i18n/messages.ts";
import { addAuthenticator } from "./authenticator.ts";
import { languageOf, portOf, SETUP_TOKEN } from "./settings.ts";
import { expectShown } from "./shown.ts";
import {
  confirmWithPassword,
  finishRescueFile,
  saveVisitPlatform,
  saveVisitStorage,
  skipAlerts,
  totpCode,
} from "./steps.ts";

// Changing how one signs in, from the settings (docs/adr/0057): an account made with a password alone, the weakest,
// changes it, adds a passkey, then a password with its TOTP in place of the passkey, each tried before the former one
// goes, and signs in again with what it has left.

test.describe.configure({ mode: "serial" });

const MESSAGES: Record<string, Messages> = { en, fr, es };
const FIRST = "correct horse battery staple";
const SECOND = "seven quiet lamps on the river";
const THIRD = "a violin under the green stairs";

let m: Messages;
let ada: BrowserContext;
let page: Page;
const problems: string[] = [];
const sent: string[] = [];

test.beforeAll(async ({ browser }, testInfo) => {
  m = MESSAGES[languageOf(testInfo.project.name).name] ?? en;
  ada = await browser.newContext({
    baseURL: `http://localhost:${String(portOf(testInfo.project.name))}`,
    locale: languageOf(testInfo.project.name).locale,
    acceptDownloads: true,
  });
  page = await ada.newPage();
  ada.on("request", (request) => {
    if (new URL(request.url()).pathname.startsWith("/api/")) sent.push(request.postData() ?? "");
  });
  page.on("console", (message) => {
    if (message.type() === "error" && !/status of 40[0139]|status of 429/u.test(message.text())) {
      problems.push(message.text());
    }
  });
  page.on("pageerror", (error) => problems.push(error.message));
  await addAuthenticator(page, { prf: true });
});

test.afterAll(async () => {
  await ada.close();
});

async function typePassword(label: string, password: string): Promise<void> {
  await page.getByLabel(label, { exact: true }).fill(password);
  await page.getByLabel(m.visit.account.again, { exact: true }).fill(password);
}

async function signInAgain(password: string): Promise<void> {
  await ada.clearCookies();
  await page.goto("/sign-in");
  const form = page.getByTestId("password-sign-in");
  await form.getByLabel(m.signIn.name, { exact: true }).fill("Ada Lovelace");
  await form.getByLabel(m.signIn.password, { exact: true }).fill(password);
  await form.getByRole("button", { name: m.signIn.submit }).click();
}

const overview = () => page.getByRole("heading", { name: m.overview.title, level: 1 });
const notice = () => page.getByTestId("security-notice");

test("an account with a password alone knows that it is the weakest", async () => {
  await page.goto("/setup");
  await page.getByRole("link", { name: m.visit.welcome.start }).click();
  await page.getByRole("button", { name: m.compare.open }).click();
  await expectShown(page, m, "the three ways compared, before the account");
  await page.keyboard.press("Escape");
  await page.getByLabel(m.setup.tokenLabel).fill(SETUP_TOKEN);
  await page.getByLabel(m.setup.nameLabel).fill("Ada Lovelace");
  await page.getByRole("radio", { name: m.visit.account.password }).last().check();
  await typePassword(m.visit.account.passwordLabel, FIRST);
  await page.getByRole("button", { name: m.visit.account.create }).click();
  await saveVisitStorage(page, m);
  await saveVisitPlatform(page, m, "manual");
  await finishRescueFile(page, m);
  await skipAlerts(page, m);

  await page.goto("/administrators");
  await expect(page.getByTestId("weak-account")).toContainText(m.administrators.weakOwn);
  await expectShown(page, m, "the administrators, one of them weak");
  await page.getByTestId("weak-account").getByRole("link").click();
  await expect(page.getByTestId("password")).toBeVisible();
  await expect(page.getByTestId("protection")).toContainText(m.security.weakText);
  await expect(page.getByText(m.security.ways.onlyOne)).toBeVisible();
  await expectShown(page, m, "the ways in, a password alone");
  await page.goto("/settings/security");
  await expect(page.getByTestId("change-ways")).toBeVisible();
  await expectShown(page, m, "the security, a password alone");
});

test("changes the password, confirmed with the former one, and signs in with the new one", async () => {
  await page.goto("/settings/security/ways");
  await page.getByRole("link", { name: m.security.ways.changePassword }).click();
  await expect(page.getByRole("heading", { name: m.security.newPassword.title })).toBeVisible();
  await expectShown(page, m, "another password");
  await typePassword(m.security.newPassword.label, SECOND);
  await page.getByRole("button", { name: m.security.newPassword.submit }).click();
  // At the simple level, this browser opens the keys alone: the change itself is confirmed all the same.
  await confirmWithPassword(page, m, `${FIRST}!`);
  await expect(page.getByTestId("confirm-window").getByRole("alert")).toHaveText(m.errors.wrong_password);
  await confirmWithPassword(page, m, FIRST);
  await expect(notice()).toHaveText(m.security.newPassword.done);
  // Said once: the page loaded again only shows the ways in.
  await page.reload();
  await expect(page.getByTestId("password")).toBeVisible();
  await expect(notice()).toHaveCount(0);

  await signInAgain(FIRST);
  await expect(page.getByText(m.errors.password_refused)).toBeVisible();
  await signInAgain(SECOND);
  await expect(overview()).toBeVisible();
});

test("turns the TOTP on, moves it to another phone, then turns it off", async () => {
  await page.goto("/settings/security/ways");
  await page.getByRole("link", { name: m.security.ways.turnOnTotp }).click();
  await expect(page.getByRole("heading", { name: m.security.newTotp.titleOn })).toBeVisible();
  await expectShown(page, m, "the TOTP to turn on");
  await page.getByRole("button", { name: m.security.newTotp.start }).click();
  await confirmWithPassword(page, m, SECOND);
  const former = (await page.getByTestId("totp-secret").textContent()) ?? "";
  const used = totpCode(former);
  await page.getByLabel(m.visit.totp.code).fill(used);
  await page.getByRole("button", { name: m.security.newTotp.submitOn }).click();
  await expect(notice()).toHaveText(m.security.newTotp.doneOn);
  await expect(page.getByTestId("protection")).toContainText(m.security.strongText);

  await page.getByRole("link", { name: m.security.ways.changePhone }).click();
  await expect(page.getByRole("heading", { name: m.security.newTotp.titleChange })).toBeVisible();
  await expectShown(page, m, "the TOTP to move");
  await page.getByRole("button", { name: m.security.newTotp.start }).click();
  // A code that served is not taken again, and the window says to wait for the next one.
  await confirmWithPassword(page, m, SECOND, used);
  await expect(page.getByTestId("confirm-window").getByRole("alert")).toHaveText(m.errors.totp_used);
  await confirmWithPassword(page, m, SECOND, totpCode(former, 1));
  await expect(page.getByTestId("totp-secret")).not.toHaveText(former);
  const secret = (await page.getByTestId("totp-secret").textContent()) ?? "";
  await page.getByLabel(m.visit.totp.code).fill(totpCode(secret));
  await page.getByRole("button", { name: m.security.newTotp.submitChange }).click();
  await expect(notice()).toHaveText(m.security.newTotp.doneChange);

  await page.getByRole("button", { name: m.security.ways.turnOffTotp }).click();
  await confirmWithPassword(page, m, SECOND, totpCode(secret, 1));
  await expect(notice()).toHaveText(m.security.ways.totpOff);
  await expect(page.getByTestId("protection")).toContainText(m.security.weakText);
});

test("adds a passkey, told before that the account stays as weak as its password", async () => {
  await page.goto("/settings/security");
  await page.getByTestId("add-way").click();
  await expect(page.getByRole("heading", { name: m.security.adding.title })).toBeVisible();
  // One password at most: only a passkey is left to add.
  await expect(page.getByRole("radio", { name: m.visit.account.password })).toHaveCount(0);
  await expect(page.getByText(m.security.adding.onePassword)).toBeVisible();
  const change = page.getByTestId("protection-change");
  await expect(change).toContainText(m.security.adding.same);
  await page.getByRole("radio", { name: m.security.adding.replace }).check();
  await expect(change).toContainText(m.security.adding.better);
  await expectShown(page, m, "a way in to add");
  await page.getByRole("radio", { name: m.security.adding.keep }).check();
  await page.getByRole("button", { name: m.security.adding.createPasskey }).click();
  await confirmWithPassword(page, m, SECOND);
  await expect(notice()).toHaveText(m.security.adding.done);
  await expect(page.getByTestId("passkey")).toHaveCount(1);
  // The passkey opens the backups at once, with nothing more to do.
  await expect(page.getByText(m.security.ways.signsInOnly)).toHaveCount(0);
  await expect(page.getByTestId("protection")).toContainText(m.security.weakText);
  await expectShown(page, m, "the ways in, a passkey and a password");
});

test("signs in with the passkey, removes the password, then puts a password and its TOTP in place of the passkey", async () => {
  await ada.clearCookies();
  await page.goto("/sign-in");
  await page.getByRole("button", { name: m.signIn.passkey }).click();
  await expect(overview()).toBeVisible();
  await page.goto("/settings/security/ways");
  await page.getByTestId("password").getByRole("button", { name: m.security.ways.remove }).click();
  const window = page.getByTestId("confirm-window");
  await expect(window).toBeVisible();
  await expectShown(page, m, "the confirmation by a passkey");
  await window.getByRole("button", { name: m.confirm.submit, exact: true }).click();
  await expect(notice()).toHaveText(m.security.ways.removed);
  await expect(page.getByTestId("password")).toHaveCount(0);

  await page.getByRole("link", { name: m.security.ways.add }).click();
  await page.getByRole("radio", { name: m.visit.account.totp }).check();
  await expect(page.getByTestId("protection-change")).toContainText(m.security.adding.weakest);
  await page.getByRole("radio", { name: m.security.adding.replace }).check();
  await expect(page.getByTestId("protection-change")).toContainText(m.security.adding.totpRisk);
  await page.getByRole("button", { name: m.security.adding.choosePassword }).click();
  await expect(page.getByRole("heading", { name: m.security.adding.passwordTitle })).toBeVisible();
  await expectShown(page, m, "the password to add");
  await typePassword(m.visit.account.passwordLabel, THIRD);
  await page.getByRole("button", { name: m.visit.account.setUpTotp }).click();
  const secret = (await page.getByTestId("totp-secret").textContent()) ?? "";
  await expectShown(page, m, "the TOTP to add");
  await page.getByLabel(m.visit.totp.code).fill(totpCode(secret));
  await page.getByTestId("new-totp").getByRole("button", { name: m.security.adding.save }).click();
  // The new one alone answers before the former one goes.
  await expect(window).toBeVisible();
  await expect(window.getByRole("button", { name: m.confirm.withPasskey })).toHaveCount(0);
  await expectShown(page, m, "the new way in, tried");
  await confirmWithPassword(page, m, THIRD, totpCode(secret, 1));
  await expect(notice()).toHaveText(m.security.adding.replaced);
  await expect(page.getByTestId("passkey")).toHaveCount(0);
  await expect(page.getByTestId("password")).toContainText(m.security.ways.totp);
});

test("gives up at the code of the sign-in, and chooses another way", async () => {
  await signInAgain(THIRD);
  await expect(page.getByRole("heading", { name: m.signIn.codeTitle })).toBeVisible();
  await page.getByRole("button", { name: m.signIn.otherWay }).click();
  await expect(page.getByRole("heading", { name: m.signIn.title, level: 1 })).toBeVisible();
  // Nothing failed: nothing says so, and the password is not kept in its field.
  await expect(page.getByRole("alert")).toHaveCount(0);
  await expect(page.getByLabel(m.signIn.password, { exact: true })).toHaveValue("");
});

test("never sent a password", () => {
  expect(sent.length).toBeGreaterThan(20);
  for (const body of sent) {
    for (const password of [FIRST, SECOND, THIRD]) expect(body).not.toContain(password);
    expect(body).not.toMatch(/AGE-SECRET-KEY/iu);
  }
  expect(problems).toEqual([]);
});
