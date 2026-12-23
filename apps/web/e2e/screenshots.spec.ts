import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

import { type BrowserContext, expect, type Locator, type Page, test } from "@playwright/test";

import { en } from "../src/i18n/en.ts";
import { es } from "../src/i18n/es.ts";
import { fr } from "../src/i18n/fr.ts";
import type { Messages } from "../src/i18n/messages.ts";
import { addAuthenticator } from "./authenticator.ts";
import { languageOf, PLATFORM_KEY, SCREENS_DIR, SCREENS_SIZES, SCREENS_VIEWPORT, SETUP_TOKEN } from "./settings.ts";
import { finishKeySetup, finishMasterKey } from "./steps.ts";

// The screenshots of the public site (apps/site, docs/adr/0051): the real screens, on the scene of the development
// entry of the server made for them (apps/server/src/e2e.ts, PITRUS_E2E_SCENE=screenshots: a fake platform with three
// databases and a fake agent that writes several days of backups), in each language of the interface, in the light
// and the dark theme, at twice the pixels of the CSS for sharp screens. Never retouched: `pnpm screenshots` takes
// them again. Each is named <screen>-<language>-<theme>.webp, the language by its code on the site,
// encoded by Chromium itself; their sizes in CSS pixels, the same in every language and theme, go to SCREENS_SIZES for
// the site.
// The journey: an installation set up with an alert channel, its agent installed, three databases protected; then
// the protection of one, the restore screen with a minute chosen, a restore in progress then finished, the check of a
// copy back of the restored database, the applications connected to the original, then a second check once they are
// stopped, and the copy back's confirmation with the original's name typed: the restore screen, the finished restore,
// the first check and the confirmation are the four slides of the carousel on the home page of the site
// (RestoreCarousel.vue), one per step. The overview is not taken: its screen is to be redesigned first. The data hold no secret of anyone: the keys and tokens are those of the tests, and none of
// them is on a screen.

test.describe.configure({ mode: "serial" });

const MESSAGES: Record<string, Messages> = { en, fr, es };

/** The quality of the WebP pictures: a fraction of the weight of a PNG, the text still sharp. */
const WEBP_QUALITY = 0.8;

/** The pixels of the pictures for one pixel of the CSS: sharp on the screens that have two. */
const SCALE = 2;

/** The interface's sidebar and top bar, left out of the pictures clipped to the main column (App.vue). */
const SIDEBAR_WIDTH = 232;
const TOP_BAR_HEIGHT = 52;

/**
 * What a picture holds, in CSS pixels, the same in every language and theme: a whole window of that size, or a part
 * of the page.
 */
type Area =
  | { readonly window: true; readonly width: number; readonly height: number }
  | { readonly window: false; readonly x: number; readonly y: number; readonly width: number; readonly height: number };

/** The main column under the top bar, to a height of its own. */
function column(height: number): Area {
  return {
    window: false,
    x: SIDEBAR_WIDTH,
    y: TOP_BAR_HEIGHT,
    width: SCREENS_VIEWPORT.width - SIDEBAR_WIDTH,
    height,
  };
}

/**
 * The height of the slides of the restore's carousel: one, so that the page does not jump from a slide to the next; the
 * restored database's, its steps and its tables whole in every language, the tallest, and none left half empty.
 */
const FRAME_HEIGHT = 740;

/**
 * What each screen's picture holds: the main column, where the rest of the window says nothing. The slides of the
 * restore's carousel share a size, each cropped down the column to what it shows (`cropAt`).
 */
const AREAS = {
  protect: column(600),
  restore: column(FRAME_HEIGHT),
  procedure: column(470),
  restored: column(FRAME_HEIGHT),
  check: column(FRAME_HEIGHT),
  confirm: column(FRAME_HEIGHT),
} as const satisfies Record<string, Area>;

/** How far down the page each picture starts below the top bar, in CSS pixels: from its top unless cropped. */
const offsets: Partial<Record<keyof typeof AREAS, number>> = {};

