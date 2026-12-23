import { expect, type Page, test } from "@playwright/test";

import { PUBLISHED } from "./pages.ts";

// What the keyboard reaches stays in sight (WCAG 2.4.7 and 2.4.11): the ring of a focus shows whole, a scrolling block
// of code's and the outline's links' included, and what a key focuses, the content "Skip to content" leads to and the
// heading an anchor leads to land under what stays at the top of the window, never behind it. The site's bar sticks
// from 960 px, the bar of the outline below 1280 px. Tabbing through a page takes a while: English, the reference, and
// French, whose texts are the longest, go through it; the rings are measured in every language. The light theme alone
// measures it.

const prefixOf = (code: string): string => (code === "en" ? "/" : `/${code}/`);
const TABBED = PUBLISHED.filter((language) => ["en", "fr"].includes(language.code));

test.beforeEach(() => {
  test.skip(test.info().project.name !== "light", "the layout is the same in both themes");
});

async function open(page: Page, path: string, width: number, height = 800): Promise<void> {
  await page.setViewportSize({ width, height });
  await page.goto(path);
  await page.addStyleTag({ content: "*, ::before, ::after { transition: none !important; }" });
  // A first key, so that a focus given by the page shows its ring, as after the keyboard.
  await page.keyboard.press("Shift");
}

/** The bottom of what stays at the top of the window, the site's bar or the outline's, in the page's pixels. */
async function barsBottom(page: Page): Promise<number> {
  return page.evaluate(() =>
    Math.max(
      0,
      ...[...document.querySelectorAll(".VPNav, .VPLocalNav")]
        .filter((bar) => {
          const style = getComputedStyle(bar);
          return style.display !== "none" && (style.position === "fixed" || style.position === "sticky");
        })
        .map((bar) => bar.getBoundingClientRect().bottom),
    ),
  );
}

/**
 * The rings of the elements `selector` names, each focused in turn: the element that draws it (the element, or the
 * frame around it that draws it in its place), and whether a box that cuts what passes its edges cuts the ring, or the
 * window does.
 */
async function rings(page: Page, selector: string): Promise<{ name: string; drawn: boolean; cut: string[] }[]> {
  return page.evaluate((query) => {
    const visible = (style: CSSStyleDeclaration): boolean => style.outlineStyle !== "none";
    return [...document.querySelectorAll<HTMLElement>(query)]
      .filter((element) => element.getClientRects().length > 0)
      .map((element) => {
        element.focus();
        let drawer: Element | null = element;
        while (drawer !== null && !visible(getComputedStyle(drawer))) {
          drawer = drawer.parentElement;
        }
        const name = element.textContent.trim().slice(0, 40);
        if (drawer === null) return { name, drawn: false, cut: [] };
        const style = getComputedStyle(drawer);
        const out = Number.parseFloat(style.outlineOffset) + Number.parseFloat(style.outlineWidth);
        const box = drawer.getBoundingClientRect();
        const ring = { left: box.left - out, right: box.right + out, top: box.top - out, bottom: box.bottom + out };
        const cut: string[] = [];
        if (ring.left < -0.5 || ring.right > window.innerWidth + 0.5) cut.push("the window");
        for (let parent = drawer.parentElement; parent !== null; parent = parent.parentElement) {
          const clips = getComputedStyle(parent);
          const edge = parent.getBoundingClientRect();
          const clipsX = clips.overflowX !== "visible";
          const clipsY = clips.overflowY !== "visible";
          // A box that scrolls down brings its focus into view: only one that does not can cut a ring's top or bottom.
          const fixedY = parent.scrollHeight <= parent.clientHeight;
          if (
            (clipsX && (ring.left < edge.left - 0.5 || ring.right > edge.right + 0.5)) ||
            (clipsY && fixedY && (ring.top < edge.top - 0.5 || ring.bottom > edge.bottom + 0.5))
          ) {
            cut.push(parent.className || parent.tagName);
          }
        }
        return { name, drawn: true, cut };
      });
  }, selector);
}

