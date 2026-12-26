import { type ChildProcess, spawn } from "node:child_process";
import { rm } from "node:fs/promises";

import { type BrowserContext, devices, expect, type Page, test } from "@playwright/test";

import { en } from "../src/i18n/en.ts";
import { es } from "../src/i18n/es.ts";
import { fr } from "../src/i18n/fr.ts";
import type { Messages } from "../src/i18n/messages.ts";
import { expectAccessible } from "./accessibility.ts";
import { addAuthenticator } from "./authenticator.ts";
import { expectComplete } from "./completeness.ts";
import { languageOf, portOf, serverOf, SETUP_TOKEN } from "./settings.ts";
import {
  type Access,
  codesOf,
  confirmWithPassword,
  downloaded,
  finishRescueFile,
  saveVisitPlatform,
  saveVisitStorage,
  totpCode,
} from "./steps.ts";

// The first visit (docs/adr/0057), from an empty installation to the choice of a first database, with each of the
// three ways to sign in, on a desktop and on a phone, in every language of the interface. The page is closed at each
// step: what is saved stays, and the visit goes on from the first step that is missing. Each test has a server of its
// own, which it starts on an empty tool data: an installation is visited once.

const MESSAGES: Record<string, Messages> = { en, fr, es };
const PASSWORD = "correct horse battery staple";
const PLATFORM = "Dokploy";

function format(text: string, values: Record<string, string>): string {
  return text.replace(/\{(\w+)\}/gu, (_, name: string) => values[name] ?? "");
}

let m: Messages;
let server: ChildProcess | undefined;
let context: BrowserContext;
let page: Page;
const problems: string[] = [];
const sent: string[] = [];

/** Starts the server of the project on an empty tool data, and waits until it answers. */
async function startServer(project: string): Promise<void> {
  const { args, env, data } = serverOf(project);
  await rm(data, { recursive: true, force: true });
  const started = spawn(process.execPath, args, {
    env: { ...process.env, ...env },
    stdio: ["ignore", "ignore", "inherit"],
  });
  server = started;
  await expect(async () => {
    expect(started.exitCode).toBeNull();
    const answer = await fetch(`http://127.0.0.1:${String(portOf(project))}/api/status`);
    expect(answer.status).toBe(200);
  }).toPass({ timeout: 20_000, intervals: [100, 250] });
}

async function stopServer(): Promise<void> {
  const running = server;
  server = undefined;
  if (running?.exitCode !== null) return;
  const ended = new Promise((resolve) => running.once("exit", resolve));
  running.kill("SIGTERM");
  await ended;
}

async function openPage(): Promise<void> {
  page = await context.newPage();
  page.on("console", (message) => {
    // The refusals the tests provoke, said by the browser too.
    if (message.type() === "error" && !/status of 4(?:0[0139]|22|29)/u.test(message.text())) {
      problems.push(message.text());
    }
  });
  page.on("pageerror", (error) => problems.push(error.message));
}

/** The page closed, then Pitrus opened again: the visit says what is saved, and goes on from what is missing. */
async function comesBack(goOn: string, screen: string): Promise<void> {
  await page.goto("/databases");
  await expect(page).toHaveURL(/\/visit$/u);
  await expect(page.getByRole("heading", { name: m.visit.resume.title })).toBeVisible();
  await expectComplete(page, m, screen);
  await page.getByRole("link", { name: format(goOn, { platform: PLATFORM }) }).click();
}

const DEVICES = {
  desktop: { viewport: { width: 1280, height: 900 } },
  phone: { ...devices["Pixel 7"], defaultBrowserType: undefined },
} as const;
const WAYS = [
  { way: "passkey", access: "sealed" },
  { way: "totp", access: "disposable" },
  { way: "password", access: "manual" },
] as const satisfies readonly { way: string; access: Access }[];