/** The picture's area on the page, its crop applied. */
function areaOf(name: keyof typeof AREAS): Area {
  const area = AREAS[name];
  return area.window ? area : { ...area, y: area.y + (offsets[name] ?? 0) };
}

/**
 * Crops a picture down the column: so that it starts `margin` above an element, or ends `margin` below it. The same
 * element in every language, whose texts are not of one length.
 */
async function cropAt(
  name: keyof typeof AREAS,
  element: Locator,
  edge: "top" | "bottom",
  margin: number,
): Promise<void> {
  const box = await element.boundingBox();
  if (box === null) throw new Error(`The ${name} screen does not show what it is cropped at.`);
  const scroll = await page.evaluate<number>("window.scrollY");
  const top = box.y + scroll - TOP_BAR_HEIGHT;
  const offset = edge === "top" ? top - margin : top + box.height + margin - AREAS[name].height;
  offsets[name] = Math.max(0, Math.round(offset));
}

function format(text: string, values: Record<string, string>): string {
  return text.replace(/\{(\w+)\}/gu, (_, name: string) => values[name] ?? "");
}

let m: Messages;
let language: string;
let context: BrowserContext;
let page: Page;

test.beforeAll(async ({ browser }, testInfo) => {
  language = languageOf(testInfo.project.name).name;
  m = MESSAGES[language] ?? en;
  // The time zone of the machine, in which the test types the minute to restore to.
  const { baseURL, locale } = testInfo.project.use;
  context = await browser.newContext({
    ...(baseURL === undefined ? {} : { baseURL }),
    ...(locale === undefined ? {} : { locale }),
    viewport: SCREENS_VIEWPORT,
    deviceScaleFactor: SCALE,
    acceptDownloads: true,
  });
  page = await context.newPage();
  await addAuthenticator(page, { prf: true });
  mkdirSync(SCREENS_DIR, { recursive: true });
});

test.afterAll(async () => {
  await context.close();
  // The same in every language: each run writes them alike.
  const sizes = Object.fromEntries(
    Object.entries(AREAS).map(([name, area]) => [name, { width: area.width, height: area.height }]),
  );
  mkdirSync(dirname(SCREENS_SIZES), { recursive: true });
  writeFileSync(SCREENS_SIZES, `${JSON.stringify(sizes, null, 2)}\n`);
});

/** Takes the screen in both themes, the page following the system's, as on a first visit. */
async function shoot(name: keyof typeof AREAS): Promise<void> {
  const area = areaOf(name);
  // No tooltip, focus ring nor toast on the picture.
  await page.mouse.move(0, 0);
  await page.evaluate("document.activeElement?.blur()");
  await expect(page.locator(".ui-toast")).toHaveCount(0, { timeout: 10_000 });
  if (area.window) await page.setViewportSize({ width: area.width, height: area.height });
  // An area within the window is taken from the window: a picture of the whole page resizes it for a moment, to a
  // width a phone's, and a screen that follows the width answers it (the procedure's, which then sends a gesture to a
  // computer, closing its open dialog).
  const scroll = await page.evaluate<{ x: number; y: number }>("({ x: window.scrollX, y: window.scrollY })");
  const { x, y, width, height } = area.window ? { x: 0, y: 0, ...area } : area;
  const inWindow =
    area.window ||
    (x >= scroll.x &&
      y >= scroll.y &&
      x + width <= scroll.x + SCREENS_VIEWPORT.width &&
      y + height <= scroll.y + SCREENS_VIEWPORT.height);
  const clip = area.window || !inWindow ? { x, y, width, height } : { x: x - scroll.x, y: y - scroll.y, width, height };
  for (const theme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" });
    const png = await page.screenshot({ animations: "disabled", clip, fullPage: !inWindow });
    const file = `${SCREENS_DIR}/${name}-${language}-${theme}.webp`;
    writeFileSync(file, await webp(png));
  }
  await page.setViewportSize(SCREENS_VIEWPORT);
}

