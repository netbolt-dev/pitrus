import AxeBuilder from "@axe-core/playwright";
import { expect, type Locator, type Page, test } from "@playwright/test";

import { textsOf } from "../.vitepress/i18n/index.ts";
import { SCREEN_LANGUAGES } from "../.vitepress/site.ts";
import { INTERVAL, SLIDES } from "../.vitepress/theme/restore-carousel.ts";
import { PUBLISHED } from "./pages.ts";

// The restore's carousel on the home page (RestoreCarousel.vue), in each published language, in the light and the
// dark theme: it turns on its own while seen, one slide per step in the screens of its language and theme, lights the
// card of the slide shown and fills a bar along it while it turns, says under the slides how to stop it, shows the
// slide of a card clicked, stops under the pointer, with the focus in it, at the person's word and while its tab is
// hidden, starts stopped for whoever asks for less motion, shows on a phone the part of each screen that matters, and
// passes the rules of WCAG 2.2 A and AA.

const TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];

/** Long enough for the carousel to have turned, had it been turning. */
const TURN = INTERVAL + 1500;

async function open(page: Page, path: string): Promise<Locator> {
  await page.goto(path);
  const carousel = page.locator(".restore-carousel");
  await carousel.locator(".slides").scrollIntoViewIfNeeded();
  return carousel;
}

/** Leaves the carousel, as a person moving on would: the pointer off it, and the focus out of the page. */
async function leave(page: Page): Promise<void> {
  await page.mouse.move(0, 0);
  await page.evaluate("document.activeElement?.blur()");
}

for (const language of PUBLISHED) {
  const home = language.code === "en" ? "/" : `/${language.code}/`;
  const texts = textsOf(language.code);
  const screens = SCREEN_LANGUAGES.find((code) => code === language.code) ?? "en";

  test(`${language.code}: the restore's carousel turns its slides while seen, and stops`, async ({
    page,
  }, testInfo) => {
    test.setTimeout(90_000);
    const carousel = await open(page, home);
    const cards = carousel.locator(".restore-steps button.card");
    await expect(cards).toHaveCount(SLIDES.length);
    await expect(carousel).toHaveAttribute("data-playing", "true");
    await expect(carousel).toHaveAttribute("data-slide", "0");
    await expect(cards.nth(0)).toHaveAttribute("aria-current", "true");

    // While it turns: a bar fills along the lit card alone, and a line under the steps says how to stop it.
    await expect(cards.nth(0).locator(".progress")).toHaveCount(1);
    await expect(carousel.locator(".restore-steps .cards .progress")).toHaveCount(1);
    await expect(carousel.locator(".hint")).toHaveClass(/\bshown\b/u);
    await expect(carousel.locator(".hint")).toHaveText(texts.carousel.hint);

    // It turns on its own to the restored database, its card lit, in the page's language and theme, and loaded.
    await expect(carousel).toHaveAttribute("data-slide", "1", { timeout: TURN });
    await expect(cards.nth(1)).toHaveAttribute("aria-current", "true");
    await expect(carousel.locator(".restore-steps .card.active")).toHaveCount(1);
    await expect(carousel.locator(".real-time")).toHaveClass(/\bshown\b/u);
    await expect(carousel.locator(".real-time")).toHaveText(texts.carousel.realTime);
    const theme = testInfo.project.name;
    const shown = carousel.locator(`.slide.current img.slide-${theme}`);
    await expect(shown).toHaveAttribute("src", `/screens/restored-${screens}-${theme}.webp`);
    await expect(shown).toHaveAttribute("alt", texts.screens.restored);
    await expect.poll(() => shown.evaluate((image) => (image as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
    await expect(carousel.locator(".slide:not(.current)").first()).toHaveAttribute("aria-hidden", "true");

    // Its fades done: a text halfway through one is lighter than it will be.
    await expect(carousel.locator(".slide.current")).toHaveCSS("opacity", "1");
    await expect(carousel.locator(".real-time")).toHaveCSS("opacity", "1");
    const { violations } = await new AxeBuilder({ page }).include(".restore-carousel").withTags(TAGS).analyze();
    expect(violations.map((violation) => violation.id)).toEqual([]);

    // Stopped while the pointer rests on it, and while its tab is hidden, its bar gone; going on after each.
    await carousel.locator(".slides").hover();
    await expect(carousel).toHaveAttribute("data-playing", "false");
    await expect(carousel.locator(".restore-steps .progress")).toHaveCount(0);
    await page.mouse.move(0, 0);
    await expect(carousel).toHaveAttribute("data-playing", "true");
    const setTab = (state: string): Promise<void> =>
      page.evaluate((visibility) => {
        Object.defineProperty(document, "visibilityState", { configurable: true, get: () => visibility });
        document.dispatchEvent(new Event("visibilitychange"));
      }, state);
    await setTab("hidden");
    await expect(carousel).toHaveAttribute("data-playing", "false");
    await setTab("visible");
    await expect(carousel).toHaveAttribute("data-playing", "true");

    // A card shows its own slide, and stops the carousel for the rest of the visit: the person has taken the lead.
    await cards.nth(3).click();
    await expect(carousel).toHaveAttribute("data-slide", "3");
    await expect(cards.nth(3)).toHaveAttribute("aria-current", "true");
    await expect(carousel.locator(".slide.current")).toHaveAttribute("data-screen", "confirm");
    await leave(page);
    await expect(carousel).toHaveAttribute("data-playing", "false");
    await page.waitForTimeout(TURN);
    await expect(carousel).toHaveAttribute("data-slide", "3");
    await cards.nth(1).click();
    await leave(page);
    await expect(carousel).toHaveAttribute("data-slide", "1");
    await expect(carousel.locator(".real-time")).toBeVisible();
    await expect(carousel).toHaveAttribute("data-playing", "false");

    // Stopped for good: no bar, and no line saying how to stop it.
    await expect(carousel.locator(".restore-steps .progress")).toHaveCount(0);
    await expect(carousel.locator(".hint")).not.toHaveClass(/\bshown\b/u);

    // No control of its own under the slides: the cards are its navigation.
    await expect(carousel.locator(".viewer").getByRole("button")).toHaveCount(0);
  });
}

test.describe("before the page runs", () => {
  test.use({ javaScriptEnabled: false, colorScheme: "dark" });

  test("the first slide is the restore's screen in the system's theme, the only picture fetched", async ({ page }) => {
    const pictures: string[] = [];
    page.on("request", (request) => {
      if (request.url().includes("/screens/")) pictures.push(new URL(request.url()).pathname);
    });
    await page.goto("/");
    const first = page.locator(".restore-carousel .slide").first();
    await expect(first.locator("picture source")).toHaveAttribute("srcset", "/screens/restore-en-dark.webp");
    await expect
      .poll(() => first.locator("img").evaluate((image) => new URL((image as HTMLImageElement).currentSrc).pathname))
      .toBe("/screens/restore-en-dark.webp");
    await expect(page.locator(".restore-carousel .slide img")).toHaveCount(1);
    expect(pictures).toEqual(["/screens/restore-en-dark.webp"]);
  });
});

test("the restore's carousel waits until it is seen", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 300 });
  await page.goto("/");
  await expect(page.locator(".restore-carousel")).toHaveAttribute("data-playing", "false");
  await page.waitForTimeout(TURN);
  await expect(page.locator(".restore-carousel")).toHaveAttribute("data-slide", "0");
});

