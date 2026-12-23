import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { expect, type Page, test } from "@playwright/test";

import { format, TEXTS } from "../.vitepress/i18n/index.ts";
import { latestRelease } from "../.vitepress/theme/releases.ts";
import { PUBLISHED } from "./pages.ts";

// What the layout keeps, in every published language, at the widths where a review found it broken: the comparison's
// row of names visible under the bar, its names whole and Pitrus's badge on one line, the hero's facts in one row, the
// five pages of the menu in the bar and the bar's other controls beside them, the notice of a translation within the
// home page's gutters and its link drawn as one, the figures' labels within their cells and level, a page's date clear
// of its link to suggest a change, the outline within the window, the titles without a word alone on their last line;
// and what the theme says in the page's language, its copy button, its headings' links and its date. The layout is the
// same in both themes: the light one alone measures it.

const prefixOf = (code: string): string => (code === "en" ? "/" : `/${code}/`);
const CHANGELOG = fileURLToPath(new URL("../../../CHANGELOG.md", import.meta.url));

/** Waits for the frames in which the theme reacts to a new width: its menu, its sidebar, its pinned bars. */
async function settle(page: Page): Promise<void> {
  await page.evaluate(async () => {
    for (let frame = 0; frame < 3; frame++) {
      await new Promise((resolve) => requestAnimationFrame(resolve));
    }
  });
}

async function resize(page: Page, width: number, height = 800): Promise<void> {
  await page.setViewportSize({ width, height });
  await settle(page);
}

test.beforeEach(() => {
  test.skip(test.info().project.name !== "light", "the layout is the same in both themes");
});

