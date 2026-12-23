import { expect, test } from "@playwright/test";

// The footer's text starts where the page's text starts, at each width: on the home page (its sections; its hero is
// centred), on a page of text with its outline, on the wide comparison, and on a guide with the sidebar. The footer's
// first link and the start of the page's text are measured.

const PAGES = [
  { path: "/", text: ".VPHomeContent h2" },
  { path: "/how-it-works", text: ".VPDoc h1" },
  { path: "/comparison", text: ".VPDoc h1" },
  { path: "/guides/install", text: ".VPDoc h1" },
];
const WIDTHS = [1440, 1280, 1024, 768, 375];

for (const { path, text } of PAGES) {
  test(`${path}: the footer lines up with the page's text`, async ({ page }) => {
    test.skip(test.info().project.name !== "light", "the layout is the same in both themes");
    await page.goto(path);
    for (const width of WIDTHS) {
      await page.setViewportSize({ width, height: 900 });
      const lefts = await page.evaluate(async (selector) => {
        await new Promise((resolve) => requestAnimationFrame(resolve));
        const left = (element: Element | null): number | undefined => element?.getBoundingClientRect().left;
        return {
          text: left(document.querySelector(selector)),
          footer: left(document.querySelector(".site-footer .links a")),
        };
      }, text);
      const where = `${path} at ${String(width)} px`;
      expect(lefts.text, where).toBeDefined();
      expect(lefts.footer, where).toBeDefined();
      expect(Math.abs((lefts.footer ?? 0) - (lefts.text ?? 0)), where).toBeLessThan(1);
    }
  });
}

// Under the centred page of a missing address, the footer centres its links on the page's axis, and its line too.
test("/no-such-page: the footer's links are centred on the page", async ({ page }) => {
  test.skip(test.info().project.name !== "light", "the layout is the same in both themes");
  await page.goto("/no-such-page");
  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: 900 });
    const centres = await page.evaluate(async () => {
      await new Promise((resolve) => requestAnimationFrame(resolve));
      const centre = (element: Element | null): number | undefined => {
        const box = element?.getBoundingClientRect();
        return box === undefined ? undefined : box.left + box.width / 2;
      };
      const links = [...document.querySelectorAll(".site-footer .links a")];
      const lines = new Map<number, { left: number; right: number }>();
      for (const link of links) {
        const box = link.getBoundingClientRect();
        const line = lines.get(Math.round(box.top)) ?? { left: Infinity, right: -Infinity };
        lines.set(Math.round(box.top), { left: Math.min(line.left, box.left), right: Math.max(line.right, box.right) });
      }
      return {
        page: document.documentElement.clientWidth / 2,
        title: centre(document.querySelector(".NotFound .title")),
        lines: [...lines.values()].map((line) => (line.left + line.right) / 2),
        independence: centre(document.querySelector(".site-footer .independence")),
      };
    });
    const where = `the page of a missing address at ${String(width)} px`;
    expect(centres.lines.length, where).toBeGreaterThan(0);
    for (const line of centres.lines) {
      expect(Math.abs(line - centres.page), where).toBeLessThan(1.5);
    }
    expect(Math.abs((centres.independence ?? 0) - centres.page), where).toBeLessThan(1.5);
    expect(Math.abs((centres.title ?? 0) - centres.page), where).toBeLessThan(1.5);
  }
});