/** The picture in WebP, encoded by the browser on a page of its own, so that no image library is needed. */
async function webp(png: Buffer): Promise<Buffer> {
  const encoder = await context.newPage();
  try {
    // A string, the DOM types being outside the tests' configuration.
    const url = await encoder.evaluate<string>(`(async (source) => {
      const image = new Image();
      image.src = "data:image/png;base64," + source;
      await image.decode();
      const canvas = document.createElement("canvas");
      canvas.width = image.naturalWidth;
      canvas.height = image.naturalHeight;
      canvas.getContext("2d").drawImage(image, 0, 0);
      return canvas.toDataURL("image/webp", ${String(WEBP_QUALITY)});
    })(${JSON.stringify(png.toString("base64"))})`);
    if (!url.startsWith("data:image/webp;base64,")) {
      throw new Error("The browser did not encode the screenshot in WebP.");
    }
    return Buffer.from(url.slice(url.indexOf(",") + 1), "base64");
  } finally {
    await encoder.close();
  }
}

async function procedureReaches(state: string): Promise<void> {
  await expect(page.getByTestId("procedure-state")).toHaveText(state, { timeout: 15_000 });
}

/** Has the procedure look again until the fake agent's state shows what it waits for. */
async function resumeUntilFinished(): Promise<void> {
  await expect(async () => {
    await page.getByTestId("procedure-run").click({ timeout: 2000 });
    await expect(page.getByTestId("procedure-state")).toHaveText(m.procedure.stateFinished, { timeout: 2000 });
  }).toPass({ timeout: 20_000 });
}

/** Types a local day and time, part by part, into the restore screen's picker. */
async function chooseMinute(at: Date): Promise<void> {
  const day = page.getByRole("group", { name: m.restoreDatabase.day });
  for (const [part, typed] of [
    ["month", at.getMonth() + 1],
    ["day", at.getDate()],
    ["year", at.getFullYear()],
  ] as const) {
    await day.locator(`[data-reka-date-field-segment="${part}"]`).focus();
    await page.keyboard.type(String(typed));
  }
  const time = page.getByRole("group", { name: m.restoreDatabase.time });
  await time.locator('[data-reka-time-field-segment="hour"]').focus();
  await page.keyboard.type(String(at.getHours()).padStart(2, "0"));
  await time.locator('[data-reka-time-field-segment="minute"]').focus();
  await page.keyboard.type(String(at.getMinutes()).padStart(2, "0"));
}

/** Opens the protection of a database of the platform. */
async function openProtection(name: string): Promise<void> {
  await page.goto("/databases");
  await page
    .getByTestId("platform-databases")
    .locator(`[data-platform-database="${name}"]`)
    .getByRole("link", { name: m.databases.protect })
    .click();
  await expect(page.getByRole("heading", { name: format(m.protect.title, { name }) })).toBeVisible();
}

/** Protects a database whose agent is installed, from its protection's page, once the restart is agreed to. */
async function protect(): Promise<void> {
  await expect(page.getByText(m.protect.agentReady)).toBeVisible();
  await page.getByRole("button", { name: m.protect.submit }).click();
  await expect(page.getByText(m.procedure.kindActivate, { exact: true })).toBeVisible();
  await page.getByTestId("procedure-run").click();
  await procedureReaches(m.procedure.stateUnconfirmed);
  await page.getByLabel(m.procedure.agree).check();
  await page.getByTestId("procedure-run").click();
  await procedureReaches(m.procedure.stateWaiting);
  await resumeUntilFinished();
}

