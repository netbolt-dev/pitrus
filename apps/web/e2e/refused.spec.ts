import { expect, test } from "@playwright/test";

import { en } from "../src/i18n/en.ts";
import { es } from "../src/i18n/es.ts";
import { fr } from "../src/i18n/fr.ts";
import type { Messages } from "../src/i18n/messages.ts";
import { expectAccessible } from "./accessibility.ts";
import { expectComplete } from "./completeness.ts";
import { languageOf } from "./settings.ts";

// A server whose origin is over plain HTTP, as the domain a platform generates for a template is (docs/adr/0038): it
// refuses to start, and every page says why and what to change, in the person's language, in every language.

const ORIGIN = "http://pitrus-0a1b2c-203-0-113-5.sslip.io";

const MESSAGES: Record<string, Messages> = { en, fr, es };

test("every page says why the server refused to start, and what to change", async ({ page }, testInfo) => {
  const m = MESSAGES[languageOf(testInfo.project.name).name] ?? en;
  for (const path of ["/", "/setup", "/databases", "/no-such-page"]) {
    await page.goto(path);
    await expect(page).toHaveURL(/\/start-up$/u);
    await expect(page.getByRole("heading", { name: m.refused.title })).toBeVisible();
  }
  const screen = page.getByTestId("refused");
  await expect(screen).toHaveAttribute("data-problem", "origin_http");
  await expect(screen).toContainText(m.refused.originHttp);
  // The origin over HTTP is shown as the status gives it, reduced to its scheme, host and port.
  await expect(screen.getByTestId("refused-origin")).toContainText(ORIGIN);
  await expect(screen).toContainText(m.refused.originStep1);
  await expect(screen).toContainText(m.refused.keepAddress);
  await expectAccessible(page);
  await expectComplete(page, m, "the refusal to start");
});

test("the API answers nothing but the status", async ({ request }) => {
  const status = await request.get("/api/status");
  expect(await status.json()).toEqual({
    setupRequired: false,
    setupTokenConfigured: false,
    platform: "Dokploy",
    refused: { problem: "origin_http", setting: "PITRUS_ORIGIN", origin: ORIGIN },
  });
  const session = await request.get("/api/session");
  expect(session.status()).toBe(503);
});