/** The account, with the way to sign in chosen; gives the key of its TOTP, if it has one. */
async function createAccount(way: (typeof WAYS)[number]["way"]): Promise<string | undefined> {
  await page.getByLabel(m.setup.tokenLabel, { exact: true }).fill(SETUP_TOKEN);
  await page.getByLabel(m.setup.nameLabel).fill("Zoé");
  await page.getByRole("radio", { name: m.visit.account[way] }).first().check();
  if (way === "passkey") {
    await page.getByRole("button", { name: m.visit.account.createPasskey }).click();
    return undefined;
  }
  const password = page.getByLabel(m.visit.account.passwordLabel, { exact: true });
  const again = page.getByLabel(m.visit.account.again, { exact: true });
  const submit = page.getByRole("button", {
    name: way === "totp" ? m.visit.account.setUpTotp : m.visit.account.create,
  });
  // What is wrong is said under its field, before anything is sent.
  await password.fill("too short");
  await again.fill("too short");
  await submit.click();
  await expect(page.getByText(format(m.errors.password_too_short, { count: "9" }))).toBeVisible();
  await password.fill(PASSWORD);
  await again.fill(`${PASSWORD}!`);
  await submit.click();
  await expect(page.getByText(m.errors.passwords_differ)).toBeVisible();
  await expectComplete(page, m, `the account, ${way}`);
  await again.fill(PASSWORD);
  await submit.click();
  if (way === "password") return undefined;
  await expect(page.getByRole("heading", { name: m.visit.totp.title })).toBeVisible();
  const secret = (await page.getByTestId("totp-secret").textContent()) ?? "";
  await expectComplete(page, m, "the TOTP");
  await expectAccessible(page);
  const code = page.getByLabel(m.visit.totp.code);
  await code.fill("000000");
  await page.getByRole("button", { name: m.visit.account.create }).click();
  await expect(page.getByText(m.errors.totp_refused)).toBeVisible();
  const shown = totpCode(secret);
  await code.fill(`${shown.slice(0, 3)} ${shown.slice(3)}`);
  await page.getByRole("button", { name: m.visit.account.create }).click();
  return secret;
}

test.beforeEach(() => {
  m = MESSAGES[languageOf(test.info().project.name).name] ?? en;
  problems.length = 0;
  sent.length = 0;
});

test.afterEach(async () => {
  await context.close();
  await stopServer();
});

