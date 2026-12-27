import { type BrowserContext, type BrowserContextOptions, expect, type Page, test } from "@playwright/test";

import { en } from "../src/i18n/en.ts";
import { fr } from "../src/i18n/fr.ts";
import type { Messages } from "../src/i18n/messages.ts";
import { expectAccessible } from "./accessibility.ts";
import { addAuthenticator, addAuthenticatorWithUnknownPasskey } from "./authenticator.ts";
import { LANGUAGES, SETUP_TOKEN } from "./settings.ts";
import {
  codesOf,
  downloaded,
  finishRescueFile,
  goStrict,
  newRescueFile,
  saveVisitPlatform,
  saveVisitStorage,
  skipAlerts,
  typeRecoveryCode,
} from "./steps.ts";

// The first account, signing in and out, recovery codes, invitations and the audit log, in a real browser with a
// virtual authenticator. The same journey runs in each language (projects of playwright.config.ts), against the
// texts of that language: a screen that showed English in the French run would fail.

test.describe.configure({ mode: "serial" });

const MESSAGES: Record<string, Messages> = { en, fr };

/** A text with its {placeholders} filled in. */
function format(text: string, values: Record<string, string>): string {
  return text.replace(/\{(\w+)\}/gu, (_, name: string) => values[name] ?? "");
}

let m: Messages;
let context: BrowserContext;
let page: Page;
let recoveryCodes: string[] = [];
let device: Awaited<ReturnType<typeof addAuthenticator>>;
/** Console errors and failed requests of the main page: a blocked script or style would show here. */
const problems: string[] = [];

/** A browser profile of its own, in the language of the run, on its server. */
function contextOptions(): BrowserContextOptions {
  const language = LANGUAGES.find((candidate) => candidate.name === test.info().project.name) ?? LANGUAGES[0];
  return { baseURL: `http://localhost:${String(language.port)}`, locale: language.locale };
}

async function newPage(browserContext: BrowserContext): Promise<Page> {
  const created = await browserContext.newPage();
  created.on("console", (message) => {
    if (message.type() === "error" && !/status of 40[019]|status of 429/u.test(message.text())) {
      problems.push(message.text());
    }
  });
  created.on("pageerror", (error) => problems.push(error.message));
  return created;
}

test.beforeAll(async ({ browser }, testInfo) => {
  m = MESSAGES[testInfo.project.name] ?? en;
  context = await browser.newContext(contextOptions());
  page = await newPage(context);
  device = await addAuthenticator(page, { prf: true });
});

test.afterAll(async () => {
  await context.close();
});

async function signOut(): Promise<void> {
  await page.getByRole("button", { name: m.nav.signOut }).click();
  await expect(page.getByRole("heading", { name: m.signIn.title, level: 1 })).toBeVisible();
}

/** The recovery codes of an invited administrator, the last step of their visit. */
async function finishRecoveryCodes(target: Page): Promise<string[]> {
  await expect(target.getByRole("heading", { name: m.visit.codes.title })).toBeVisible();
  const enter = target.getByRole("button", { name: m.visit.codes.enter });
  await expect(enter).toBeDisabled();
  const { name, text } = await downloaded(target, () =>
    target.getByRole("button", { name: m.visit.codes.download }).click(),
  );
  expect(name).toBe("pitrus-recovery-codes.txt");
  await target.getByLabel(m.visit.codes.confirm).check();
  await enter.click();
  await expect(target.getByRole("heading", { name: m.overview.title })).toBeVisible();
  return codesOf(text);
}

test("shows the setup screen in the language of the browser on the first visit", async () => {
  await page.goto("/");
  await expect(page).toHaveURL(/\/setup$/u);
  await expect(page.getByRole("heading", { name: m.visit.welcome.title })).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("lang", test.info().project.name);
  await expect(page.getByText(m.visit.welcome.lead)).toBeVisible();
  await expectAccessible(page);
});

test("refuses a wrong setup token", async () => {
  await page.getByRole("link", { name: m.visit.welcome.start }).click();
  await page.getByLabel(m.setup.tokenLabel, { exact: true }).fill("wrong-token-0123456789abcdefghijklmnopqrstuv");
  await page.getByLabel(m.setup.nameLabel).fill("Ada Lovelace");
  await page.getByRole("button", { name: m.visit.account.createPasskey }).click();
  await expect(page.getByText(m.errors.invalid_setup_token)).toBeVisible();
});

