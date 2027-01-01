import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

import { type BrowserContext, expect, type Locator, type Page, test } from "@playwright/test";

import { en as galleryEn } from "../src/gallery/en.ts";
import { fr as galleryFr } from "../src/gallery/fr.ts";
import { PAGES } from "../src/gallery/pages.ts";
import { en } from "../src/i18n/en.ts";
import { fr } from "../src/i18n/fr.ts";
import type { Messages } from "../src/i18n/messages.ts";
import { expectAccessible } from "./accessibility.ts";
import { languageOf, portOf } from "./settings.ts";

// The kit of the interface, on its gallery (src/gallery), built for the tests and served by the server with its
// content security policy: the automatic accessibility check of every page in both themes, the keyboard and the roles
// of the dialog, the menu, the searchable list and the date field, and no request to another origin, fonts included.

test.describe.configure({ mode: "serial" });

let m: Messages;
let g: typeof galleryFr;
let context: BrowserContext;
let page: Page;
let origin: string;
/** Console errors, such as what the content security policy blocks. */
const problems: string[] = [];
/** Requests to another origin than the server's. */
const foreign: string[] = [];

/** A text with its {placeholders} filled in. */
function format(text: string, values: Record<string, string>): string {
  return text.replace(/\{(\w+)\}/gu, (_, name: string) => values[name] ?? "");
}

test.beforeAll(async ({ browser }, testInfo) => {
  const language = languageOf(testInfo.project.name);
  m = language.name === "fr" ? fr : en;
  g = language.name === "fr" ? galleryFr : galleryEn;
  origin = `http://localhost:${String(portOf(testInfo.project.name))}`;
  context = await browser.newContext({ baseURL: origin, locale: language.locale });
  page = await context.newPage();
  page.on("console", (message) => {
    if (message.type() === "error") {
      problems.push(message.text());
    }
  });
  page.on("pageerror", (error) => problems.push(error.message));
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.protocol !== "data:" && url.protocol !== "blob:" && url.origin !== origin) {
      foreign.push(request.url());
    }
  });
});

test.afterAll(async () => {
  await context.close();
});

// One test per page and theme, each within the default timeout: one test for all of them outgrew its timeout on a
// busy machine.
for (const theme of ["dark", "light"] as const) {
  for (const entry of PAGES) {
    test(`passes the accessibility check on the page ${entry.id} of the gallery, in the ${theme} theme`, async () => {
      await page.goto(`/gallery/${entry.id}`);
      // The theme is kept in the browser: set it once, then reload so that the page starts in it.
      if ((await page.locator("html").getAttribute("data-theme")) !== theme) {
        await page.evaluate((chosen) => {
          localStorage.setItem("pitrus.theme", chosen);
        }, theme);
        await page.reload();
      }
      await expect(page.getByRole("heading", { level: 1, name: g.pages[entry.id].title, exact: true })).toBeVisible();
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      await expect(page.locator("html")).toHaveAttribute("lang", languageOf(test.info().project.name).name);
      await expectAccessible(page, `${entry.id}, ${theme}`);
    });
  }
}

// Early in a month, the month shown also holds days of the one before that can be picked. The page follows today's date:
// the clock of its browser is set, so that the check does not depend on the day it runs.
test("the days of the month before that can be picked stay readable, in both themes", async ({ browser }) => {
  // A context of its own: a second page in the shared one would take the focus from the tests that follow.
  const apart = await browser.newContext({ baseURL: origin, locale: languageOf(test.info().project.name).locale });
  const early = await apart.newPage();
  await early.clock.setFixedTime("2027-01-02T12:00:00.000Z");
  for (const theme of ["dark", "light"] as const) {
    await early.goto("/gallery/dateTimePicker");
    await early.evaluate((chosen) => {
      localStorage.setItem("pitrus.theme", chosen);
    }, theme);
    await early.reload();
    await expect(early.locator("html")).toHaveAttribute("data-theme", theme);
    await expect(
      early.locator("[data-outside-view]:not([data-disabled]):not([data-unavailable])").first(),
    ).toBeVisible();
    await expectAccessible(early, `dateTimePicker early in a month, ${theme}`);
  }
  await apart.close();
});

