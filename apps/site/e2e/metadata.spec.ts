import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import { TEXTS } from "../.vitepress/i18n/index.ts";
import { GUIDES, SITE_URL } from "../.vitepress/site.ts";
import { builtPages, DIST, fileOf, PUBLISHED } from "./pages.ts";

// What the built site says of itself beside its pages: a description of its own for each page, robots.txt, llms.txt
// with the guides in Markdown, and the page of a missing address, which holds its text without JavaScript. And the
// fonts it ships: Geist and Geist Mono only, never the Inter of VitePress's default theme.

/** The value of an attribute of a built page's head, its entities decoded as a browser would. */
function attributeOf(html: string, pattern: RegExp): string | undefined {
  const value = pattern.exec(html)?.[1];
  return value
    ?.replace(/&quot;/gu, '"')
    .replace(/&#39;/gu, "'")
    .replace(/&lt;/gu, "<")
    .replace(/&gt;/gu, ">")
    .replace(/&amp;/gu, "&");
}

test("each page has a description of its own", () => {
  test.skip(test.info().project.name !== "light", "the built files are the same in both themes");
  const byDescription = new Map<string, string[]>();
  for (const path of builtPages()) {
    const html = readFileSync(fileOf(path) ?? "", "utf8");
    const description = attributeOf(html, /<meta name="description" content="([^"]*)"/u) ?? "";
    expect(description.length, path).toBeGreaterThan(20);
    byDescription.set(description, [...(byDescription.get(description) ?? []), path]);
  }
  expect([...byDescription.values()].filter((paths) => paths.length > 1)).toEqual([]);
});

test("the site ships and preloads no font of VitePress's default theme", () => {
  test.skip(test.info().project.name !== "light", "the built files are the same in both themes");
  // "vitepress/theme" imports the default theme's fonts.css, which bundles Inter and preloads it on every page: the
  // site imports "vitepress/theme-without-fonts" only.
  expect(readdirSync(join(DIST, "assets")).filter((file) => /inter/iu.test(file))).toEqual([]);
  for (const path of builtPages()) {
    expect(readFileSync(fileOf(path) ?? "", "utf8"), path).not.toMatch(/<link[^>]+inter[^>]+\.woff2/iu);
  }
});

test("each page preloads the font of its text, and gives a browser's bar the page's colour in each theme", () => {
  test.skip(test.info().project.name !== "light", "the built files are the same in both themes");
  const font = readdirSync(join(DIST, "assets")).find((file) => /^geist-latin-wght-normal\.[\w-]+\.woff2$/u.test(file));
  expect(font).toBeDefined();
  for (const path of builtPages()) {
    const html = readFileSync(fileOf(path) ?? "", "utf8");
    expect(html, path).toContain(
      `<link rel="preload" href="/assets/${font ?? ""}" as="font" type="font/woff2" crossorigin="">`,
    );
    const themeColours = [...html.matchAll(/<meta [^>]*name="theme-color"[^>]*>/gu)].map(([tag]) => tag);
    expect(themeColours, path).toHaveLength(2);
    expect(themeColours[0], path).toMatch(/media="\(prefers-color-scheme: light\)" content="#faf9f7"/u);
    expect(themeColours[1], path).toMatch(/media="\(prefers-color-scheme: dark\)" content="#0d0c0b"/u);
  }
});

test("robots.txt lets the site be read and names its sitemap", async ({ request }) => {
  const response = await request.get("/robots.txt");
  expect(response.status()).toBe(200);
  const text = await response.text();
  expect(text).toContain("User-agent: *\nAllow: /");
  expect(text).toContain(`Sitemap: ${SITE_URL}/sitemap.xml`);
});

test("llms.txt links each guide as Markdown, served by the site, and the main pages", async ({ request }) => {
  const response = await request.get("/llms.txt");
  expect(response.status()).toBe(200);
  const text = await response.text();
  expect(text.startsWith(`# Pitrus\n\n> ${TEXTS.en.description}\n`)).toBe(true);
  for (const guide of GUIDES) {
    expect(text).toContain(`](${SITE_URL}/guides/${guide}.md)`);
    const markdown = await request.get(`/guides/${guide}.md`);
    expect(markdown.status(), guide).toBe(200);
    expect(await markdown.text(), guide).toBe(readFileSync(join(DIST, "guides", `${guide}.md`), "utf8"));
  }
  for (const page of ["how-it-works", "security", "comparison", "support"]) {
    expect(text).toContain(`](${SITE_URL}/${page})`);
  }
  // A guide's links that leave docs/guides lead to the repository, never to a relative file the site lacks.
  const install = readFileSync(join(DIST, "guides", "install.md"), "utf8");
  expect(install).not.toMatch(/\]\(\.\.\//u);
});

test.describe("without JavaScript", () => {
  test.use({ javaScriptEnabled: false });

  test("the page of a missing address says so, and leads to the home page of each language", async ({ page }) => {
    const response = await page.goto("/no-such-page");
    expect(response?.status()).toBe(404);
    const t = TEXTS.en.theme;
    await expect(page.getByRole("heading", { level: 1, name: t.notFoundTitle })).toBeVisible();
    // Playwright's text locators skip what a noscript element holds; the page's rendered text does not.
    expect(await page.locator("body").innerText()).toContain(t.notFoundQuote);
    await expect(page.getByRole("link", { name: t.notFoundLinkLabel })).toHaveAttribute("href", "/");
    for (const language of PUBLISHED.filter((candidate) => candidate.code !== "en")) {
      await expect(page.locator(`.NotFound a[href="/${language.code}/"]`)).toBeVisible();
    }
  });
});