test("sets up an installation with an alert channel, and installs the agent", async () => {
  await page.goto("/setup");
  await page.getByLabel(m.setup.tokenLabel).fill(SETUP_TOKEN);
  await page.getByLabel(m.setup.nameLabel).fill("Ada Lovelace");
  await page.getByRole("button", { name: m.setup.submit }).click();
  await expect(page.getByTestId("recovery-codes").locator("code")).toHaveCount(10);
  await page.getByLabel(m.recoveryCodes.confirm).check();
  await page.getByRole("button", { name: m.recoveryCodes.continue }).click();
  await finishKeySetup(page, m);
  await finishMasterKey(page, m);

  await page.goto("/settings");
  await page.getByLabel(m.settings.endpoint, { exact: true }).fill("https://storage.example.invalid");
  await page.getByLabel(m.settings.region, { exact: true }).fill("test-region");
  await page.getByLabel(m.settings.bucket, { exact: true }).fill("test-bucket");
  await page.getByLabel(m.settings.prefix, { exact: true }).fill("pitrus");
  await page.getByLabel(m.settings.accessKeyId, { exact: true }).fill("e2e-access-key-id");
  await page.getByLabel(m.settings.secretAccessKey).fill("e2e-storage-secret-0123456789");
  await page.getByLabel(m.settings.retentionLifecycle).check();
  await page.getByRole("button", { name: m.settings.saveStorage }).click();
  await expect(page.locator("#storage").getByRole("status")).toHaveText(m.settings.saved);

  const access = page.locator("#access");
  await access.getByLabel(m.settings.modeSealed).check();
  await access.getByLabel(format(m.settings.panelLabel, { platform: "Dokploy" })).fill("https://panel.example.invalid");
  await access.getByRole("button", { name: m.settings.saveAccess }).click();
  await access.getByLabel(m.settings.keyLabel).fill(PLATFORM_KEY);
  await access.getByRole("button", { name: m.settings.sealKey }).click();
  await expect(page.getByTestId("platform-key-state")).toHaveText(m.settings.keySealedState);
  await access.getByRole("button", { name: m.settings.unlockAndHandOver }).click();
  await expect(page.getByTestId("platform-key-held")).not.toHaveText(m.settings.notHeld);

  // An alert channel: the installation has nothing left to set up.
  const alerts = page.locator("#alerts");
  await alerts.getByLabel(m.settings.url).fill("https://alerts.example.invalid/hook/screenshots-0123456789");
  await alerts.getByRole("button", { name: m.settings.saveAlert }).click();
  await expect(alerts.getByRole("status")).toHaveText(m.settings.saved);

  await openProtection("shop");
  await page.getByRole("button", { name: m.protect.install }).click();
  await procedureReaches(m.procedure.stateReady);
  await page.getByTestId("procedure-run").click();
  await procedureReaches(m.procedure.stateWaiting);
  await resumeUntilFinished();
});

test("protects three databases, taking the protection of one", async () => {
  test.setTimeout(120_000);
  await page.getByRole("link", { name: m.procedure.next }).click();
  await protect();
  await openProtection("crm");
  await expect(page.getByText(m.protect.agentReady)).toBeVisible();
  await expect(page.getByLabel(m.protect.version)).toHaveValue("17");
  await shoot("protect");
  await protect();
  await openProtection("analytics");
  await protect();
});

test("waits for the monitoring to read the three databases", async () => {
  test.setTimeout(60_000);
  await page.goto("/");
  await expect(page.getByRole("heading", { name: m.overview.title })).toBeVisible();
  await expect(page.getByTestId("next-steps")).toHaveCount(0);
  // A round of the monitoring that reads the three databases' chains, then their windows.
  const monitoring = page.getByTestId("monitoring");
  await expect(async () => {
    await monitoring.getByRole("button", { name: m.monitoring.checkNow }).click({ timeout: 2000 });
    await expect(monitoring.locator("[data-database]")).toHaveCount(3, { timeout: 2000 });
    await expect(monitoring.getByText(m.monitoring.windowNone)).toHaveCount(0, { timeout: 2000 });
  }).toPass({ timeout: 30_000 });
  await expect(page.getByTestId("history-unprotected")).toHaveCount(0);
  await expect(monitoring.getByTestId("failures")).toHaveCount(0);
});

test("takes the restore screen, yesterday afternoon chosen", async () => {
  await page.goto("/databases");
  await page
    .getByTestId("databases")
    .locator("[data-database]")
    .filter({ hasText: "shop" })
    .getByRole("link", { name: m.databases.restore })
    .click();
  await expect(page.getByRole("heading", { name: format(m.restoreDatabase.title, { name: "shop" }) })).toBeVisible();
  await expect(page.getByTestId("restore-window").getByText(m.restoreDatabase.gapNote)).toHaveCount(0);
  const at = new Date();
  at.setDate(at.getDate() - 1);
  at.setHours(14, 30, 0, 0);
  await chooseMinute(at);
  await expect(page.getByTestId("restore-submit")).toBeEnabled();
  // The page from its title: the day lit in the calendar, the time, the minute they make, and the button that restores
  // to it.
  await cropAt("restore", page.getByRole("heading", { level: 1 }), "top", 14);
  await shoot("restore");
});

