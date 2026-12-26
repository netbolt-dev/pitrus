// The person's gestures of a switchover at the interface of Pitrus, for the trials on the test Dokploy (S18, S23): the
// switchover menu of a restored database, the check of a copy back then the copy back, and the repoint with the
// original stopped, each followed until it finishes and confirmed by the original's name once its warnings show. The
// texts are those the interface shows in English (apps/web/src/i18n/en.ts).
import { expect as expectPage, type Page } from "@playwright/test";

import { finishProcedure, procedureSummary, T } from "./interface.js";
import { protectedRow } from "./protection-gestures.js";
import { ONCE_CONFIRMED } from "./sign-in.js";

/** The texts of the switchovers the person reads, in English. */
export const SWITCHOVER_TEXTS = {
  kindCheck: "Checking a copy back",
  kindCopyBack: "Copying back a restored database",
  kindRepoint: "Pointing the applications at a restored database",
  checkRemoved: "objects will be removed from the original",
  copyBack: "Copy back",
  repoint: "Repoint",
  stateProtected: "Protected",
  stateAbandoned: "Abandoned",
  stateWorking: "Working database",
} as const;

const S = SWITCHOVER_TEXTS;

/** Where the procedures of a trial run, as `finishProcedure` takes it. */
type ProcedurePlace = Parameters<typeof finishProcedure>[1];

/** What a switchover needs: where its procedures run, and the gesture that hands the platform key over first. */
export interface SwitchoverOptions {
  readonly place: ProcedurePlace;
  /** The restored database the switchover starts from. */
  readonly restoredName: string;
  /** The original's name, which the person types to confirm. */
  readonly originalName: string;
  /** How the report names the switchover. */
  readonly what: string;
  /** Hands the platform key over for the next procedure, in the modes with a key. */
  readonly handOver: () => Promise<void>;
}

/** Waits for what a switchover's page shows before its confirmation; if it does not, says where the procedure is. */
async function expectShown(page: Page, shown: () => Promise<void>, what: string): Promise<void> {
  try {
    await shown();
  } catch (error) {
    const procedure = new URL(page.url()).pathname.split("/").at(-1) ?? "";
    const first = (error as Error).message.split("\n")[0] ?? "";
    throw new Error(`${what}: ${first}\n${await procedureSummary(page, procedure)}`, { cause: error });
  }
}

/**
 * Starts a planned switchover and waits until it asks for its confirmation, its warnings shown. The agent's key, held
 * for a quarter of an hour, may have expired since the person last handed it over: the server then asks for it, the
 * person hands it over again through their passkey, and starts the switchover again.
 */
async function startSwitchover(page: Page, what: string): Promise<void> {
  const run = page.getByTestId("procedure-run");
  const signingKey = page.getByRole("button", { name: T.signingKey });
  const confirm = page.getByTestId("switchover-confirm");
  const deadline = Date.now() + 300_000;
  await run.click();
  for (;;) {
    if (await confirm.isVisible()) return;
    if (await signingKey.isVisible()) {
      console.log(`${what}: the agent's key handed over again`);
      await signingKey.click();
      await expectPage(signingKey).toBeHidden(ONCE_CONFIRMED);
      if ((await run.isVisible()) && (await run.isEnabled())) await run.click();
      continue;
    }
    if (Date.now() > deadline) {
      const procedure = new URL(page.url()).pathname.split("/").at(-1) ?? "";
      throw new Error(`${what}: no confirmation asked:\n${await procedureSummary(page, procedure)}`);
    }
    await page.waitForTimeout(2000);
  }
}

/** The row of a restored database of a name, among the restored databases. */
export function restoredRow(page: Page, name: string) {
  return page.getByTestId("restored-databases").locator(`[data-restored="${name}"]`);
}

/** Opens the switchover menu of a restored database, and chooses one. */
export async function openSwitchover(page: Page, restoredName: string, item: string): Promise<void> {
  await page.goto("/databases");
  await restoredRow(page, restoredName).getByTestId("switch-over").click();
  await page.getByRole("menuitem", { name: item }).click();
}

/**
 * Checks the copy back of a restored database into its original, then runs it, and waits until it is finished. With
 * `removed`, the name of an object of the original the restored database does not have, the check and the warnings
 * show it removed; without, the check refuses nothing.
 */
export async function copyBack(page: Page, options: SwitchoverOptions & { readonly removed?: string }): Promise<void> {
  const { place, what } = options;
  await options.handOver();
  await openSwitchover(page, options.restoredName, S.copyBack);
  await expectPage(page.getByText(S.kindCheck, { exact: true })).toBeVisible({ timeout: 120_000 });
  await finishProcedure(page, place, `${what}: the check of the copy back`, T, undefined, {
    handOver: options.handOver,
  });
  const check = page.url();
  if (options.removed !== undefined) {
    await expectPage(page.getByTestId("copy-back-check")).toContainText(S.checkRemoved, { timeout: 30_000 });
  }
  await expectPage(page.getByTestId("copy-back-refused")).toHaveCount(0);
  await options.handOver();
  await page.goto(check);
  await expectPage(page.getByTestId("copy-back")).toBeVisible({ timeout: 30_000 });
  await page.getByTestId("copy-back").click();
  await expectPage(page.getByText(S.kindCopyBack, { exact: true })).toBeVisible({ timeout: 120_000 });
  await startSwitchover(page, what);
  const removed = options.removed;
  if (removed !== undefined) {
    const warning = page.getByTestId("switchover-warnings").locator('[data-bullet="objects-removed"]');
    await expectShown(
      page,
      () => expectPage(warning).toContainText(removed, { timeout: 120_000 }),
      `${what}: the warnings of the copy back`,
    );
  }
  await finishProcedure(page, place, `${what}: the copy back`, T, options.originalName, {
    handOver: options.handOver,
  });
}

/**
 * Points the applications at a restored database, the original stopped (the dialog's one check box, ticked by
 * default), and waits until it is finished: the original abandoned, the copy protected as the working database.
 */
export async function repoint(page: Page, options: SwitchoverOptions): Promise<void> {
  const { place, what, restoredName, originalName } = options;
  await options.handOver();
  await openSwitchover(page, restoredName, S.repoint);
  const dialog = page.getByRole("dialog");
  await expectPage(dialog.getByRole("checkbox")).toBeChecked();
  await dialog.getByTestId("repoint").click();
  await expectPage(page.getByText(S.kindRepoint, { exact: true })).toBeVisible({ timeout: 120_000 });
  await startSwitchover(page, what);
  const warning = page.getByTestId("switchover-warnings").locator('[data-bullet="original-stopped"]');
  await expectShown(
    page,
    () => expectPage(warning).toHaveCount(1, { timeout: 120_000 }),
    `${what}: the warnings of the repoint`,
  );
  await finishProcedure(page, place, `${what}: the repoint`, T, originalName, { handOver: options.handOver });
  await page.goto("/databases");
  await expectPage(protectedRow(page, originalName).getByText(S.stateAbandoned)).toBeVisible({ timeout: 30_000 });
  await expectPage(protectedRow(page, restoredName).getByText(S.stateProtected)).toBeVisible();
  await expectPage(restoredRow(page, restoredName).getByText(S.stateWorking)).toBeVisible();
}
