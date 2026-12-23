import { expect, type Page, test } from "@playwright/test";

import { PUBLISHED } from "./pages.ts";

// The cards of the restore's steps (RestoreSteps.vue), on the home page beside the carousel and on the page of how
// Pitrus works, in each published language, on a desktop's screen and a tablet's: every card as high as the others,
// and the cards of one row at one height. And the lists the site's components lay out, which VitePress would space as
// a page's own (`.vp-doc li + li`), putting every item after the first 8 px lower.

const WIDTHS = [
  { name: "desktop", width: 1280, height: 900 },
  { name: "tablet", width: 768, height: 1024 },
];

interface Card {
  readonly top: number;
  readonly height: number;
}

/** The cards of the restore's steps shown on the page, and how many of them a row holds. */
async function cardsOf(page: Page): Promise<{ cards: Card[]; columns: number }> {
  const list = page.locator(".restore-steps ol.cards").first();
  await list.scrollIntoViewIfNeeded();
  return list.evaluate((element) => ({
    cards: [...element.querySelectorAll(".card")].map((card) => {
      const box = card.getBoundingClientRect();
      return { top: Math.round(box.top * 10) / 10, height: Math.round(box.height * 10) / 10 };
    }),
    columns: getComputedStyle(element).gridTemplateColumns.split(" ").length,
  }));
}

for (const language of PUBLISHED) {
  const prefix = language.code === "en" ? "/" : `/${language.code}/`;
  for (const screen of WIDTHS) {
    test(`${language.code}, ${screen.name}: the cards of the restore's steps are as high as each other and aligned`, async ({
      page,
    }) => {
      await page.setViewportSize({ width: screen.width, height: screen.height });
      for (const path of [prefix, `${prefix}how-it-works`]) {
        await page.goto(path);
        const cards = page.locator(".restore-steps .card");
        // On a tablet the home page's figure may be too narrow for the cards, and show its numbered buttons instead.
        if (path === prefix && !(await cards.first().isVisible())) {
          await expect(page.locator(".restore-steps .number-button")).toHaveCount(4);
          continue;
        }
        const { cards: shown, columns } = await cardsOf(page);
        expect(shown, path).toHaveLength(4);
        const first = shown[0];
        for (const [index, card] of shown.entries()) {
          expect(card.height, `${path}, card ${String(index + 1)}`).toBeCloseTo(first?.height ?? 0, 0);
          const rowStart = shown[index - (index % columns)];
          expect(card.top, `${path}, card ${String(index + 1)}`).toBeCloseTo(rowStart?.top ?? 0, 0);
        }
      }
    });
  }

  test(`${language.code}: the lists the site's components lay out keep no spacing of a page's lists`, async ({
    page,
  }) => {
    for (const path of [prefix, `${prefix}how-it-works`, `${prefix}comparison`]) {
      await page.goto(path);
      const spaced = await page.evaluate(() =>
        [...document.querySelectorAll(".vp-doc :is(ol, ul)[class] > li + li")]
          .filter((item) => getComputedStyle(item).marginTop !== "0px")
          .map((item) => `${item.parentElement?.className ?? ""}: ${getComputedStyle(item).marginTop}`),
      );
      expect(spaced, path).toEqual([]);
    }
  });
}
