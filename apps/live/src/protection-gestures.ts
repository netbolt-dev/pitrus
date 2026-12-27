// The gestures of the protection of a database at the interface (architecture, section 3.2), and of its
// deactivation, shared by the trials that drive Pitrus: the agent of the database's server installed from the
// protection of its first database, each database protected, then deactivated. In manual mode, the person enters what
// the platform shows of the database, and applies each step by hand (src/by-hand.ts, through `finishProcedure`).
import type { Secret } from "@pitrus/core";
import { databaseRef } from "@pitrus/core";
import { DokployPlatform } from "@pitrus/platform-dokploy";
import { expect as expectPage, type Page } from "@playwright/test";

import type { TestAccess } from "./access.js";
import { askAgent, askProtection, finishProcedure, handOverKey, type Mode, openDatabases, T } from "./interface.js";
import { liveServerName } from "./server.js";
import { ONCE_CONFIRMED } from "./sign-in.js";

/** Where the procedures of a trial run, as `finishProcedure` takes it. */
type ProcedurePlace = Parameters<typeof finishProcedure>[1];

/** A database of the platform the person protects: its name on the platform, and its `postgresId`. */
export interface PlatformDatabase {
  readonly name: string;
  readonly postgresId: string;
}

/** How the person reaches the platform in a trial: the mode of access, and the disposable key of that mode. */
export interface Access {
  readonly mode: Mode;
  readonly disposable?: Secret;
  /** The test access, which reads a database's details in manual mode, as the person reads them on the platform. */
  readonly test: TestAccess;
  readonly place: ProcedurePlace;
}

/** The manual details of a database, as the person reads them on the platform, entered and checked. */
export async function enterByHand(page: Page, access: TestAccess, postgresId: string): Promise<void> {
  const details = await new DokployPlatform({ url: access.url })
    .open(access.owner)
    .readDatabase({ ref: databaseRef(`postgres:${postgresId}`) });
  if (details === undefined) throw new Error("The owner does not see the database.");
  await openDatabases(page);
  await page.getByRole("link", { name: T.addManual }).click();
  const form = page.getByTestId("manual-details");
  // Come back after the installation of the agent, the details entered before are kept in the tab's memory, and the
  // screen checks them again at once: nothing to enter.
  await expectPage(form.or(page.getByText(T.agentReady))).toBeVisible({ timeout: 30_000 });
  if (!(await form.isVisible())) return;
  const startup = details.startup.channel === "arguments" ? details.startup : undefined;
  await form.getByLabel(T.manual.name, { exact: true }).fill(details.name);
  // The identifier at the end of the address of the database's page, as Dokploy shows it.
  await form.getByLabel(T.manual.ref).fill(postgresId);
  await form.getByLabel(T.manual.image).fill(details.image);
  // The server as Dokploy shows it: its name, none for Dokploy's own.
  await form.getByLabel(T.manual.server, { exact: true }).fill(liveServerName() ?? "");
  // Its label also says that it is optional.
  await form.getByLabel(new RegExp(`^${T.manual.placeRef}\\b`, "u")).fill(details.placeRef ?? "");
  await form.getByLabel(T.manual.host).fill(details.host);
  await form.getByLabel(T.manual.port).fill(String(details.port));
  await form.getByLabel(T.manual.mainUser).fill(details.mainUser);
  await form.getByLabel(T.manual.dataPath).fill(details.dataPath);
  await form.getByLabel(T.manual.dataVolume).fill(details.dataVolumes[0] ?? "");
  await form.getByLabel(T.manual.command).fill((startup?.command ?? []).join("\n"));
  await form.getByLabel(T.manual.arguments).fill((startup?.arguments ?? []).join("\n"));
  if (details.onPlatformNetwork === true) await form.getByLabel(T.manual.onNetwork).check();
  await form.getByRole("button", { name: T.manual.check }).click();
}

/** Opens the protection of a database: from its row among the platform's databases, or by hand. */
export async function openProtection(page: Page, access: Access, database: PlatformDatabase): Promise<void> {
  if (access.mode === "manual") {
    await enterByHand(page, access.test, database.postgresId);
    return;
  }
  await page.goto("/databases");
  await page
    .getByTestId("platform-databases")
    .locator(`[data-platform-database="${database.name}"]`)
    .getByRole("link", { name: T.protect })
    .click();
}

/** Hands the platform key over for the next procedure, in the modes with a key. */
export async function handOver(page: Page, access: Access): Promise<void> {
  await handOverKey(page, access.mode, access.disposable);
}

/** Installs the agent of a database's server, from the protection of the database, and waits until it is finished. */
export async function installAgent(
  page: Page,
  access: Access,
  database: PlatformDatabase,
  what = `${access.mode}: the installation`,
): Promise<void> {
  await handOver(page, access);
  await openProtection(page, access, database);
  await askAgent(page, access.mode);
  await finishProcedure(page, access.place, what);
}

/**
 * Protects a database whose server has its agent, and waits until it is finished; refuses one the protection warns
 * could not be restored. In manual mode, the person enters the database's main password, read on the platform.
 */
export async function protectDatabase(
  page: Page,
  access: Access,
  database: PlatformDatabase,
  options: { readonly mainPassword?: string; readonly what?: string } = {},
): Promise<void> {
  await handOver(page, access);
  await openProtection(page, access, database);
  await expectPage(page.getByText(T.agentReady)).toBeVisible({ timeout: 30_000 });
  if (access.mode === "manual") {
    if (options.mainPassword === undefined) throw new Error("By hand, the protection needs the main password.");
    await page.getByLabel(T.manual.mainPassword).fill(options.mainPassword);
  }
  if (await page.getByLabel(T.restoreRisk).isVisible()) {
    throw new Error(`The protection of ${database.name} warns that a restore would not be possible.`);
  }
  await askProtection(page);
  await finishProcedure(page, access.place, options.what ?? `${access.mode}: the protection of ${database.name}`);
}

/** The row of a protected database of a name, among the databases Pitrus protects. */
export function protectedRow(page: Page, name: string) {
  return page.getByTestId("databases").locator("[data-database]").filter({ hasText: name });
}

/** Deactivates a protected database from its row, its start-up settings kept or removed, and waits until it is done. */
export async function deactivateDatabase(
  page: Page,
  access: Access,
  name: string,
  options: { readonly removeSettings: boolean; readonly what?: string },
): Promise<void> {
  await handOver(page, access);
  await page.goto("/databases");
  await protectedRow(page, name)
    .getByRole("button", { name: T.more.replace("{name}", name), exact: true })
    .click();
  // An action that asks a confirmation ends its name with an ellipsis.
  await page.getByRole("menuitem", { name: T.deactivate }).click();
  const dialog = page.getByRole("dialog");
  if (options.removeSettings) await dialog.getByLabel(T.removeSettings).check();
  await dialog.getByRole("button", { name: T.deactivateConfirm }).click();
  // A deactivation the server refuses opens no procedure: what the screen says instead tells why.
  try {
    await expectPage(page).toHaveURL(/\/procedures\/[^/]+$/u, ONCE_CONFIRMED);
  } catch (error) {
    const shown = await page
      .locator("main")
      .innerText()
      .catch(() => "");
    throw new Error(`The deactivation of ${name} opened no procedure:\n${shown.slice(0, 1500)}`, { cause: error });
  }
  await finishProcedure(page, access.place, options.what ?? `${access.mode}: the deactivation of ${name}`);
  await page.goto("/databases");
  await expectPage(protectedRow(page, name).getByText(T.stateAbandoned, { exact: true })).toBeVisible({
    timeout: 30_000,
  });
}