test("a dialog takes the focus, keeps it, closes with Escape and gives it back", async () => {
  await page.goto("/gallery/dialog");
  const trigger = page.getByRole("button", { name: g.demo.openDialog });
  await trigger.focus();
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog", { name: g.demo.dialogTitle });
  await expect(dialog).toBeVisible();
  await expect(dialog).toHaveAccessibleDescription(g.demo.dialogText);
  // Modal: the rest of the page is hidden from assistive technologies while it is open.
  await expect(page.locator("#app")).toHaveAttribute("aria-hidden", "true");
  await expect(dialog.locator(":focus")).toHaveCount(1);
  for (let step = 0; step < 6; step += 1) {
    await page.keyboard.press("Tab");
    await expect(dialog.locator(":focus")).toHaveCount(1);
  }
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(trigger).toBeFocused();
});

test("a typed confirmation enables its red button once the name is typed", async () => {
  await page.goto("/gallery/confirmDialog");
  await page.getByRole("button", { name: g.demo.discard }).click();
  const dialog = page.getByRole("alertdialog", { name: g.demo.confirmTitle });
  await expect(dialog).toBeVisible();
  const confirm = dialog.getByRole("button", { name: g.demo.confirmButton, exact: true });
  await expect(confirm).toBeDisabled();
  const typed = dialog.getByLabel(format(m.kit.typeToConfirm, { name: "orders-prod-restored" }));
  await typed.fill("orders-prod");
  await expect(confirm).toBeDisabled();
  await typed.fill("orders-prod-restored");
  await expect(confirm).toBeEnabled();
  await typed.press("Enter");
  await expect(dialog).toBeHidden();
  // A toast confirms it, in the region of the notifications.
  await expect(page.locator(".ui-toast").filter({ hasText: g.demo.confirmButton })).toBeVisible();
});

test("a menu opens from the keyboard, moves with the arrows and closes with Escape", async () => {
  await page.goto("/gallery/menu");
  const trigger = page.getByRole("button", { name: format(g.demo.actions, { name: "orders-prod" }) }).first();
  await expect(trigger).toHaveAttribute("aria-haspopup", "menu");
  await expect(trigger).toHaveAttribute("aria-expanded", "false");
  await trigger.focus();
  await page.keyboard.press("Enter");
  const menu = page.getByRole("menu");
  await expect(menu).toBeVisible();
  await expect(trigger).toHaveAttribute("aria-expanded", "true");
  const items = menu.getByRole("menuitem");
  await expect(items).toHaveCount(5);
  await expect(items.first()).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(items.nth(1)).toBeFocused();
  // The gesture that destroys comes last, apart from the others.
  await page.keyboard.press("End");
  await expect(items.last()).toBeFocused();
  await expect(items.last()).toHaveText(g.demo.delete);
  await expect(menu.getByRole("separator")).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  await expect(trigger).toBeFocused();
});

test("a searchable list narrows as one types, and chooses with the arrows and Enter", async () => {
  await page.goto("/gallery/combobox");
  const input = page.getByRole("combobox", { name: g.demo.database, exact: true });
  await expect(input).toHaveAttribute("aria-expanded", "false");
  await input.focus();
  await page.keyboard.type("ord");
  const listbox = page.getByRole("listbox");
  await expect(listbox).toBeVisible();
  await expect(input).toHaveAttribute("aria-expanded", "true");
  await expect(listbox.getByRole("option")).toHaveCount(2);
  await page.keyboard.press("ArrowDown");
  await expect(listbox.locator("[data-highlighted]")).toHaveCount(1);
  await page.keyboard.press("Enter");
  await expect(listbox).toBeHidden();
  await expect(input).toHaveValue(/^orders-/u);
  await input.press("ControlOrMeta+a");
  await page.keyboard.type("zz");
  await expect(input).toHaveValue("zz");
  await expect(page.getByRole("listbox")).toContainText(m.kit.noResults);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("listbox")).toBeHidden();
});

test("a date is typed part by part, and the calendar moves with the arrows", async () => {
  await page.goto("/gallery/dateField");
  const field = page.getByRole("group", { name: g.demo.day }).first();
  const day = field.locator('[data-reka-date-field-segment="day"]');
  await expect(day).toHaveAttribute("role", "spinbutton");
  const before = await day.getAttribute("aria-valuenow");
  await day.focus();
  await page.keyboard.press("ArrowDown");
  await expect(day).not.toHaveAttribute("aria-valuenow", before ?? "");
  await page.keyboard.type("15");
  await expect(day).toHaveAttribute("aria-valuenow", "15");

  const open = page.getByRole("button", { name: m.kit.openCalendar }).first();
  await open.focus();
  await page.keyboard.press("Enter");
  // The calendar opens in a dialog, named after its button by Reka UI, on the day chosen; its days are the cells of a
  // table.
  const calendar = page.getByRole("dialog", { name: m.kit.openCalendar });
  await expect(calendar).toBeVisible();
  await expect(open).toHaveAttribute("aria-expanded", "true");
  const focused = calendar.locator(":focus");
  await expect(focused).toHaveAttribute("data-value", /-15$/u);
  await expect(calendar.getByRole("gridcell").first()).toBeVisible();
  // The days outside the bounds are there, and refused.
  expect(await calendar.locator('[aria-disabled="true"]').count()).toBeGreaterThan(0);
  await page.keyboard.press("ArrowLeft");
  await expect(calendar.locator(":focus")).toHaveAttribute("data-value", /-14$/u);
  await page.keyboard.press("Enter");
  await expect(calendar).toBeHidden();
  await expect(day).toHaveAttribute("aria-valuenow", "14");
});