test("takes a restore in progress", async () => {
  test.setTimeout(90_000);
  await page.getByTestId("restore-submit").click();
  await page.getByRole("dialog").getByTestId("restore-confirm").click();
  await expect(page.getByText(m.procedure.kindRestore, { exact: true })).toBeVisible();
  await procedureReaches(m.procedure.stateReady);
  await page.getByTestId("procedure-run").click();
  // The scene holds the restore's download job: the steps before it are done, and it is the one in progress.
  await procedureReaches(m.procedure.stateRunning);
  await expect(page.locator(".ui-step--current")).toHaveCount(1);
  await expect(page.locator(".ui-step--done").first()).toBeVisible();
  await shoot("procedure");
  await expect(page.getByTestId("procedure-state")).toHaveText(m.procedure.stateFinished, { timeout: 60_000 });
  await expect(page.locator(".ui-step--current")).toHaveCount(0);
  // From the steps, all done: the restored database running next to the original, and each of its tables with its
  // rows, whole in every language.
  await cropAt("restored", page.getByTestId("procedure-steps"), "top", 24);
  await shoot("restored");
});

test("takes the check of a copy back of the restored database", async () => {
  await page.getByRole("link", { name: m.procedure.toDatabases }).click();
  await page.getByTestId("restored-databases").getByTestId("switch-over").click();
  await page.getByRole("menuitem", { name: m.switchover.copyBack }).click();
  await expect(page.getByText(m.procedure.kindCopyBackCheck, { exact: true })).toBeVisible();
  await page.getByTestId("procedure-run").click();
  await procedureReaches(m.procedure.stateFinished);
  await expect(page.getByTestId("copy-back-check")).toContainText("storefront-1");
  await expect(page.getByTestId("copy-back-refused")).toHaveCount(0);
  // The page from its top, its title included: the procedure, what the check found in each database of the instance
  // and the clients connected to the original, and the button that shows the copy back.
  await cropAt("check", page.getByRole("main").locator(":scope > *").first(), "top", 14);
  await shoot("check");
});

test("takes the confirmation of the copy back, the original's name typed", async () => {
  test.setTimeout(90_000);
  // The applications stopped, as the check asks: a second check finds no client connected, and the copy back is
  // planned from it.
  const first = page.url();
  await page.getByRole("button", { name: m.switchover.checkAgain }).click();
  await expect(page).not.toHaveURL(first);
  await page.getByTestId("procedure-run").click();
  await procedureReaches(m.procedure.stateFinished);
  await expect(page.getByTestId("copy-back-check")).toContainText("postgres");
  await expect(page.getByTestId("copy-back-check")).not.toContainText("storefront-1");
  await page.getByTestId("copy-back").click();
  await expect(page.getByText(m.procedure.kindCopyBack, { exact: true })).toBeVisible();
  await procedureReaches(m.procedure.stateReady);
  await page.getByTestId("procedure-run").click();
  await procedureReaches(m.procedure.stateUnconfirmed);
  await page.getByTestId("switchover-confirm").click();
  const dialog = page.getByRole("alertdialog");
  await dialog.getByRole("textbox").fill("shop");
  const confirm = dialog.getByRole("button", { name: m.switchover.confirmCopyBack, exact: true });
  await expect(confirm).toBeEnabled();
  // The dialog in the middle, on the page it dims, from the procedure's steps to the end of what the copy back does.
  await cropAt("confirm", page.getByTestId("procedure-steps"), "top", 24);
  // The dialog's opening done, and its field without the caret's blink: the picture holds the name typed.
  await page.evaluate("document.activeElement?.blur()");
  await shoot("confirm");
});
