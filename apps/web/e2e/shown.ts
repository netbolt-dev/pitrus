import type { Page } from "@playwright/test";

import type { Messages } from "../src/i18n/messages.ts";
import { expectAccessible } from "./accessibility.ts";
import { expectComplete } from "./completeness.ts";

const DESKTOP = { width: 1280, height: 900 };
const PHONE = { width: 390, height: 844 };

/** A screen as it must be on a desktop and on a phone: its texts whole, in the language of the run, and accessible. */
export async function expectShown(page: Page, m: Messages, screen: string): Promise<void> {
  await expectComplete(page, m, screen);
  await expectAccessible(page, screen);
  await page.setViewportSize(PHONE);
  await expectComplete(page, m, `${screen}, on a phone`);
  await expectAccessible(page, `${screen}, on a phone`);
  await page.setViewportSize(DESKTOP);
}