test("creates the first account with the setup token and a passkey, and gives the rescue file", async () => {
  await page.getByLabel(m.setup.tokenLabel, { exact: true }).fill(SETUP_TOKEN);
  await page.getByRole("button", { name: m.visit.account.createPasskey }).click();
  await saveVisitStorage(page, m);
  await saveVisitPlatform(page, m, "manual");
  recoveryCodes = (await finishRescueFile(page, m)).recoveryCodes;
  await skipAlerts(page, m);
  await goStrict(page, m);
  await page.goto("/");
  expect(recoveryCodes).toHaveLength(10);
  expect(new Set(recoveryCodes).size).toBe(10);
  await expect(page.getByRole("heading", { name: m.overview.title, level: 1 })).toBeVisible();
  await expect(page.getByTestId("account-link")).toContainText("Ada Lovelace");
  await expectAccessible(page);
});

test("keeps the session in a Secure, HttpOnly, SameSite=Strict cookie", async () => {
  const cookies = await context.cookies();
  const session = cookies.find((cookie) => cookie.name === "__Host-pitrus-session");
  expect(session).toMatchObject({ httpOnly: true, secure: true, sameSite: "Strict", path: "/" });
  const response = await page.request.get("/");
  const csp = response.headers()["content-security-policy"] ?? "";
  expect(csp).toContain("script-src 'self'");
  expect(csp).not.toContain("unsafe-inline");
});

test("signs out, and the session is gone", async () => {
  await signOut();
  await page.reload();
  await expect(page.getByRole("heading", { name: m.signIn.title, level: 1 })).toBeVisible();
  await expectAccessible(page);
  await page.goto("/audit-log");
  await expect(page).toHaveURL(/\/sign-in$/u);
});

test("signs in with the passkey", async () => {
  await page.getByRole("button", { name: m.signIn.passkey }).click();
  await expect(page.getByRole("heading", { name: m.overview.title })).toBeVisible();
  await expect(page.getByTestId("account-link")).toContainText("Ada Lovelace");
  await signOut();
});

test("refuses a passkey that Pitrus does not know", async ({ browser }) => {
  const other = await browser.newContext(contextOptions());
  const stranger = await other.newPage();
  await addAuthenticatorWithUnknownPasskey(stranger, "localhost");
  await stranger.goto("/sign-in");
  await stranger.getByRole("button", { name: m.signIn.passkey }).click();
  await expect(stranger.getByRole("alert")).toHaveText(m.errors.unknown_passkey);
  await other.close();
});

test("refuses a wrong recovery code, and signs in with a recovery code only once", async () => {
  const [code = ""] = recoveryCodes;
  await typeRecoveryCode(page, m, "AAAA-BBBB-CCCC-DDDD");
  await expect(page.getByLabel(m.recover.file.code, { exact: true })).toHaveAccessibleDescription(
    new RegExp(m.errors.invalid_recovery_code.slice(0, 20), "u"),
  );

  await page.getByLabel(m.recover.file.code, { exact: true }).fill(code.toLowerCase());
  await page.getByRole("button", { name: m.recover.file.submit }).click();
  await expect(page.getByRole("heading", { name: m.recover.way.title })).toBeVisible();
  // Whoever goes on without a new way in is reminded of it.
  await page.goto("/");
  await expect(page.getByRole("status").filter({ hasText: m.overview.recoveryWarning })).toBeVisible();
  await signOut();

  await typeRecoveryCode(page, m, code);
  await expect(page.getByText(m.errors.invalid_recovery_code)).toBeVisible();

  await page.goto("/sign-in");
  await page.getByRole("button", { name: m.signIn.passkey }).click();
  await expect(page.getByRole("heading", { name: m.overview.title })).toBeVisible();
});

