import { expect, test } from "@playwright/test";

// The search of the site, built with it: it finds the guides in each language, the English ones included, whose pages
// the dynamic route src/guides/[guide].md serves from docs/guides (config.ts, search's _render), and a result opens
// its page.

const SEARCHES = [
  { home: "/", query: "install", guide: "/guides/install" },
  { home: "/", query: "alert", guide: "/guides/alerts" },
  { home: "/fr/", query: "install", guide: "/fr/guides/install" },
];

for (const { home, query, guide } of SEARCHES) {
  test(`${home}: "${query}" finds ${guide}, and opens it`, async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(home);
    await page.locator(".VPNavBarSearchButton").click();
    await page.locator(".VPLocalSearchBox input").fill(query);
    const found = page.locator(`.VPLocalSearchBox .result[href^="${guide}#"]`).first();
    await expect(found).toBeVisible();
    await found.click();
    await expect(page).toHaveURL(new RegExp(`${guide}(#.*)?$`, "u"));
    await expect(page.locator(".VPDoc h1")).toBeVisible();
  });
}