for (const language of PUBLISHED) {
  const prefix = prefixOf(language.code);

  // A block of code too wide for its column scrolls, and the browser makes it a stop of the keyboard: its ring goes
  // around its frame, which would cut a ring of its own.
  test(`${language.code}: a block of code that scrolls shows its ring whole`, async ({ page }) => {
    for (const width of [375, 1024]) {
      let measured = 0;
      for (const path of ["guides/install", "guides/alerts", "guides/recover-the-tool"]) {
        await open(page, `${prefix}${path}`, width);
        const where = `${prefix}${path} at ${String(width)} px`;
        await page
          .locator('.vp-doc div[class*="language-"] > pre')
          .evaluateAll((pres) =>
            pres.map((pre) => pre.toggleAttribute("data-scrolls", pre.scrollWidth > pre.clientWidth)),
          );
        for (const ring of await rings(page, "pre[data-scrolls]")) {
          expect(ring, where).toEqual({ name: ring.name, drawn: true, cut: [] });
          measured++;
        }
      }
      expect(measured, `at ${String(width)} px`).toBeGreaterThan(0);
    }
  });

  // The outline beside a page from 1280 px: its column cuts what passes its right edge, never its links' rings.
  test(`${language.code}: the outline's links show their rings whole`, async ({ page }) => {
    for (const width of [1280, 1440]) {
      for (const path of ["how-it-works", "guides/recover-the-tool"]) {
        await open(page, `${prefix}${path}`, width);
        const found = await rings(page, ".VPDocAsideOutline .outline-link");
        const where = `${prefix}${path} at ${String(width)} px`;
        expect(found.length, where).toBeGreaterThan(0);
        for (const ring of found) {
          expect(ring, where).toEqual({ name: ring.name, drawn: true, cut: [] });
        }
      }
    }
  });

  // "Skip to content", the first stop of the keyboard, leads to the page's content: its first line lands under what
  // stays at the top, the site's bar and the outline's, from anywhere down the page.
  test(`${language.code}: "Skip to content" lands the content under the bars`, async ({ page }) => {
    for (const width of [375, 768, 1024, 1280]) {
      for (const path of ["how-it-works", "guides/install", "comparison"]) {
        await open(page, `${prefix}${path}`, width);
        await page.evaluate(() => {
          window.scrollTo(0, 600);
        });
        await page.keyboard.press("Tab");
        await page.keyboard.press("Enter");
        await page.waitForFunction(() => document.activeElement?.id === "VPContent");
        const first = await page
          .locator(".VPDoc :is(.translation-notice, h1)")
          .first()
          .evaluate((element) => element.getBoundingClientRect().top);
        expect(first, `${prefix}${path} at ${String(width)} px`).toBeGreaterThanOrEqual(await barsBottom(page));
      }
    }
  });

  // An anchor lands its heading 24 px under what stays at the top, as VitePress places it.
  test(`${language.code}: an anchor lands its heading under the bars`, async ({ page }) => {
    for (const width of [375, 1024, 1440]) {
      await open(page, `${prefix}how-it-works`, width);
      const anchors = await page
        .locator(".vp-doc h2 .header-anchor")
        .evaluateAll((links) => links.slice(1, 4).map((link) => link.getAttribute("href") ?? ""));
      expect(anchors).toHaveLength(3);
      for (const anchor of anchors) {
        // Its link has no width of its own, a mark that shows under the pointer: the page clicks it.
        await page.evaluate((href) => {
          document.querySelector<HTMLElement>(`.vp-doc a.header-anchor[href="${href}"]`)?.click();
        }, anchor);
        const heading = page.locator(`[id="${decodeURIComponent(anchor.slice(1))}"]`);
        await expect
          .poll(async () => Math.round((await heading.boundingBox())?.y ?? 0) - Math.round(await barsBottom(page)), {
            message: `${anchor} at ${String(width)} px`,
          })
          .toBe(24);
      }
    }
  });
}

for (const language of TABBED) {
  const prefix = prefixOf(language.code);

  // Each stop of the keyboard down a guide, past the bars: none lands behind the site's bar or the outline's, its top
  // under them; one higher than what the window shows under them, a long table, shows a part of itself at least. A
  // test for each page at each width: seventy keys each, short enough for a machine the other suites load.
  for (const width of [375, 1024, 1440]) {
    for (const path of ["guides/alerts", "guides/install"]) {
      test(`${language.code}: the keyboard's stops down ${path} land under the bars at ${String(width)} px`, async ({
        page,
      }) => {
        await open(page, `${prefix}${path}`, width);
        const hidden: string[] = [];
        for (let stop = 0; stop < 70; stop++) {
          await page.keyboard.press("Tab");
          const focused = await page.evaluate(() => {
            const element = document.activeElement;
            if (element === null || element.closest(".VPContent") === null || element.closest(".VPDocAside") !== null) {
              return undefined;
            }
            const box = element.getBoundingClientRect();
            return { top: box.top, bottom: box.bottom, name: element.textContent.trim().slice(0, 40) };
          });
          if (focused === undefined) continue;
          const bars = await barsBottom(page);
          const fits = focused.bottom - focused.top <= (page.viewportSize()?.height ?? 800) - bars;
          if ((fits && focused.top < bars - 0.5) || focused.bottom <= bars) {
            hidden.push(focused.name);
          }
        }
        expect(hidden, `${prefix}${path} at ${String(width)} px`).toEqual([]);
      });
    }
  }
}