/**
 * The windows that open over a page, each opened from its page of the gallery. A list that holds the focus hides the
 * rest of the page from assistive technologies (aria-hidden) and keeps the focus from reaching it: axe excuses that for
 * a dialog only, and its rule aria-hidden-focus is left out for these lists alone. The test that follows them checks
 * that the focus is indeed held, which is what makes the exception sound.
 */
const TRAPPED_LIST = ["aria-hidden-focus"];
const POPUPS: { name: string; page: string; open: () => Promise<void>; disable?: string[] }[] = [
  {
    name: "dialog",
    page: "dialog",
    open: () => page.getByRole("button", { name: g.demo.openDialog }).click(),
  },
  {
    name: "typed confirmation",
    page: "confirmDialog",
    open: () => page.getByRole("button", { name: g.demo.discard }).click(),
  },
  {
    name: "side panel",
    page: "sidePanel",
    open: () => page.getByRole("button", { name: g.demo.openPanel }).click(),
  },
  {
    name: "command palette",
    page: "commandPalette",
    open: () => page.getByRole("button", { name: g.demo.openPalette }).click(),
  },
  {
    name: "menu",
    page: "menu",
    open: () =>
      page
        .getByRole("button", { name: format(g.demo.actions, { name: "orders-prod" }) })
        .first()
        .click(),
  },
  {
    name: "select",
    page: "select",
    open: () => page.getByRole("combobox", { name: g.demo.region }).first().click(),
    disable: TRAPPED_LIST,
  },
  {
    name: "searchable list",
    page: "combobox",
    open: async () => {
      await page.getByRole("combobox", { name: g.demo.database, exact: true }).focus();
      await page.keyboard.type("ord");
    },
  },
  {
    name: "calendar",
    page: "dateField",
    open: () => page.getByRole("button", { name: m.kit.openCalendar }).first().click(),
  },
  {
    name: "period",
    page: "dateRange",
    open: () => page.getByRole("button", { name: g.demo.period }).first().click(),
  },
  {
    name: "popover",
    page: "popover",
    open: () => page.getByRole("button", { name: g.demo.filter }).click(),
  },
  {
    name: "tooltip",
    page: "tooltip",
    open: () => page.getByRole("button", { name: g.demo.lastBackup }).focus(),
  },
  {
    name: "toast",
    page: "toast",
    open: () => page.getByRole("button", { name: g.demo.showToast }).click(),
  },
];

const OPENED: Record<string, () => ReturnType<Page["getByRole"]>> = {
  dialog: () => page.getByRole("dialog"),
  "typed confirmation": () => page.getByRole("alertdialog"),
  "side panel": () => page.getByRole("dialog"),
  "command palette": () => page.getByRole("dialog"),
  menu: () => page.getByRole("menu"),
  select: () => page.getByRole("listbox"),
  "searchable list": () => page.getByRole("listbox"),
  calendar: () => page.getByRole("dialog"),
  period: () => page.getByRole("dialog"),
  popover: () => page.getByRole("dialog"),
  tooltip: () => page.getByRole("tooltip"),
  toast: () => page.locator(".ui-toast"),
};

for (const theme of ["dark", "light"] as const) {
  test(`passes the accessibility check with each window open, in the ${theme} theme`, async () => {
    await page.goto("/gallery");
    await page.evaluate((chosen) => {
      localStorage.setItem("pitrus.theme", chosen);
    }, theme);
    for (const popup of POPUPS) {
      await page.goto(`/gallery/${popup.page}`);
      await popup.open();
      await expect(OPENED[popup.name]?.() ?? page.locator("#none")).toBeVisible();
      await expectAccessible(page, `${popup.name} open, ${theme}`, popup.disable);
    }
  });
}