for (const [device, options] of Object.entries(DEVICES)) {
  for (const { way, access } of WAYS) {
    test(`goes to its end with ${way}, on a ${device}, the page closed at each step`, async ({ browser }, testInfo) => {
      test.setTimeout(120_000);
      const project = testInfo.project.name;
      await startServer(project);
      context = await browser.newContext({
        ...options,
        baseURL: `http://localhost:${String(portOf(project))}`,
        locale: languageOf(project).locale,
        acceptDownloads: true,
      });
      context.on("request", (request) => {
        if (new URL(request.url()).pathname.startsWith("/api/")) sent.push(request.postData() ?? "");
      });
      await openPage();
      await addAuthenticator(page, { prf: true });

      // Before the account, nothing is saved: a page closed comes back to the welcome.
      await page.goto("/");
      await expect(page).toHaveURL(/\/setup$/u);
      await expect(page.getByRole("heading", { name: m.visit.welcome.title })).toBeVisible();
      await expectComplete(page, m, "the welcome");
      await expectAccessible(page);
      await page.getByRole("link", { name: m.visit.welcome.start }).click();
      await expect(page.getByRole("heading", { name: m.visit.account.title })).toBeVisible();
      await expectComplete(page, m, "the account");
      await expectAccessible(page);
      await page.goto("/visit/storage");
      await expect(page).toHaveURL(/\/setup$/u);
      await page.getByRole("link", { name: m.visit.welcome.start }).click();
      const secret = await createAccount(way);

      await expect(page.getByRole("heading", { name: m.visit.storage.title })).toBeVisible();
      await expectComplete(page, m, "the storage");
      await expectAccessible(page);
      await comesBack(m.visit.resume.goOnStorage, "the visit resumed at the storage");
      // The bucket does not exist: said under its field, and nothing is saved.
      await page.getByLabel(m.visit.storage.endpoint).fill("https://storage.example.invalid");
      await page.getByLabel(m.visit.storage.bucket).fill("refused-bucket");
      await page.getByLabel(m.visit.storage.accessKeyId).fill("e2e-access-key-id");
      await page.getByLabel(m.visit.storage.secretAccessKey, { exact: true }).fill("e2e-storage-secret-0123456789");
      await page.getByRole("button", { name: m.visit.check }).click();
      await expect(page.getByLabel(m.visit.storage.bucket)).toHaveAccessibleDescription(
        new RegExp(m.errors.storage_bucket_refused.slice(0, 20), "u"),
      );
      await saveVisitStorage(page, m);
      await expectComplete(page, m, "the platform");
      await expectAccessible(page);

      await comesBack(m.visit.resume.goOnPlatform, "the visit resumed at the platform");
      // Going back, the storage saved is there, its secret kept.
      await page.getByRole("link", { name: m.visit.back }).click();
      await expect(page.getByLabel(m.visit.storage.bucket)).toHaveValue("test-bucket");
      await page.getByRole("button", { name: m.visit.check }).click();
      if (access === "sealed") {
        const key = page.getByLabel(format(m.visit.platform.key, { platform: PLATFORM }), { exact: true });
        await key.fill("not-the-key-of-the-platform");
        await page.getByRole("button", { name: m.visit.check }).click();
        await expect(page.getByText(format(m.errors.platform_key_refused, { platform: PLATFORM }))).toBeVisible();
      }
      await saveVisitPlatform(page, m, access);
      await expectComplete(page, m, "the rescue file");
      await expectAccessible(page);

      await comesBack(m.visit.resume.goOnRescueFile, "the visit resumed at the rescue file");
      // The page closed once the file is downloaded loses it: the next one replaces its codes, and the page says so.
      const first = await downloaded(page, () =>
        page.getByRole("button", { name: m.visit.rescueFile.download }).click(),
      );
      await comesBack(m.visit.resume.goOnRescueFile, "the visit resumed after a first file");
      await expect(page.getByTestId("new-codes")).toBeVisible();
      await expectComplete(page, m, "the rescue file, made again");
      // Codes replaced, not made: the person confirms, a passkey alone or the password in its window.
      const file = await finishRescueFile(page, m, async () => {
        if (way === "passkey") return;
        await expect(page.getByTestId("confirm-window")).toBeVisible();
        await expectAccessible(page);
        await confirmWithPassword(page, m, PASSWORD, secret === undefined ? undefined : totpCode(secret, 1));
      });
      expect(new Set([...codesOf(first.text), ...file.recoveryCodes]).size).toBe(20);

      await expectComplete(page, m, "the alerts");
      await expectAccessible(page);
      await page.reload();
      await expect(page.getByRole("heading", { name: m.visit.alerts.title })).toBeVisible();
      if (way === "passkey") {
        const url = page.getByLabel(m.settings.url, { exact: true });
        await url.fill("https://alerts.example.invalid/hook/refused");
        await page.getByRole("button", { name: m.visit.alerts.try }).click();
        await expect(page.getByText(m.errors.alert_not_sent)).toBeVisible();
        await url.fill("https://alerts.example.invalid/hook/e2e");
        await page.getByRole("button", { name: m.visit.alerts.try }).click();
        await expect(page.getByTestId("alert-tried")).toBeVisible();
        await expectComplete(page, m, "the alerts, tried");
        await page.getByRole("button", { name: m.visit.alerts.save }).click();
      } else {
        await page.getByRole("link", { name: m.visit.alerts.skip }).click();
      }

      await expect(page.getByRole("heading", { name: m.visit.done.title })).toBeVisible();
      await expectComplete(page, m, "the end of the visit");
      await expectAccessible(page);
      await page.getByRole("link", { name: m.visit.done.protect }).click();
      await expect(page).toHaveURL(/\/databases$/u);
      // The visit is over: its steps are now in the settings.
      await page.goto("/visit/storage");
      await expect(page.getByRole("heading", { name: m.overview.title, level: 1 })).toBeVisible();

      // Neither the password nor a private key ever left the browser.
      for (const body of sent) {
        expect(body).not.toContain(PASSWORD);
        expect(body).not.toMatch(/AGE-SECRET-KEY/iu);
      }
      expect(problems).toEqual([]);
    });
  }
}