for (const language of PUBLISHED) {
  const prefix = prefixOf(language.code);
  const t = TEXTS[language.code];

  // The row of names sticks under the site's bar when the table scrolls by: no other bar of the theme covers it, such
  // as the one VitePress pins there for the outline from 960 to 1279 px; and Pitrus's badge in it holds one line.
  test(`${language.code}: the comparison's row of names stays in sight under the bar`, async ({ page }) => {
    await page.goto(`${prefix}comparison`);
    for (const width of [960, 1024, 1279, 1440]) {
      await resize(page, width);
      const seen = await page.evaluate(async () => {
        const table = document.querySelector(".comparison table");
        if (table === null) return undefined;
        window.scrollTo(0, table.getBoundingClientRect().top + window.scrollY + 300);
        for (let frame = 0; frame < 2; frame++) {
          await new Promise((resolve) => requestAnimationFrame(resolve));
        }
        const name = table.querySelector("thead th:nth-child(2)")?.getBoundingClientRect();
        if (name === undefined) return undefined;
        const shown = document.elementFromPoint(name.left + name.width / 2, name.top + name.height / 2);
        return {
          top: name.top,
          inHead: shown?.closest("thead") === table.querySelector("thead"),
          badge: table.querySelector(".badge")?.getBoundingClientRect().height,
        };
      });
      const where = `at ${String(width)} px`;
      expect(seen, where).toBeDefined();
      expect(seen?.inHead, where).toBe(true);
      expect(seen?.top, where).toBeGreaterThan(0);
      // Pitrus's badge on one line: its line of 16 px and its padding.
      expect(seen?.badge, where).toBeLessThan(24);
    }
  });

  // From 960 px the site's bar stays over the page as it scrolls by, and something paints its surface: the bar itself,
  // or, from 960 to 1279 px, the bar of the outline under it, whose surface VitePress extends up behind it. Without
  // either, the page would show through the bar. The colours are read without their transitions, which would give a
  // colour on its way from one width's to the next.
  test(`${language.code}: the site's bar keeps its surface over the page as it scrolls`, async ({ page }) => {
    for (const path of [
      "",
      "how-it-works",
      "comparison",
      "security",
      "support",
      "guides/install",
      "releases",
      "legal",
    ]) {
      await page.goto(`${prefix}${path}`);
      await page.addStyleTag({ content: "*, ::before, ::after { transition: none !important; }" });
      for (const width of [960, 1024, 1279, 1280, 1440]) {
        await resize(page, width);
        const painted = await page.evaluate(async () => {
          window.scrollTo(0, 800);
          for (let frame = 0; frame < 2; frame++) {
            await new Promise((resolve) => requestAnimationFrame(resolve));
          }
          const surface = (element: Element | null): boolean => {
            if (element === null || getComputedStyle(element).display === "none") return false;
            const color = getComputedStyle(element, "::before").backgroundColor;
            return color !== "transparent" && !/^rgba\(.*,\s*0\)$/u.test(color);
          };
          const outline = document.querySelector(".VPLocalNav");
          const bottom = document.querySelector(".VPNav")?.getBoundingClientRect().bottom ?? 0;
          const behind = surface(outline) && (outline?.getBoundingClientRect().top ?? Infinity) <= bottom;
          return surface(document.querySelector(".VPNavBar")) || behind;
        });
        expect(painted, `${prefix}${path} at ${String(width)} px`).toBe(true);
      }
    }
  });

  // From 960 px the facts make one row inside the hero's column, a dot between them and none to start a line; below,
  // one per line, without dots.
  test(`${language.code}: the hero's facts make one row from 960 px, one per line below`, async ({ page }) => {
    await page.goto(prefix);
    for (const width of [375, 768, 960, 1280, 1440]) {
      await resize(page, width);
      const facts = await page.getByTestId("home-facts").evaluate((list) => {
        const items = [...list.querySelectorAll("li")];
        const boxes = items.map((item) => item.getBoundingClientRect());
        const column = document.querySelector(".VPHero .main")?.getBoundingClientRect();
        return {
          rows: new Set(boxes.map((box) => Math.round(box.top))).size,
          left: Math.min(...boxes.map((box) => box.left)),
          right: Math.max(...boxes.map((box) => box.right)),
          column: column === undefined ? undefined : { left: column.left, right: column.right },
          dots: items.filter((item) => getComputedStyle(item, "::before").content !== "none").length,
          count: items.length,
        };
      });
      const where = `at ${String(width)} px`;
      if (width >= 960) {
        expect(facts.rows, where).toBe(1);
        expect(facts.dots, where).toBe(facts.count - 1);
        expect(facts.left, where).toBeGreaterThanOrEqual((facts.column?.left ?? Infinity) - 0.5);
        expect(facts.right, where).toBeLessThanOrEqual((facts.column?.right ?? -Infinity) + 0.5);
      } else {
        expect(facts.rows, where).toBe(facts.count);
        expect(facts.dots, where).toBe(0);
      }
    }
  });

  // VitePress moves into its "..." menu what its bar cannot hold: none of the five pages, on any page, at any width
  // where the bar shows them, a guide's sidebar beside them included; and from 1040 px, none of the languages, the
  // appearance and GitHub either, so that a wider window never shows fewer of them than a narrower one.
  test(`${language.code}: the five pages of the menu stay in the bar`, async ({ page }) => {
    for (const path of ["", "comparison", "guides/install"]) {
      await page.goto(`${prefix}${path}`);
      for (const width of [768, 860, 960, 1024, 1040, 1100, 1120, 1200, 1279, 1280, 1440]) {
        await resize(page, width);
        const where = `${prefix}${path} at ${String(width)} px`;
        await expect(page.locator(".VPNavBarMenu .list > li:not(.collapsed)"), where).toHaveCount(5);
        if (width >= 1040) {
          await expect(
            page
              .locator(
                ".VPNavBar :is(.VPNavBarTranslations, .VPNavBarAppearance, .VPNavBarSocialLinks):not(.collapsed)",
              )
              .filter({ visible: true }),
            where,
          ).toHaveCount(3);
        }
      }
    }
  });

  // The names of tools and products in the comparison stay whole, never cut, nor wider than their column; Pitrus's
  // badge holds one line wherever it is a badge, from 960 px, and is a line of text below.
  test(`${language.code}: the comparison keeps its names whole and its badge on one line`, async ({ page }) => {
    await page.goto(`${prefix}comparison`);
    for (const width of [320, 375, 768, 960, 1024, 1440]) {
      await resize(page, width);
      const seen = await page.evaluate(() => {
        const names = [...document.querySelectorAll(".comparison .name")];
        const badge = document.querySelector(".comparison .badge");
        const background = badge === null ? "" : getComputedStyle(badge).backgroundColor;
        return {
          names: names.length,
          cut: names
            .filter((name) => {
              const cell = name.closest("th, td");
              if (cell === null) return true;
              const style = getComputedStyle(cell);
              const room =
                cell.getBoundingClientRect().width -
                Number.parseFloat(style.paddingLeft) -
                Number.parseFloat(style.paddingRight);
              return name.getClientRects().length !== 1 || name.getBoundingClientRect().width > room + 0.5;
            })
            .map((name) => name.textContent),
          pill: background !== "transparent" && !/^rgba\(.*,\s*0\)$/u.test(background),
          badge: badge?.getBoundingClientRect().height ?? 0,
        };
      });
      const where = `at ${String(width)} px`;
      expect(seen.names, where).toBeGreaterThan(0);
      expect(seen.cut, where).toEqual([]);
      expect(seen.pill, where).toBe(width >= 960);
      if (seen.pill) {
        expect(seen.badge, where).toBeLessThan(24);
      }
    }
  });

  // The figures' labels, in two columns on a phone included, stay within their cells.
  test(`${language.code}: the figures' labels stay within their cells`, async ({ page }) => {
    await page.goto(prefix);
    for (const width of [320, 375, 414, 768, 1024]) {
      await resize(page, width);
      const over = await page
        .getByTestId("home-numbers")
        .locator("dt")
        .evaluateAll((labels) =>
          labels.filter((label) => label.scrollWidth > label.clientWidth).map((label) => label.textContent),
        );
      expect(over, `at ${String(width)} px`).toEqual([]);
    }
  });

  // The cards of a row of figures put their labels level: a figure with a unit stands as high as one without.
  test(`${language.code}: the figures' labels are level along a row`, async ({ page }) => {
    await page.goto(prefix);
    for (const width of [375, 1024, 1440]) {
      await resize(page, width);
      const rows = await page
        .getByTestId("home-numbers")
        .locator("dl > div")
        .evaluateAll((cards) => {
          const byRow = new Map<number, number[]>();
          for (const card of cards) {
            const row = Math.round(card.getBoundingClientRect().top);
            const label = card.querySelector("dt")?.getBoundingClientRect().top ?? Number.NaN;
            byRow.set(row, [...(byRow.get(row) ?? []), label]);
          }
          return [...byRow.values()].map((labels) => Math.max(...labels) - Math.min(...labels));
        });
      expect(rows.length, `at ${String(width)} px`).toBeGreaterThan(0);
      for (const spread of rows) {
        expect(spread, `at ${String(width)} px`).toBeLessThan(0.5);
      }
    }
  });

  // Under a page, the link to suggest a change and the date of its last change sit side by side where both fit, the
  // date under the link where not: never run into each other, each on one line.
  test(`${language.code}: a page's date stays clear of its link to suggest a change`, async ({ page }) => {
    for (const path of ["guides/install", "releases", "legal"]) {
      await page.goto(`${prefix}${path}`);
      for (const width of [640, 768, 960, 1024, 1280]) {
        await resize(page, width);
        const boxes = await page.evaluate(() => {
          const box = (selector: string): { left: number; right: number; top: number; bottom: number } | undefined => {
            const rect = document.querySelector(selector)?.getBoundingClientRect();
            return rect === undefined
              ? undefined
              : { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom };
          };
          return { link: box(".VPDocFooter .edit-link-button"), date: box(".VPDocFooter .VPLastUpdated") };
        });
        const where = `${prefix}${path} at ${String(width)} px`;
        const { link, date } = boxes;
        expect(link, where).toBeDefined();
        expect(date, where).toBeDefined();
        if (link === undefined || date === undefined) continue;
        const beside = date.left >= link.right + 16;
        const under = date.top >= link.bottom - 0.5;
        expect(beside || under, where).toBe(true);
        expect(link.bottom - link.top, where).toBeLessThan(33);
        expect(date.bottom - date.top, where).toBeLessThan(33);
      }
    }
  });

  // "Last updated:" as the page's language writes it: French puts a space before the colon VitePress adds.
  test(`${language.code}: a page's date reads as its language writes it`, async ({ page }) => {
    await page.goto(`${prefix}guides/install`);
    const label = await page.locator(".VPLastUpdated bdi").textContent();
    expect(label).toBe(`${t.theme.lastUpdated}:`);
    expect(label?.endsWith("\u00a0:")).toBe(language.code === "fr");
  });

  // The outline of a page: beside it from 1280 px, within a laptop's screen; in the bar's menu below 1280 px, within
  // the window, scrolling within, each long heading whole.
  test(`${language.code}: the outline stays within the window`, async ({ page }) => {
    for (const [width, height] of [
      [1280, 720],
      [1366, 768],
    ] as const) {
      for (const path of ["how-it-works", "security", "guides/install", "guides/recover-the-tool", "guides/alerts"]) {
        await page.goto(`${prefix}${path}`);
        await resize(page, width, height);
        const last = await page
          .locator(".VPDocAsideOutline .outline-link")
          .last()
          .evaluate((link) => link.getBoundingClientRect().bottom);
        expect(last, `${prefix}${path} at ${String(width)} by ${String(height)} px`).toBeLessThanOrEqual(height);
      }
    }
    for (const width of [375, 1024]) {
      await page.goto(`${prefix}how-it-works`);
      await resize(page, width, 700);
      await page.evaluate(() => {
        window.scrollTo(0, 600);
      });
      await page.locator(".VPLocalNavOutlineDropdown > button").click();
      const menu = await page.locator(".VPLocalNavOutlineDropdown .items").evaluate((items) => ({
        bottom: items.getBoundingClientRect().bottom,
        cut: [...items.querySelectorAll(".outline-link")]
          .filter((link) => link.scrollWidth > link.clientWidth + 1)
          .map((link) => link.textContent),
      }));
      const where = `at ${String(width)} by 700 px`;
      expect(menu.bottom, where).toBeLessThanOrEqual(700);
      expect(menu.cut, where).toEqual([]);
    }
  });

  // A title of a page or a section never leaves one word alone on its last line, from 480 px: on a narrower phone,
  // a long word can take a line of its own.
  test(`${language.code}: the titles leave no word alone on their last line`, async ({ page }) => {
    for (const path of [
      "how-it-works",
      "security",
      "guides/install",
      "guides/recover-the-tool",
      "guides/restore",
      "guides/switch-over",
    ]) {
      await page.goto(`${prefix}${path}`);
      for (const width of [480, 768, 1024, 1440]) {
        await resize(page, width);
        const alone = await page.locator(".vp-doc :is(h1, h2)").evaluateAll((headings) =>
          headings
            .filter((heading) => {
              const words: DOMRect[] = [];
              const walker = document.createTreeWalker(heading, NodeFilter.SHOW_TEXT);
              for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
                if (node.parentElement?.closest(".header-anchor") !== null) continue;
                const text = node.textContent ?? "";
                for (const match of text.matchAll(/\S+/gu)) {
                  const range = document.createRange();
                  range.setStart(node, match.index);
                  range.setEnd(node, match.index + match[0].length);
                  // A word cut at its hyphen across two lines counts on each.
                  words.push(...range.getClientRects());
                }
              }
              const last = words.at(-1);
              const before = words.at(-2);
              return last !== undefined && before !== undefined && Math.abs(last.top - before.top) >= 2;
            })
            .map((heading) => heading.textContent),
        );
        expect(alone, `${prefix}${path} at ${String(width)} px`).toEqual([]);
      }
    }
  });

  // The diagram's line on the interface reads as one sentence: what the interface does follows its name on its line.
  test(`${language.code}: the diagram's line on the interface reads as one sentence`, async ({ page }) => {
    await page.goto(`${prefix}how-it-works`);
    for (const width of [320, 375, 768, 1440]) {
      await resize(page, width);
      const tops = await page.locator(".how-it-works .driver").evaluate((driver) => ({
        name: driver.querySelector("strong")?.getClientRects()[0]?.top,
        note: driver.querySelector(".note")?.getClientRects()[0]?.top,
      }));
      expect(Math.abs((tops.name ?? 0) - (tops.note ?? Infinity)), `at ${String(width)} px`).toBeLessThan(2);
    }
  });

  // The theme's own words in the page's language: the copy button of a block of code, and each heading's link to
  // itself, named for assistive technologies with the heading's text.
  test(`${language.code}: the copy button and the headings' links speak the page's language`, async ({ page }) => {
    await page.goto(`${prefix}guides/install`);
    const copy = page.locator(".vp-doc button.copy").first();
    await expect(copy).toHaveAttribute("title", t.theme.copyCode);
    await expect(copy).toHaveAttribute("data-copied", t.theme.copied);
    const headings = await page.locator(".vp-doc :is(h2, h3)").evaluateAll((elements) =>
      elements.map((heading) => ({
        title: [...heading.childNodes]
          .filter((node) => !(node instanceof Element && node.classList.contains("header-anchor")))
          .map((node) => node.textContent)
          .join("")
          .trim(),
        label: heading.querySelector(".header-anchor")?.getAttribute("aria-label"),
      })),
    );
    expect(headings.length).toBeGreaterThan(0);
    for (const { title, label } of headings) {
      expect(label).toBe(format(t.theme.permalink, { title }));
    }
  });

  // A screenshot opens at its full size, to read it on a phone: a mark in its corner says so, and its link's name.
  test(`${language.code}: a screenshot says it opens at its full size`, async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 812 });
    await page.goto(`${prefix}how-it-works`);
    const link = page.locator(".screen a").filter({ visible: true }).first();
    await expect(link).toHaveAttribute("href", /\.webp$/u);
    await expect(link.locator(".expand")).toBeVisible();
    await expect(link.locator(".visually-hidden")).toHaveText(t.screenFullSize);
  });

  // Before the first release, a line under the installation's steps leads to the guide's way to build the image;
  // it goes with the first release.
  test(`${language.code}: the home page says how to install before the first release`, async ({ page }) => {
    await page.goto(prefix);
    const released = existsSync(CHANGELOG) && latestRelease(readFileSync(CHANGELOG, "utf8")) !== undefined;
    const line = page.getByTestId("before-release");
    if (released) {
      await expect(line).toHaveCount(0);
    } else {
      await expect(line).toBeVisible();
      await expect(line.getByRole("link")).toHaveAttribute(
        "href",
        `${prefix}guides/install#1-create-the-service-from-the-template`,
      );
    }
  });

  if (language.code !== "en") {
    // The notice of a translation lines up with the home page's sections at every width, and its link to the
    // English page is drawn as a link: in the accent, underlined.
    test(`${language.code}: the translation's notice keeps the home page's gutters, its link drawn as one`, async ({
      page,
    }) => {
      await page.goto(prefix);
      for (const width of [375, 768, 1024, 1440]) {
        await resize(page, width);
        const edges = await page.evaluate(() => {
          const box = (selector: string): { left: number; right: number } | undefined => {
            const rect = document.querySelector(selector)?.getBoundingClientRect();
            return rect === undefined ? undefined : { left: rect.left, right: rect.right };
          };
          return { notice: box(".translation-notice"), section: box(".VPHomeContent h2") };
        });
        const where = `at ${String(width)} px`;
        expect(Math.abs((edges.notice?.left ?? 0) - (edges.section?.left ?? Infinity)), where).toBeLessThan(1);
        expect(Math.abs((edges.notice?.right ?? 0) - (edges.section?.right ?? Infinity)), where).toBeLessThan(1);
      }
      const link = page.getByTestId("translation-notice").getByRole("link");
      const styles = await link.evaluate((element) => ({
        line: getComputedStyle(element).textDecorationLine,
        color: getComputedStyle(element).color,
        text: getComputedStyle(element.parentElement ?? element).color,
      }));
      expect(styles.line).toBe("underline");
      expect(styles.color).not.toBe(styles.text);
    });
  }
}