test("an open select holds the focus, so that the page it hides cannot be reached", async () => {
  await page.goto("/gallery/select");
  const select = page.getByRole("combobox", { name: g.demo.region }).first();
  await select.click();
  const list = page.getByRole("listbox");
  await expect(list).toBeVisible();
  await expect(page.locator("#app")).toHaveAttribute("aria-hidden", "true");
  // Written as a string: the tests are type-checked without the types of the DOM.
  const inList = "document.activeElement?.closest('[role=listbox]') !== null";
  await expect.poll(() => page.evaluate<boolean>(inList)).toBe(true);
  for (let press = 0; press < 4; press += 1) {
    await page.keyboard.press("Tab");
    expect(await page.evaluate<boolean>(inList), `after ${String(press + 1)} Tab`).toBe(true);
  }
  await page.keyboard.press("Escape");
  await expect(list).toBeHidden();
  await expect(select).toBeFocused();
  // The probe tells a focus outside the list, too.
  expect(await page.evaluate<boolean>(inList)).toBe(false);
});

test("the date and time picker follows its bounds as they move", async () => {
  await page.goto("/gallery/dateTimePicker");
  const value = page.getByTestId("point-value");
  await expect(value).toHaveText(/Z$/u);

  // The retention moves the start past the instant chosen: the value is no longer kept.
  await page.getByRole("button", { name: g.demo.retentionAdvances }).click();
  await expect(value).toHaveText("");
  await expect(page.getByRole("alert")).toBeVisible();

  // A day after the end of the window, typed part by part: refused, until the window grows past it.
  await page.reload();
  await expect(value).toHaveText(/Z$/u);
  const field = page.getByRole("group", { name: g.demo.day });
  const tomorrow = new Date(Date.now() + 24 * 3_600_000);
  for (const [part, typed] of [
    ["month", tomorrow.getMonth() + 1],
    ["day", tomorrow.getDate()],
    ["year", tomorrow.getFullYear()],
  ] as const) {
    await field.locator(`[data-reka-date-field-segment="${part}"]`).focus();
    await page.keyboard.type(String(typed));
  }
  await expect(value).toHaveText("");
  await expect(field).toHaveAttribute("aria-invalid", "true");
  await page.getByRole("button", { name: g.demo.windowGrows }).click();
  await expect(value).toHaveText(/Z$/u);
  await expect(page.getByRole("status").filter({ hasText: "UTC" })).toBeVisible();
  expect(new Date((await value.textContent()) ?? "").getDate()).toBe(tomorrow.getDate());
});

test("the date and time picker takes a typed day, refuses one outside the window, and empties when erased", async () => {
  await page.goto("/gallery/dateTimePicker");
  const value = page.getByTestId("point-value");
  const field = page.getByRole("group", { name: g.demo.day });
  const year = field.locator('[data-reka-date-field-segment="year"]');
  await year.focus();
  await page.keyboard.press("ArrowDown");
  await expect(value).toHaveText("");
  await expect(page.getByRole("alert")).toBeVisible();
  await page.keyboard.press("ArrowUp");
  await expect(value).toHaveText(/Z$/u);

  const day = field.locator('[data-reka-date-field-segment="day"]');
  await day.focus();
  await page.keyboard.press("Backspace");
  await page.keyboard.press("Backspace");
  await expect(value).toHaveText("");
  await expect(page.getByText(g.demo.choosePoint)).toBeVisible();
});

test("a date field refuses a date typed outside its bounds, and empties when a part is erased", async () => {
  await page.goto("/gallery/dateField");
  const value = page.getByTestId("day-value");
  await expect(value).toHaveText(/^\d{4}-\d{2}-\d{2}$/u);
  const field = page.getByRole("group", { name: g.demo.day }).first();
  const year = field.locator('[data-reka-date-field-segment="year"]');
  await year.focus();
  await page.keyboard.press("ArrowDown");
  await expect(value).toHaveText("");
  await expect(field).toHaveAttribute("aria-invalid", "true");
  await expect(page.locator(".ui-field__error").first()).toBeVisible();
  await page.keyboard.press("ArrowUp");
  await expect(value).toHaveText(/^\d{4}-\d{2}-\d{2}$/u);
  await expect(field).not.toHaveAttribute("aria-invalid", "true");

  const day = field.locator('[data-reka-date-field-segment="day"]');
  await day.focus();
  await page.keyboard.press("Backspace");
  await page.keyboard.press("Backspace");
  await expect(value).toHaveText("");
});

