import AxeBuilder from "@axe-core/playwright";
import { expect, type Page } from "@playwright/test";

// The automatic accessibility check of a page, by axe-core: the rules of WCAG 2.2, levels A and AA. Shared by the
// journeys of the screens and the gallery of the kit.

const TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];

/**
 * Fails with the rules a page breaks, each with the elements that break it. `disable` leaves out rules that do not
 * apply to the state checked, each with its reason where it is called.
 */
export async function expectAccessible(page: Page, what = page.url(), disable: string[] = []): Promise<void> {
  const { violations } = await new AxeBuilder({ page }).withTags(TAGS).disableRules(disable).analyze();
  const found = violations.map((violation) => ({
    rule: violation.id,
    impact: violation.impact,
    elements: violation.nodes.map((node) => node.target.join(" ")),
  }));
  expect(found, what).toEqual([]);
}