test("shows the audit log in the language of the interface, without any secret", async () => {
  await page.getByRole("navigation", { name: m.nav.label }).getByRole("link", { name: m.nav.auditLog }).click();
  await expect(page.getByRole("heading", { name: m.audit.title })).toBeVisible();
  const table = page.getByTestId("audit-log");
  await expect(table.getByRole("columnheader", { name: m.audit.when })).toBeVisible();

  const row = (action: string) => table.locator(`tr[data-action="${action}"]`);
  await expect(row("setup_refused")).toHaveCount(1);
  await expect(row("setup_refused")).toContainText(m.audit.nobody);
  await expect(row("account_created")).toContainText(m.audit.actions.accountCreatedSetupToken);
  await expect(row("account_created")).toContainText("Ada Lovelace");
  await expect(row("signed_in")).toHaveCount(3);
  await expect(row("signed_in").filter({ hasText: m.audit.actions.signedInPasskey })).toHaveCount(2);
  await expect(
    row("signed_in").filter({ hasText: format(m.audit.actions.signedInRecoveryCode, { count: "9" }) }),
  ).toHaveCount(1);
  await expect(row("sign_in_failed").filter({ hasText: m.audit.actions.signInFailedPasskey })).toHaveCount(1);
  await expect(row("sign_in_failed").filter({ hasText: m.audit.actions.signInFailedRecoveryCode })).toHaveCount(2);
  await expect(row("signed_out")).toHaveCount(3);
  await expect(row("signed_out").first()).toContainText(m.audit.actions.signedOut);

  // The times are relative, in the language of the interface; the exact time, in the time zone of the browser, and
  // the time in UTC show on focus.
  const time = row("account_created").locator("time");
  const at = new Date((await time.getAttribute("datetime")) ?? "");
  const exact = (timeZone?: string) =>
    new Intl.DateTimeFormat(test.info().project.name, { timeZone, timeStyle: "medium", hourCycle: "h23" }).format(at);
  // The time lies at the bottom edge of the window: focusing it would scroll the page, and Reka UI closes a tooltip
  // when the page scrolls, which on a busy machine may come after the tooltip opened. Scroll first, let the scroll
  // be told (two frames), then focus.
  await time.scrollIntoViewIfNeeded();
  await page.evaluate("new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))");
  await time.focus();
  await expect(page.getByRole("tooltip")).toContainText(exact());
  await expect(page.getByRole("tooltip")).toContainText(`${exact("UTC")} UTC`);
  await expectAccessible(page);

  const content = await page.content();
  expect(content).not.toContain(SETUP_TOKEN);
  for (const code of recoveryCodes) {
    expect(content).not.toContain(code);
  }
});

test("filters the audit log on the server by person and by kind, grouped by day", async () => {
  const table = page.getByTestId("audit-log");
  const row = (action: string) => table.locator(`tr[data-action="${action}"]`);
  await expect(table.locator("tr.ui-table__group").first()).toContainText(m.audit.today);

  // Nobody signed in: the refused setup and the failed sign-ins, each marked as refused.
  await page.getByRole("combobox", { name: m.audit.person }).click();
  await page.getByRole("option", { name: m.audit.nobody }).click();
  await expect(row("account_created")).toHaveCount(0);
  await expect(row("setup_refused")).toHaveCount(1);
  await expect(row("signed_in")).toHaveCount(0);
  await expect(row("sign_in_failed").first()).toContainText(m.audit.nobody);
  await expect(row("setup_refused")).toContainText(m.audit.refused);

  // Then the sign-ins of everyone: no refused setup, which is a matter of accounts.
  await page.getByRole("button", { name: m.audit.clearFilters }).click();
  await page.getByRole("combobox", { name: m.audit.action }).click();
  await page.getByRole("option", { name: m.audit.kinds.signIns }).click();
  await expect(row("setup_refused")).toHaveCount(0);
  await expect(row("signed_in")).toHaveCount(3);
  await expect(row("signed_out")).toHaveCount(3);
  await expectAccessible(page);

  await page.getByRole("button", { name: m.audit.clearFilters }).click();
  await expect(row("account_created")).toHaveCount(1);
});