test("a date field follows the screen: a given date outside its bounds, bounds that move, a value emptied", async () => {
  await page.goto("/gallery/dateField");
  const value = page.getByTestId("earlier-day-value");
  const field = page.getByRole("group", { name: g.demo.earlierDay });
  // The screen gives a day 45 days back, outside the 30 days the field accepts: shown, refused, not kept.
  await expect(field.locator('[data-reka-date-field-segment="year"]')).not.toHaveAttribute("data-placeholder");
  await expect(field).toHaveAttribute("aria-invalid", "true");
  await expect(value).toHaveText("");
  // The bounds move to 60 days back: the day shown becomes the value.
  await page.getByRole("button", { name: g.demo.boundsWiden }).click();
  await expect(value).toHaveText(/^\d{4}-\d{2}-\d{2}$/u);
  await expect(field).not.toHaveAttribute("aria-invalid", "true");
  // The screen empties the value: the field empties too.
  await page.getByRole("button", { name: g.demo.clearDay }).click();
  await expect(value).toHaveText("");
  for (const part of ["day", "month", "year"]) {
    await expect(field.locator(`[data-reka-date-field-segment="${part}"]`)).toHaveAttribute("data-placeholder");
  }
});

test("the date and time picker shows an instant the screen sets, and empties with it", async () => {
  await page.goto("/gallery/dateTimePicker");
  const value = page.getByTestId("point-value");
  const before = (await value.textContent()) ?? "";
  await page.getByRole("button", { name: g.demo.latestPoint }).click();
  // The end of the window, to the minute: the fields show it, and the value is read back.
  await expect(value).not.toHaveText(before);
  const latest = new Date((await value.textContent()) ?? "");
  expect(latest.getSeconds()).toBe(0);
  expect(Date.now() - latest.getTime()).toBeLessThan(2 * 60_000);
  const field = page.getByRole("group", { name: g.demo.day });
  // Its value, not its text: French writes the first days of a month in two digits.
  await expect(field.locator('[data-reka-date-field-segment="day"]')).toHaveAttribute(
    "aria-valuenow",
    String(latest.getDate()),
  );
  await expect(page.getByRole("status").filter({ hasText: "UTC" })).toBeVisible();

  await page.getByRole("button", { name: g.demo.clearPoint }).click();
  await expect(value).toHaveText("");
  await expect(field.locator('[data-reka-date-field-segment="day"]')).toHaveAttribute("data-placeholder");
  await expect(page.getByText(g.demo.choosePoint)).toBeVisible();
});

test("the date and time picker reaches both passes of a time the clock repeats", async () => {
  await page.goto("/gallery/dateTimePicker");
  const value = page.getByTestId("point-value");
  // Paris, 2:30 on the night the clock goes back from 3:00 to 2:00: first in summer time.
  await page.getByRole("button", { name: g.demo.clockGoesBack }).click();
  await expect(value).toHaveText("2026-10-25T00:30:00.000Z");
  const passes = page.getByRole("radiogroup", { name: m.kit.repeatedTime });
  await expect(passes.getByRole("radio")).toHaveCount(2);
  await expect(passes.getByRole("radio").first()).toBeChecked();
  await expect(passes).toContainText("00:30 UTC");
  await expect(passes).toContainText("01:30 UTC");
  await expectAccessible(page);
  // The second pass, an hour later in UTC, in winter time.
  await passes.getByRole("radio").nth(1).click();
  await expect(value).toHaveText("2026-10-25T01:30:00.000Z");
  await expect(page.getByRole("status").filter({ hasText: "01:30 UTC" })).toBeVisible();
  // An hour the clock does not repeat asks nothing.
  await page.getByRole("button", { name: g.demo.latestPoint }).click();
  await expect(passes).toBeHidden();
});

test("the date and time picker refuses a time the clock skips", async () => {
  await page.goto("/gallery/dateTimePicker");
  const value = page.getByTestId("point-value");
  // Paris, the night the clock goes forward from 2:00 to 3:00: 1:30 exists, in winter time.
  await page.getByRole("button", { name: g.demo.clockGoesForward }).click();
  await expect(value).toHaveText("2026-03-29T00:30:00.000Z");
  // 2:30 does not exist that night: refused, never another minute, and no choice of passes.
  const time = page.getByRole("group", { name: g.demo.time });
  await time.locator('[data-reka-time-field-segment="hour"]').focus();
  await page.keyboard.type("02");
  await expect(value).toHaveText("");
  await expect(page.getByRole("alert").filter({ hasText: m.kit.skippedTime })).toBeVisible();
  await expect(page.getByRole("radiogroup", { name: m.kit.repeatedTime })).toBeHidden();
  await expectAccessible(page);
  // 3:30, past the change, in summer time.
  await time.locator('[data-reka-time-field-segment="hour"]').focus();
  await page.keyboard.type("03");
  await expect(value).toHaveText("2026-03-29T01:30:00.000Z");
});

