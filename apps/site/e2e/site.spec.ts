import { existsSync } from "node:fs";
import { join } from "node:path";

import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";

import { SITE_URL } from "../.vitepress/site.ts";
import { builtPages, DIST, fileOf, idsOf, languageOfPath, PUBLISHED } from "./pages.ts";

// Every page of the built site, in each published language, in the light and the dark theme (one project each): it
// answers, declares its language, says when it is a translation, passes the rules of WCAG 2.2 A and AA (a contrast of
// 4.5:1 among them), loads its images, calls no other host, links only to pages and anchors that exist, says what a
// link to it shows (Open Graph), and, on a phone's width, scrolls only down.

const TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];

async function expectAccessible(page: Page): Promise<void> {
  const { violations } = await new AxeBuilder({ page }).withTags(TAGS).analyze();
  expect(
    violations.map((violation) => ({
      rule: violation.id,
      elements: violation.nodes.map((node) => node.target.join(" ")),
    })),
    page.url(),
  ).toEqual([]);
}

/** The metadata of a page's head: what a link to it shows, and its addresses. */
async function headOf(page: Page): Promise<Record<string, string | null>> {
  return page.evaluate(() => {
    const attribute = (selector: string, name: string): string | null =>
      document.head.querySelector(selector)?.getAttribute(name) ?? null;
    return {
      title: attribute('meta[property="og:title"]', "content"),
      description: attribute('meta[property="og:description"]', "content"),
      metaDescription: attribute('meta[name="description"]', "content"),
      image: attribute('meta[property="og:image"]', "content"),
      url: attribute('meta[property="og:url"]', "content"),
      canonical: attribute('link[rel="canonical"]', "href"),
      card: attribute('meta[name="twitter:card"]', "content"),
      xDefault: attribute('link[rel="alternate"][hreflang="x-default"]', "href"),
      english: attribute('link[rel="alternate"][hreflang="en"]', "href"),
    };
  });
}

/** Opens a page, collecting the requests it makes and the errors it logs. */
async function visit(page: Page, path: string): Promise<{ requests: string[]; errors: string[] }> {
  const requests: string[] = [];
  const errors: string[] = [];
  page.on("request", (request) => requests.push(request.url()));
  page.on("console", (message) => {
    if (message.type() === "error") {
      errors.push(message.text());
    }
  });
  page.on("pageerror", (error) => errors.push(error.message));
  const response = await page.goto(path);
  expect(response?.status(), path).toBe(200);
  await page.waitForLoadState("networkidle");
  return { requests, errors };
}

