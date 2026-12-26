// The person who updates an agent from the interface of Pitrus, for the trials on the test Dokploy (docs/adr/0059): the
// update asked from the Agents page, going back to the former version, and the state a procedure stops at. The texts
// are those the interface shows in English (apps/web/src/i18n/en.ts).
import { expect as expectPage, type Page } from "@playwright/test";

import { sleep } from "./dokploy.js";
import { procedureSummary, T } from "./interface.js";
import { ONCE_CONFIRMED } from "./sign-in.js";

/** The texts of an agent's update. */
export const UPDATE = {
  action: "Update",
  goBack: "Go back",
  waiting: "Waiting for the agent",
  interrupted: "Interrupted",
  wentBack: "Former version back",
};

/** The texts of a procedure driven until the former version is back, as `finishProcedure` takes them. */
export const UNTIL_BACK = { ...T, finished: UPDATE.wentBack };

/** Asks for the update of an agent from the Agents page, and confirms it: the page of its procedure starts it. */
export async function askAgentUpdate(page: Page, agent: string): Promise<void> {
  await page.goto("/agents");
  const row = page.getByTestId("agents").locator(`[data-agent="${agent}"]`);
  await row.getByTestId("agent-update").getByRole("button", { name: UPDATE.action }).click();
  await page.getByTestId("agent-update-confirm").click();
  await expectPage(page).toHaveURL(/\/procedures\/[^/]+$/u, ONCE_CONFIRMED);
}

/** Goes back to the former version, from the page of the update that waits, or that stopped. */
export async function goBack(page: Page): Promise<void> {
  await page.getByRole("button", { name: /^Go back to version /u }).click();
  await page.getByRole("dialog").getByRole("button", { name: UPDATE.goBack, exact: true }).click();
  await expectPage(page.getByRole("dialog")).toBeHidden({ timeout: 300_000 });
}

/** Waits until the procedure of the page shows a state, handing the agent's key over when it asks for it. */
export async function untilState(page: Page, wanted: string, what: string): Promise<void> {
  const deadline = Date.now() + 900_000;
  const procedure = new URL(page.url()).pathname.split("/").at(-1) ?? "";
  for (;;) {
    const key = page.getByRole("button", { name: T.signingKey });
    if ((await key.isVisible()) && (await key.isEnabled())) await key.click();
    const shown = (await page.getByTestId("procedure-state").textContent())?.trim();
    // Stopped on a key is not stopped: the key handed over, the procedure goes on.
    if (shown === wanted && !(await key.isVisible())) return;
    if (shown === T.finished || shown === T.blocked || Date.now() > deadline) {
      throw new Error(`${what} did not come to "${wanted}": ${await procedureSummary(page, procedure)}`);
    }
    await sleep(1_000);
  }
}