test("the date and time picker refuses a minute in a gap typed in two digits, and offers the minutes around it", async () => {
  await page.goto("/gallery/dateTimePicker");
  const value = page.getByTestId("point-value");
  await expect(value).toHaveText(/Z$/u);
  // The demo's gap runs from 45 to 33 minutes ago: 40 minutes ago, typed part by part, two digits each.
  const at = new Date(Date.now() - 40 * 60_000);
  const day = page.getByRole("group", { name: g.demo.day });
  for (const [part, typed] of [
    ["month", at.getMonth() + 1],
    ["day", at.getDate()],
    ["year", at.getFullYear()],
  ] as const) {
    await day.locator(`[data-reka-date-field-segment="${part}"]`).focus();
    await page.keyboard.type(String(typed));
  }
  const time = page.getByRole("group", { name: g.demo.time });
  await time.locator('[data-reka-time-field-segment="hour"]').focus();
  await page.keyboard.type(String(at.getHours()).padStart(2, "0"));
  await time.locator('[data-reka-time-field-segment="minute"]').focus();
  await page.keyboard.type(String(at.getMinutes()).padStart(2, "0"));
  await expect(time.locator('[data-reka-time-field-segment="hour"]')).toHaveText(
    String(at.getHours()).padStart(2, "0"),
  );
  await expect(value).toHaveText("");
  const gap = page.getByRole("alert").filter({ hasText: m.kit.gapAt.split("{")[0] ?? "" });
  await expect(gap).toBeVisible();
  await expectAccessible(page);
  // The minute before the gap: restorable, and the gap's warning gone.
  await gap.getByRole("button").first().click();
  await expect(value).toHaveText(/Z$/u);
  expect(new Date((await value.textContent()) ?? "").getTime()).toBeLessThan(at.getTime());
  await expect(gap).toBeHidden();
});

test("a time field empties when a part is erased", async () => {
  await page.goto("/gallery/timeField");
  const field = page.getByRole("group", { name: g.demo.time }).first();
  const minute = field.locator('[data-reka-time-field-segment="minute"]');
  await minute.focus();
  await page.keyboard.press("Backspace");
  await page.keyboard.press("Backspace");
  await expect(page.getByTestId("time-value")).toHaveText("");
});

/** How far the chosen value of a wheel sits from its frame, in pixels. */
async function offCentre(wheel: Locator): Promise<number> {
  const frame = await wheel.locator(".ui-wheel__frame").boundingBox();
  const chosen = await wheel.locator('[role="option"][data-state="checked"]').boundingBox();
  return frame === null || chosen === null ? Number.POSITIVE_INFINITY : Math.abs(frame.y - chosen.y);
}

test("a wheel stops its first and its last values in the frame", async () => {
  await page.goto("/gallery/wheel");
  const value = page.getByTestId("wheel-value");
  const [hours, minutes] = [page.locator(".ui-wheel").nth(0), page.locator(".ui-wheel").nth(1)];
  // The page opens on the first hour and the last minute.
  await expect(value).toHaveText("0:59");
  await expect.poll(() => offCentre(hours)).toBeLessThanOrEqual(1);
  await expect.poll(() => offCentre(minutes)).toBeLessThanOrEqual(1);
  // A swipe to each end chooses the value there, and the wheel holds it in the frame.
  const swipes: [Locator, number, string][] = [
    [hours, 5000, "23:59"],
    [hours, -5000, "0:59"],
    [minutes, -5000, "0:0"],
    [minutes, 5000, "0:59"],
  ];
  for (const [wheel, distance, chosen] of swipes) {
    const box = await wheel.boundingBox();
    await page.mouse.move((box?.x ?? 0) + (box?.width ?? 0) / 2, (box?.y ?? 0) + (box?.height ?? 0) / 2);
    await page.mouse.wheel(0, distance);
    // Chromium scrolls on a frame once it knows what is under the mouse. When the page answers late, that frame is
    // already spent, Chromium asks for no other, and a page at rest draws none: the swipe would wait for ever.
    await page.evaluate("new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))");
    await expect(value).toHaveText(chosen);
    await expect.poll(() => offCentre(wheel)).toBeLessThanOrEqual(1);
  }
  // A touch on the value after the first chooses it, in the frame as well.
  await hours.getByRole("option", { name: "01", exact: true }).click();
  await expect(value).toHaveText("1:59");
  await expect.poll(() => offCentre(hours)).toBeLessThanOrEqual(1);
});