// A phone's browser colours its bar as the page shows, the appearance the visitor picked in the bar's switch included,
// which the system's does not know of; after the page changes too.
test("a phone's browser bar takes the appearance the visitor picked", async ({ browser }) => {
  for (const [system, picked] of [
    ["light", "dark"],
    ["dark", "light"],
  ] as const) {
    const context = await browser.newContext({ colorScheme: system, viewport: { width: 375, height: 800 } });
    await context.addInitScript((appearance) => {
      localStorage.setItem("vitepress-theme-appearance", appearance);
    }, picked);
    const page = await context.newPage();
    const colour = async (): Promise<{ meta: string | undefined; page: string }> =>
      page.evaluate(() => {
        const meta = [...document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')].find(
          (element) => element.media === "" || matchMedia(element.media).matches,
        );
        const probe = document.createElement("div");
        probe.style.color = meta?.content ?? "";
        document.body.append(probe);
        const shown = getComputedStyle(probe).color;
        probe.remove();
        return { meta: meta === undefined ? undefined : shown, page: getComputedStyle(document.body).backgroundColor };
      });
    await page.goto("/guides/install");
    const first = await colour();
    expect(first.meta, `${system} system, ${picked} picked`).toBe(first.page);
    await page.locator(".VPDocFooter .pager-link.next").click();
    await page.waitForURL((url) => !url.pathname.endsWith("/guides/install"));
    const next = await colour();
    expect(next.meta, `${system} system, ${picked} picked, after a link`).toBe(next.page);
    await context.close();
  }
});

// The primary button under the pointer: the accent a little lighter, as the interface's own primary button.
test("the primary button lightens under the pointer as the interface's does", async ({ page }) => {
  await page.goto("/");
  await page.addStyleTag({ content: "*, ::before, ::after { transition: none !important; }" });
  const button = page.locator(".VPButton.brand").first();
  await button.hover();
  const colours = await button.evaluate((element) => {
    const probe = document.createElement("div");
    probe.style.background = "color-mix(in srgb, var(--accent) 88%, white)";
    document.body.append(probe);
    const expected = getComputedStyle(probe).backgroundColor;
    probe.remove();
    return { shown: getComputedStyle(element).backgroundColor, expected };
  });
  expect(colours.shown).toBe(colours.expected);
});