for (const path of builtPages()) {
  test(`${path} is complete, accessible, and calls no other host`, async ({ page, baseURL }, testInfo) => {
    const language = languageOfPath(path);
    const { requests, errors } = await visit(page, path);

    await expect(page.locator("html")).toHaveAttribute("lang", language.lang);
    await expect(page.locator("h1").first()).toBeVisible();
    await expect(page.getByTestId("translation-notice")).toHaveCount(language.code === "en" ? 0 : 1);
    await expect(page.locator("html")).toHaveClass(testInfo.project.name === "dark" ? /\bdark\b/u : /^(?!.*\bdark\b)/u);

    // Every image, lazy ones included, once scrolled to: loaded, and the one of the other theme hidden. Each is
    // scrolled to in turn: a jump to the bottom of a long page passes the lazy ones of its middle without loading them.
    for (const image of await page.locator("img").all()) {
      if (await image.isVisible()) {
        await image.scrollIntoViewIfNeeded();
      }
    }
    await page.waitForLoadState("networkidle");
    // Every shown image has its picture, however loaded the machine is: one just added says it is complete before
    // its request starts, so the check waits, and an image still without a picture after it is broken.
    const unloaded = (): Promise<string[]> =>
      page
        .locator("img")
        .evaluateAll((images) =>
          (images as HTMLImageElement[])
            .filter((image) => image.getClientRects().length > 0 && (!image.complete || image.naturalWidth === 0))
            .map((image) => image.src),
        );
    await expect.poll(unloaded, { timeout: 20_000 }).toEqual([]);
    await page.evaluate(() => {
      window.scrollTo(0, 0);
    });
    await expectAccessible(page);

    const origin = new URL(baseURL ?? "").origin;
    expect(requests.filter((url) => !url.startsWith("data:") && new URL(url).origin !== origin)).toEqual([]);
    expect(errors).toEqual([]);

    // Each link inside the site leads to a page that exists, and to an anchor that page holds.
    const hrefs = await page
      .locator("a[href]")
      .evaluateAll((links) => (links as HTMLAnchorElement[]).map((link) => link.href));
    const dead = hrefs
      .map((href) => new URL(href))
      .filter((url) => url.origin === origin)
      .filter((url) => {
        const file = fileOf(url.pathname);
        return file === undefined || (url.hash !== "" && !idsOf(file).has(decodeURIComponent(url.hash.slice(1))));
      })
      .map((url) => url.pathname + url.hash);
    expect([...new Set(dead)]).toEqual([]);

    // What a link to the page shows: its title, its description, the share image of its language (a file of the
    // site), its canonical address; and the English page as the one for any other language.
    const head = await headOf(page);
    expect(head.title, path).toBeTruthy();
    // Its own title: the site's name is og:site_name's, never repeated after it.
    expect(head.title, path).not.toMatch(/\| Pitrus$/u);
    expect(head.description, path).toBeTruthy();
    expect(head.metaDescription, path).toBe(head.description);
    expect(head.url, path).toBe(head.canonical);
    expect(head.card, path).toBe("summary_large_image");
    expect(head.xDefault, path).toBe(head.english);
    expect(head.image?.startsWith(`${SITE_URL}/share/`), path).toBe(true);
    expect(existsSync(join(DIST, new URL(head.image ?? "", SITE_URL).pathname)), path).toBe(true);

    // On a phone, the page scrolls only down: nothing is wider than the screen. One theme is enough.
    if (testInfo.project.name === "light") {
      await page.setViewportSize({ width: 375, height: 812 });
      // The theme reacts to the new width (its menus, its sidebar) in the frames that follow.
      const widths = await page.evaluate(async () => {
        for (let frame = 0; frame < 3; frame++) {
          await new Promise((resolve) => requestAnimationFrame(resolve));
        }
        return { scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth };
      });
      expect(widths.scroll, `${path} at 375 px`).toBeLessThanOrEqual(widths.client);
    }
  });
}

for (const language of PUBLISHED) {
  const home = language.code === "en" ? "/" : `/${language.code}/`;

  test(`${language.code}: the keyboard reaches the content first, and the theme switches`, async ({
    page,
  }, testInfo) => {
    await visit(page, home);
    await page.keyboard.press("Tab");
    const skip = page.locator(".VPSkipLink");
    await expect(skip).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/#VPContent$/u);

    const html = page.locator("html");
    const dark = testInfo.project.name === "dark";
    await page.getByRole("switch").first().click();
    await expect(html).toHaveClass(dark ? /^(?!.*\bdark\b)/u : /\bdark\b/u);
    await page.reload();
    await expect(html).toHaveClass(dark ? /^(?!.*\bdark\b)/u : /\bdark\b/u);
  });

  test(`${language.code}: an address without a page says so, in its language`, async ({ page }) => {
    await page.goto(`${home}no-such-page`);
    await expect(page.locator("html")).toHaveAttribute("lang", language.lang);
    await expect(page.locator(".NotFound .title")).toBeVisible();
  });
}

test("nothing moves for whoever asks for less motion", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await visit(page, "/");
  const durations = await page
    .locator(".VPButton, .VPNavBarMenuLink, .VPSwitch")
    .evaluateAll((elements) => elements.map((element) => getComputedStyle(element).transitionDuration));
  expect(durations.length).toBeGreaterThan(0);
  for (const duration of durations) {
    expect(duration.split(",").every((value) => parseFloat(value) <= 0.001)).toBe(true);
  }
});

test("the language menu leads to the same page in each published language", async ({ page }) => {
  test.skip(PUBLISHED.length < 2, "one language published: VitePress shows no language menu");
  await visit(page, "/guides/install");
  for (const language of PUBLISHED.filter((candidate) => candidate.code !== "en")) {
    await expect(
      page.locator(`a[hreflang="${language.lang}"][href="/${language.code}/guides/install"]`).first(),
    ).toBeAttached();
  }
});