test("a custom period keeps its days west of UTC", async ({ browser }) => {
  const language = languageOf(test.info().project.name);
  const west = await browser.newContext({ baseURL: origin, locale: language.locale, timezoneId: "America/New_York" });
  const there = await west.newPage();
  await there.goto("/gallery/dateRange");
  // The same days formatted as the component formats them, and as they would read in New York: they differ.
  const [days, shifted] = await there.evaluate<[string, string]>(`(() => {
    const start = new Date(Date.UTC(2026, 11, 1));
    const end = new Date(Date.UTC(2026, 11, 15));
    const format = (timeZone) =>
      new Intl.DateTimeFormat(document.documentElement.lang, { dateStyle: "medium", timeZone }).formatRange(start, end);
    return [format("UTC"), format(undefined)];
  })()`);
  expect(shifted).not.toBe(days);
  await expect(there.getByRole("button", { name: g.demo.customPeriod })).toContainText(days);
  await west.close();
});

test("gives Reka UI the words of the interface", async () => {
  await page.goto("/gallery/dateField");
  const field = page.getByRole("group", { name: g.demo.day }).first();
  await expect(field.getByRole("spinbutton", { name: m.kit.reka.dateFieldDay.trim() })).toHaveCount(1);
  await expect(field.getByRole("spinbutton", { name: m.kit.reka.dateFieldMonth.trim() })).toHaveCount(1);
  await page.getByRole("button", { name: m.kit.openCalendar }).first().click();
  await expect(page.getByRole("button", { name: m.kit.reka.calendarPrev })).toBeVisible();
  await expect(page.getByRole("button", { name: m.kit.reka.calendarNext })).toBeVisible();
  await expect(page.getByRole("region", { name: format(m.kit.reka.toastViewportLabel, { hotkey: "F8" }) })).toHaveCount(
    1,
  );
  await page.goto("/gallery/numberField");
  await expect(page.getByRole("button", { name: m.kit.reka.numberFieldDecrement })).toHaveCount(2);
  await expect(page.getByRole("button", { name: m.kit.reka.numberFieldIncrement })).toHaveCount(2);
  await expect(page.getByRole("spinbutton").first()).toHaveAttribute(
    "aria-roledescription",
    m.kit.reka.numberFieldRoleDescription,
  );
});

test("a number field moves within its bounds, with its buttons and arrows, and empties when erased", async () => {
  await page.goto("/gallery/numberField");
  const days = page.getByRole("spinbutton", { name: g.demo.retentionDays });
  const value = page.getByTestId("days-value");
  await expect(days).toHaveAccessibleDescription(`${g.demo.days} ${g.demo.retentionHint}`);
  await page.getByRole("button", { name: m.kit.reka.numberFieldIncrement }).first().click();
  await expect(value).toHaveText("31");
  await days.press("ArrowDown");
  await days.press("ArrowDown");
  await expect(value).toHaveText("29");
  await days.fill("9999");
  await days.press("Enter");
  await expect(value).toHaveText("3650");
  await expect(page.getByRole("button", { name: m.kit.reka.numberFieldIncrement }).first()).toBeDisabled();
  // Reka UI writes the bounded value back into the field after the model: wait for it, or it would land on the
  // erasing that follows.
  await expect(days).not.toHaveValue("9999");
  await expect(days).toHaveAttribute("aria-valuenow", "3650");
  // Erased from the keyboard: Reka UI refuses an input it cannot read, but lets a deletion through.
  await days.press("ControlOrMeta+a");
  await days.press("Backspace");
  await expect(days).toHaveValue("");
  await days.press("Enter");
  await expect(value).toHaveText("");
  const size = page.getByRole("spinbutton", { name: g.demo.volumeSize });
  await expect(size).toHaveAttribute("aria-invalid", "true");
});

test("a code block copies its lines whole, and scrolls from the keyboard", async () => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.goto("/gallery/codeBlock");
  const block = page.getByRole("figure", { name: g.demo.configuration });
  // A region with the name of the block, which a screen reader reads when the lines take the focus.
  const body = block.getByRole("region", { name: g.demo.configuration });
  await expect(body).toHaveAttribute("tabindex", "0");
  const shown = await body.innerText();
  expect(shown.split("\n")).toHaveLength(4);
  await block.getByRole("button", { name: format(m.kit.copyNamed, { name: g.demo.configuration }) }).click();
  await expect(block).toContainText(m.kit.copied);
  expect(await page.evaluate<string>("navigator.clipboard.readText()")).toBe(shown);
});