test("the restore's carousel starts stopped for whoever asks for less motion, and turns by hand", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const carousel = await open(page, "/");
  await expect(carousel).toHaveAttribute("data-playing", "false");
  await page.waitForTimeout(TURN);
  await expect(carousel).toHaveAttribute("data-slide", "0");
  await expect(carousel.locator(".slide.current")).toHaveAttribute("data-screen", "restore");
  // No fade: the slide shown changes at once.
  expect(
    await carousel
      .locator(".slide")
      .first()
      .evaluate((slide) => getComputedStyle(slide).transitionDuration),
  ).toBe("0s");

  // From the keyboard: a card reached with Tab shows its slide.
  const cards = carousel.locator(".restore-steps button.card");
  await cards.nth(1).focus();
  await page.keyboard.press("Tab");
  await expect(cards.nth(2)).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(carousel).toHaveAttribute("data-slide", "2");
  await expect(carousel.locator(".slide.current")).toHaveAttribute("data-screen", "check");
  await expect(carousel).toHaveAttribute("data-playing", "false");
});

test.describe("on a phone", () => {
  test.use({ hasTouch: true });

  for (const code of ["en", "fr", "es"]) {
    test(`${code}: on a phone, the restore's step shown and its slide fit in one screen with the section's heading`, async ({
      page,
    }) => {
      const texts = textsOf(code);
      await page.setViewportSize({ width: 375, height: 812 });
      await page.goto(code === "en" ? "/" : `/${code}/`);
      const carousel = page.locator(".restore-carousel");
      // The section's heading just under the site's bar, as a person scrolling to it would leave it.
      const top = await carousel.evaluate((element) => {
        const headings = [...document.querySelectorAll("h2")].filter(
          (heading) => heading.getBoundingClientRect().top < element.getBoundingClientRect().top,
        );
        const heading = headings.at(-1) ?? element;
        const bar = document.querySelector(".VPNav")?.getBoundingClientRect().bottom ?? 0;
        window.scrollTo(0, heading.getBoundingClientRect().top + window.scrollY - bar - 8);
        return heading.getBoundingClientRect().top;
      });
      expect(top).toBeGreaterThan(0);

      // Four numbered buttons in place of the cards, and the step shown under them.
      await expect(carousel.locator(".restore-steps button.card").first()).toBeHidden();
      const numbers = carousel.locator(".restore-steps button.number-button");
      await expect(numbers).toHaveCount(4);
      const shown = carousel.getByTestId("step-shown");
      await expect(shown).toContainText(texts.restoreSteps.steps[0]?.title ?? "");

      // The step shown, its slide and the line under it, all in the screen at once.
      const inScreen = async (locator: Locator): Promise<boolean> => {
        const box = await locator.boundingBox();
        return box !== null && box.y >= 0 && box.y + box.height <= 812;
      };
      expect(await inScreen(shown)).toBe(true);
      expect(await inScreen(carousel.locator(".slides"))).toBe(true);
      expect(await inScreen(carousel.locator(".real-time"))).toBe(true);

      // The part of the screen that matters, large enough to read: the picture drawn wider than its box, which shows
      // the focus alone, its box five fourths as high as wide.
      const slides = await carousel.locator(".slides").boundingBox();
      const picture = await carousel.locator(".slide.current img").boundingBox();
      expect(slides).not.toBeNull();
      expect(picture?.width ?? 0).toBeGreaterThan((slides?.width ?? 0) * 2);
      expect((slides?.height ?? 0) / (slides?.width ?? 1)).toBeCloseTo(1.25, 1);

      // The carousel turns the step and its slide together, on its own, the slide in its place whatever the length
      // of the step's text.
      const slideTop = (await carousel.locator(".slides").boundingBox())?.y;
      await expect(carousel).toHaveAttribute("data-slide", "1", { timeout: TURN });
      await expect(numbers.nth(1)).toHaveAttribute("aria-current", "true");
      await expect(shown).toContainText(texts.restoreSteps.steps[1]?.title ?? "");
      await expect(shown).not.toContainText(texts.restoreSteps.steps[0]?.title ?? "");
      expect((await carousel.locator(".slides").boundingBox())?.y).toBe(slideTop);

      // A number touched shows its step and its slide, and stops the carousel for the rest of the visit: on a touch
      // screen no pointer rests on it, and this is how a person stops it.
      await numbers.nth(2).tap();
      await expect(carousel).toHaveAttribute("data-slide", "2");
      await expect(numbers.nth(2)).toHaveAttribute("aria-current", "true");
      await expect(shown).toContainText(texts.restoreSteps.steps[2]?.title ?? "");
      await leave(page);
      await expect(carousel).toHaveAttribute("data-playing", "false");
      await page.waitForTimeout(TURN);
      await expect(carousel).toHaveAttribute("data-slide", "2");
      expect(await inScreen(shown)).toBe(true);
      expect(await inScreen(carousel.locator(".slide.current"))).toBe(true);

      const { violations } = await new AxeBuilder({ page }).include(".restore-carousel").withTags(TAGS).analyze();
      expect(violations.map((violation) => violation.id)).toEqual([]);
    });
  }
});

for (const code of ["en", "fr", "es"]) {
  test(`${code}: on a laptop, the section's heading, the four cards, the slide and the line under it fit in one window`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(code === "en" ? "/" : `/${code}/`);
    const carousel = page.locator(".restore-carousel");
    const heading = carousel.locator("xpath=preceding::h2[1]");
    await heading.evaluate((element) => {
      const bar = document.querySelector(".VPNav")?.getBoundingClientRect().bottom ?? 0;
      window.scrollTo(0, element.getBoundingClientRect().top + window.scrollY - bar - 8);
    });
    const inScreen = async (locator: Locator): Promise<boolean> => {
      const box = await locator.boundingBox();
      return box !== null && box.y >= 0 && box.y + box.height <= 900;
    };
    expect(await inScreen(heading)).toBe(true);
    const cards = carousel.locator(".restore-steps button.card");
    await expect(cards).toHaveCount(4);
    for (const index of [0, 1, 2, 3]) expect(await inScreen(cards.nth(index))).toBe(true);
    expect(await inScreen(carousel.locator(".slides"))).toBe(true);
    expect(await inScreen(carousel.locator(".real-time"))).toBe(true);
  });
}