test("invites an administrator with a link that works once", async ({ browser }) => {
  await page.getByRole("navigation", { name: m.nav.label }).getByRole("link", { name: m.nav.administrators }).click();
  await page.getByRole("button", { name: m.administrators.invite }).click();
  const link = (await page.getByTestId("invitation-link").textContent()) ?? "";
  expect(link).toMatch(/\/invitation#[\w-]{43}$/u);

  const guestContext = await browser.newContext(contextOptions());
  const guest = await newPage(guestContext);
  await addAuthenticator(guest, { prf: true });
  await guest.goto(link);
  await expect(guest.getByRole("heading", { name: m.visit.account.guestTitle })).toBeVisible();
  await guest.getByLabel(m.setup.nameLabel).fill("Grace Hopper");
  await guest.getByRole("button", { name: m.visit.account.createPasskey }).click();
  expect(await finishRecoveryCodes(guest)).toHaveLength(10);
  await expect(guest.getByTestId("account-link")).toContainText("Grace Hopper");
  await guestContext.close();

  const lateContext = await browser.newContext(contextOptions());
  const late = await lateContext.newPage();
  await addAuthenticator(late);
  await late.goto(link);
  // A link that has served is said on arrival, before any name is typed.
  await expect(late.getByRole("heading", { name: m.invitation.expiredTitle })).toBeVisible();
  await expect(late.getByRole("alert")).toHaveText(m.invitation.expired);
  await expect(late.getByLabel(m.setup.nameLabel)).toBeHidden();
  await lateContext.close();

  await page.reload();
  await expect(page.getByTestId(/^administrator-/u)).toHaveCount(2);
  await expect(page.getByTestId("administrators")).toContainText("Grace Hopper");
  await expectAccessible(page);
  await page.getByRole("navigation", { name: m.nav.label }).getByRole("link", { name: m.nav.auditLog }).click();
  await expect(page.locator('tr[data-action="account_created"]').filter({ hasText: "Grace Hopper" })).toContainText(
    m.audit.actions.accountCreatedInvitation,
  );
  await expect(page.locator('tr[data-action="invitation_created"]')).toHaveCount(1);
});

test("creates one invitation per click, even when one is already shown", async () => {
  // The banner of the unconfirmed key links to the same page: the main menu is the one to use.
  await page.getByRole("navigation", { name: m.nav.label }).getByRole("link", { name: m.nav.administrators }).click();
  const invite = page.getByRole("button", { name: m.administrators.invite });
  let created = 0;
  const count = (request: { method(): string; url(): string }) => {
    if (request.method() === "POST" && request.url().endsWith("/api/invitations")) {
      created += 1;
    }
  };
  page.on("request", count);
  await invite.click();
  const first = (await page.getByTestId("invitation-link").textContent()) ?? "";
  expect(first).not.toBe("");
  // A second click while the first one works is ignored: the button is disabled until it is done. Without that,
  // Chromium refuses the second ceremony while the first runs, so no second invitation is created, but the screen
  // shows an error: the test looks for one too.
  await invite.dblclick();
  await expect(page.getByTestId("invitation-link")).not.toHaveText(first);
  await expect(invite).toBeEnabled();
  await expect(page.getByRole("alert")).toHaveCount(0);
  page.off("request", count);
  expect(created).toBe(2);
});

test("after losing the passkey, a recovery code makes a new way in, and closes the other sessions", async ({
  browser,
}) => {
  await device.forgetPasskeys();
  await signOut();
  await page.getByRole("button", { name: m.signIn.passkey }).click();
  await expect(page.getByRole("alert")).toHaveText(m.errors.passkey_cancelled);
  await expect(page.getByText(m.signIn.passkeyElsewhere)).toBeVisible();

  // Another browser, signed in to the same account.
  const otherContext = await browser.newContext(contextOptions());
  const other = await otherContext.newPage();
  await typeRecoveryCode(other, m, recoveryCodes[3] ?? "");
  await expect(other.getByRole("heading", { name: m.recover.way.title })).toBeVisible();

  await typeRecoveryCode(page, m, recoveryCodes[1] ?? "");
  await expect(page.getByRole("heading", { name: m.recover.way.title })).toBeVisible();
  await other.reload();
  await expect(other.getByRole("heading", { name: m.signIn.title, level: 1 })).toBeVisible();
  // The session of the other browser was closed: its sign-in page says so.
  await expect(other.getByTestId("session-ended")).toHaveText(m.errors.session_ended);
  await otherContext.close();

  // A code alone: the backups stay closed, and the page says so before and after.
  await expect(page.getByText(m.recover.way.backupsClosed)).toBeVisible();
  await expectAccessible(page);
  await page.getByRole("button", { name: m.visit.account.createPasskey }).click();
  await expect(page.getByRole("heading", { name: m.recover.done.title })).toBeVisible();
  await expect(page.getByText(m.recover.done.leadClosed)).toBeVisible();
  await expect(page.getByRole("heading", { name: m.recover.done.openBackups })).toBeVisible();
  await expect(page.getByTestId("former-way")).toHaveCount(1);
  await expectAccessible(page);

  // The former passkey is still among the ways in, until its owner removes it.
  await page.goto("/settings/security");
  await expect(page.getByText(format(m.security.codesLeft, { count: "7" }))).toBeVisible();
  await expect(page.getByRole("heading", { name: m.security.openWithFile })).toBeVisible();
  await page.getByTestId("change-ways").click();
  await expect(page.getByTestId("passkey")).toHaveCount(2);

  await signOut();
  await page.getByRole("button", { name: m.signIn.passkey }).click();
  await expect(page.getByRole("heading", { name: m.overview.title })).toBeVisible();
  await expect(page.getByText(m.overview.recoveryWarning)).toBeHidden();
});

test("makes a new file, after which the codes of the previous one stop working", async () => {
  await page.getByTestId("account-link").click();
  // The backups are closed to this account: the file holds its codes alone.
  const { name, text } = await newRescueFile(page, m);
  expect(name).toBe("pitrus-recovery-codes.txt");
  const replaced = codesOf(text);
  expect(replaced).toHaveLength(10);
  await expect(page.getByText(format(m.security.codesLeft, { count: "10" }))).toBeVisible();
  await expect(page.getByText(m.security.newFileMade)).toBeVisible();

  await signOut();
  await typeRecoveryCode(page, m, recoveryCodes[2] ?? "");
  await expect(page.getByText(m.errors.invalid_recovery_code)).toBeVisible();
  await page.goto("/sign-in");
  await page.getByRole("button", { name: m.signIn.passkey }).click();
  // The menu shows before the sign-in leads to the overview, which would then take the place of the security.
  await expect(page.getByRole("heading", { name: m.overview.title, level: 1 })).toBeVisible();
  await page.getByTestId("account-link").click();
  await expect(page.getByRole("heading", { name: m.security.title, level: 1 })).toBeVisible();
  recoveryCodes = [...recoveryCodes, ...replaced];
});

test("switches the language from the header, and keeps the choice", async () => {
  const french = test.info().project.name === "fr";
  const other = french ? en : fr;
  // The button shows the language in use, and the menu lists each language in its own words, the one in use ticked.
  await page
    .getByRole("button", {
      name: format(m.kit.labelValue, { label: m.language.label, value: m.language[french ? "fr" : "en"] }),
    })
    .click();
  await expect(page.getByRole("menuitemradio", { name: m.language[french ? "fr" : "en"] })).toHaveAttribute(
    "aria-checked",
    "true",
  );
  await page.getByRole("menuitemradio", { name: french ? m.language.en : m.language.fr }).click();
  await expect(page.getByRole("heading", { name: other.security.title, level: 1 })).toBeVisible();
  await page.reload();
  await expect(page.getByRole("heading", { name: other.security.title, level: 1 })).toBeVisible();
  await page
    .getByRole("button", {
      name: format(other.kit.labelValue, { label: other.language.label, value: other.language[french ? "en" : "fr"] }),
    })
    .click();
  await page.getByRole("menuitemradio", { name: french ? m.language.fr : m.language.en }).click();
  await expect(page.getByRole("heading", { name: m.security.title, level: 1 })).toBeVisible();
});

test("serves the notices of the software it bundles", async () => {
  const response = await page.request.get("/THIRD-PARTY-LICENSES.txt");
  expect(response.status()).toBe(200);
  const text = await response.text();
  for (const name of [
    /^reka-ui \d/mu,
    // vue only re-exports its packages, which hold the code.
    /^@vue\/runtime-core \d/mu,
    /^@fontsource-variable\/geist \d/mu,
    /^@fontsource-variable\/geist-mono \d/mu,
  ]) {
    expect(text).toMatch(name);
  }
  // The fonts come with the text of their license, the SIL Open Font License.
  expect(text).toMatch(/SIL OPEN FONT LICENSE/iu);
  // Only the packages whose code is in the interface, each with the text of its license: the development tools of
  // Vue, which the build reads and drops, are not.
  expect(text).not.toMatch(/^@vue\/devtools-/mu);
  expect(text).not.toContain("holds no license file");
});

test("serves no gallery of the kit: it exists in development only", async () => {
  await page.goto("/gallery/button");
  await expect(page.getByRole("heading", { name: m.notFound.title, level: 1 })).toBeVisible();
});

test("ran without an error in the console, such as a script blocked by the content security policy", () => {
  expect(problems).toEqual([]);
});