test("a refused copy selects the text and says so next to its button", async () => {
  // The browser refuses the clipboard, as it does for a page without the permission. Written as strings: the tests
  // are type-checked without the types of the DOM.
  const refuse = "navigator.clipboard.writeText = () => Promise.reject(new DOMException('denied', 'NotAllowedError'))";
  const selected = "getSelection().toString()";

  await page.goto("/gallery/copyValue");
  await page.evaluate(refuse);
  const key = page.getByRole("group", { name: g.demo.publicKey });
  await key.getByRole("button").click();
  await expect(page.getByRole("alert")).toHaveText(m.kit.copyRefused);
  await expect(key).not.toContainText(m.kit.copied);
  expect(await page.evaluate<string>(selected)).toMatch(/^age1/u);
  await page.getByRole("button", { name: format(m.kit.copyNamed, { name: g.demo.database }) }).click();
  await expect(page.getByRole("alert")).toHaveCount(2);
  expect(await page.evaluate<string>(selected)).toBe("orders-prod");

  await page.goto("/gallery/codeBlock");
  await page.evaluate(refuse);
  const block = page.getByRole("figure", { name: g.demo.configuration });
  await block.getByRole("button", { name: format(m.kit.copyNamed, { name: g.demo.configuration }) }).click();
  await expect(block.getByRole("alert")).toHaveText(m.kit.copyRefused);
  expect(await page.evaluate<string>(selected)).toBe(await block.locator("pre").innerText());
});

test("advanced options open and close from the keyboard, closed at first", async () => {
  await page.goto("/gallery/disclosure");
  const trigger = page.getByRole("button", { name: g.demo.advanced });
  await expect(trigger).toHaveAttribute("aria-expanded", "false");
  await expect(page.getByLabel(g.demo.image)).toBeHidden();
  await trigger.focus();
  await page.keyboard.press("Enter");
  await expect(trigger).toHaveAttribute("aria-expanded", "true");
  await expect(page.getByLabel(g.demo.image)).toBeVisible();
  await page.keyboard.press("Space");
  await expect(page.getByLabel(g.demo.image)).toBeHidden();
});

test("a tooltip reached with Tab at the bottom edge stays open, and a scroll of the page closes it", async () => {
  await page.goto("/gallery/relativeTime");
  const times = page.locator("time");
  const last = times.last();
  // A window that ends just below the top of the last time: reaching it scrolls the page.
  const box = await last.boundingBox();
  const size = page.viewportSize() ?? { width: 1280, height: 720 };
  await page.setViewportSize({ width: size.width, height: Math.round((box?.y ?? 0) + 6) });
  try {
    await times.nth(-2).focus();
    await page.keyboard.press("Tab");
    await expect(last).toBeFocused();
    expect(await page.evaluate<number>("scrollY")).toBeGreaterThan(0);
    // The browser tells that scroll on its next frame: the tooltip must still be there once it has.
    await page.evaluate("new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))");
    const tooltip = page.getByRole("tooltip");
    await expect(tooltip).toContainText(" UTC");
    await page.evaluate("new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))");
    await expect(tooltip).toHaveCount(1);

    // A scroll of the page, later, closes it.
    await page.evaluate("scrollBy(0, -5)");
    await expect(tooltip).toHaveCount(0);
  } finally {
    await page.setViewportSize(size);
  }
});

test("loads its fonts from its own origin", async () => {
  // Written as a string: the tests are type-checked without the types of the DOM.
  const loaded =
    'document.fonts.ready.then(() => [...document.fonts].filter((font) => font.status === "loaded").map((font) => font.family))';
  await page.goto("/gallery/copyValue");
  const families = await page.evaluate<string[]>(loaded);
  expect(families.map((family) => family.replaceAll('"', ""))).toEqual(
    expect.arrayContaining(["Geist Variable", "Geist Mono Variable"]),
  );
});

test("the build of the interface holds no gallery", async () => {
  const assets = join(import.meta.dirname, "..", "dist", "assets");
  for (const file of (await readdir(assets)).filter((name) => name.endsWith(".js"))) {
    const code = await readFile(join(assets, file), "utf8");
    expect(code, file).not.toContain(galleryEn.intro);
    expect(code, file).not.toContain(galleryFr.intro);
  }
});

test("ran without an error in the console, nor a request to another origin", () => {
  expect(problems).toEqual([]);
  expect(foreign).toEqual([]);
});
