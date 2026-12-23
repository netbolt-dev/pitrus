// Pitrus installed on the test Dokploy from the catalog template alone (docs/adr/0038), as a person tries a template
// before it is in the catalog: a compose service created empty, then the template imported into it (`compose.import`),
// which processes template.toml as `compose.deployTemplate` does, the image of the service the only thing changed
// (src/catalog.ts). Then what the screen of a refused start asks of the person: the generated domain served over HTTPS,
// and PITRUS_ORIGIN set to it. The certificate is the default one of Dokploy's proxy, never one asked of a public
// authority: nothing about the test server reaches the logs of certificate transparency. `installFromTemplate` plays
// the whole path, as the trials of S22 and S23 take it, up to the first visit.
import { expect as expectPage, type Page } from "@playwright/test";

import type { LiveClient } from "./access.js";
import { openPerson, type Person } from "./browser.js";
import { type Blueprint, importPayload, TEMPLATE_ID } from "./catalog.js";
import { type ComposeService, deployAsItIs } from "./compose.js";
import { type Json, record, records, text, waitFor } from "./dokploy.js";
import { oneAtATime } from "./run-lock.js";
import { requireLiveServer } from "./server.js";

/** The domain Dokploy generated for the template's service. */
export interface GeneratedDomain {
  readonly domainId: string;
  readonly host: string;
  readonly port: number;
  readonly serviceName: string;
  readonly https: boolean;
  readonly certificateType: string;
}

/** The address of the server a generated domain names: `<name>-<hash>-<a>-<b>-<c>-<d>.sslip.io`. */
export function sslipAddress(host: string): string {
  const match = /-(\d{1,3})-(\d{1,3})-(\d{1,3})-(\d{1,3})\.sslip\.io$/u.exec(host);
  const address = match?.slice(1, 5).join(".");
  if (address === undefined || address === "127.0.0.1") {
    throw new Error("The generated domain names no address of the server: is the server's IP set in Dokploy?");
  }
  return address;
}

/** The value of one variable of a service's environment, as `NAME=value` lines. */
export function variableOf(env: string, name: string): string | undefined {
  const line = env.split("\n").find((item) => item.startsWith(`${name}=`));
  return line?.slice(name.length + 1).trim();
}

/** The environment with PITRUS_ORIGIN at the domain over HTTPS, every other line as it was. */
export function withHttpsOrigin(env: string, host: string): string {
  const lines = env.split("\n");
  const at = lines.findIndex((line) => line.startsWith("PITRUS_ORIGIN="));
  if (at === -1) throw new Error("The environment sets no PITRUS_ORIGIN.");
  return lines.map((line, index) => (index === at ? `PITRUS_ORIGIN=https://${host}` : line)).join("\n");
}

/** The domains of a compose service. */
export async function domainsOf(client: LiveClient, composeId: string): Promise<GeneratedDomain[]> {
  return records(await client.get("domain.byComposeId", { composeId })).map((domain: Json) => ({
    domainId: text(domain, "domainId"),
    host: text(domain, "host"),
    port: Number(domain.port),
    serviceName: text(domain, "serviceName"),
    https: domain.https === true,
    certificateType: typeof domain.certificateType === "string" ? domain.certificateType : "none",
  }));
}

/** The environment of a compose service, as Dokploy keeps it. */
export async function environmentOf(client: LiveClient, composeId: string): Promise<string> {
  const compose = record(await client.get("compose.one", { composeId }), "compose service");
  return typeof compose.env === "string" ? compose.env : "";
}

/**
 * Creates an empty compose service and imports the template into it, with the person's key (the owner's), the image
 * given in place of the template's. Deploys nothing.
 */
export async function importTemplate(
  client: LiveClient,
  place: { readonly environmentId: string; readonly name: string; readonly description?: string },
  blueprint: Blueprint,
  image: string,
): Promise<ComposeService> {
  // On Dokploy's own server, as the person installs from the catalog.
  requireLiveServer(undefined, `The service ${place.name}`);
  const service = await oneAtATime(async () => {
    const created = record(
      await client.post("compose.create", {
        name: place.name,
        appName: place.name,
        environmentId: place.environmentId,
        composeType: "docker-compose",
        description: place.description ?? "Pitrus trial: Pitrus installed from its catalog template, deleted after",
      }),
      "compose service",
    );
    const made: ComposeService = { composeId: text(created, "composeId"), appName: text(created, "appName") };
    await client.get("compose.one", { composeId: made.composeId });
    return made;
  });
  await client.post("compose.import", { composeId: service.composeId, base64: importPayload(blueprint, image) });
  return service;
}

/**
 * What the person does once Pitrus says it refused to start: the generated domain served over HTTPS, with the default
 * certificate of the platform's proxy, and PITRUS_ORIGIN set to it; then the service deployed again.
 */
export async function serveOverHttps(
  client: LiveClient,
  service: ComposeService,
  domain: GeneratedDomain,
): Promise<void> {
  await client.post("domain.update", {
    domainId: domain.domainId,
    host: domain.host,
    port: domain.port,
    serviceName: domain.serviceName,
    domainType: "compose",
    https: true,
    certificateType: "none",
  });
  const env = withHttpsOrigin(await environmentOf(client, service.composeId), domain.host);
  await client.post("compose.update", { composeId: service.composeId, env });
  await deployAsItIs(client, service, env);
}

/**
 * A request from the page, never from Node: the browser alone reaches the generated domain at the address the trial
 * maps it to, with no DNS asked (src/browser.ts), and sends the person's cookies.
 */
export async function fromPage(
  page: Page,
  path: string,
  init: { method?: string; headers?: Record<string, string>; body?: string } = {},
): Promise<{ status: number; body: unknown }> {
  return page.evaluate(
    async ({ path: target, init: options }) => {
      const response = await fetch(target, options);
      return { status: response.status, body: await response.json().catch((): unknown => null) };
    },
    { path, init },
  );
}

/**
 * Waits until the proxy routes the domain to the Pitrus that is wanted, and gives its status, read by the page. The
 * label names no host: the generated domain carries the server's address.
 */
export async function statusThrough(
  page: Page,
  origin: string,
  label: string,
  wanted: (status: Record<string, unknown>) => boolean,
): Promise<Record<string, unknown>> {
  return waitFor(
    label,
    async () => {
      const response = await page.goto(`${origin}/api/status`).catch(() => null);
      if (response?.ok() !== true) return undefined;
      const status = (await response.json().catch((): unknown => undefined)) as Record<string, unknown> | undefined;
      return status !== undefined && wanted(status) ? status : undefined;
    },
    { timeoutMs: 300_000, everyMs: 5_000 },
  );
}

/**
 * What the template gives, checked: one domain, the interface's, generated on sslip.io and served over HTTP; the origin
 * at it; a setup token of 32 random bytes in hexadecimal. Gives the domain and the token; names no host or token.
 */
export function checkTemplateGives(
  domains: readonly GeneratedDomain[],
  env: string,
): { readonly domain: GeneratedDomain; readonly setupToken: string } {
  const [domain, ...others] = domains;
  if (domain === undefined) throw new Error("The template gave Pitrus no domain.");
  if (others.length > 0)
    throw new Error(`The template gives ${String(others.length)} domain(s) besides the interface's.`);
  const shape = {
    serviceName: domain.serviceName,
    port: domain.port,
    https: domain.https,
    certificateType: domain.certificateType,
  };
  const wanted = { serviceName: TEMPLATE_ID, port: 3000, https: false, certificateType: "none" };
  if (JSON.stringify(shape) !== JSON.stringify(wanted)) {
    throw new Error(`The template's domain is ${JSON.stringify(shape)}, not ${JSON.stringify(wanted)}.`);
  }
  if (!domain.host.endsWith(".sslip.io")) throw new Error("The domain Dokploy generates is not on sslip.io.");
  if (variableOf(env, "PITRUS_ORIGIN") !== `http://${domain.host}`) {
    throw new Error("PITRUS_ORIGIN is not the generated domain over HTTP.");
  }
  const setupToken = variableOf(env, "PITRUS_SETUP_TOKEN") ?? "";
  if (!/^[0-9a-f]{64}$/u.test(setupToken)) throw new Error("The template generates no setup token of 64 hex digits.");
  return { domain, setupToken };
}

/**
 * Whether the status Pitrus gives on the generated domain over HTTP is the refusal of an origin served over HTTP,
 * naming PITRUS_ORIGIN at that domain.
 */
export function refusesHttpOrigin(status: Record<string, unknown>, host: string): boolean {
  const refusal = status.refused as Record<string, unknown> | undefined;
  return (
    refusal?.problem === "origin_http" &&
    refusal.setting === "PITRUS_ORIGIN" &&
    refusal.origin === `http://${host}` &&
    Object.keys(refusal).length === 3
  );
}

/**
 * The errors the page logged before Pitrus served HTTPS, without those expected then: the proxy answering 502 while a
 * deployment goes, or 404 over HTTP/2 (no reason phrase) while the route of the domain over HTTPS is not loaded yet,
 * and Chromium ignoring the opener policy of a page served over HTTP.
 */
export function unexpectedBeforeHttps(problems: readonly string[]): string[] {
  return problems.filter(
    (problem) =>
      !/status of 50[234] |status of 404 \(\)|Cross-Origin-Opener-Policy header has been ignored, because the URL's origin was untrustworthy/u.test(
        problem,
      ),
  );
}

/** What an installation from the template created so far, filled in as it goes, so that a failure puts it away. */
export interface TemplateInstallation {
  pitrus?: ComposeService;
  person?: Person;
}

/** Pitrus installed from the template, served over HTTPS, its first visit still to make. */
export interface Installed {
  readonly pitrus: ComposeService;
  readonly person: Person;
  readonly domain: GeneratedDomain;
  /** The origin over HTTPS, at the generated domain. */
  readonly origin: string;
  /** The setup token, as the person reads it in the service's environment. */
  readonly setupToken: string;
  /** The errors of the page before Pitrus served HTTPS that are not expected then: none in a sound installation. */
  readonly unexpectedProblems: readonly string[];
}

/**
 * Installs Pitrus from the template's files, with the person's key (the owner's), the image given in place of the
 * template's: imported and deployed as it is; on the generated domain, over HTTP, Pitrus refuses to start and its page
 * says why; the person then serves the domain over HTTPS and sets PITRUS_ORIGIN to it, and Pitrus starts, asking for
 * its first account. The person's page opens on the domain, mapped to the server's address without DNS, in the time
 * zone given. What is created is noted in `made` as it is.
 */
export async function installFromTemplate(
  client: LiveClient,
  place: { readonly environmentId: string; readonly name: string; readonly description?: string },
  blueprint: Blueprint,
  image: string,
  made: TemplateInstallation,
  options: { readonly beforeApi?: (path: string) => void; readonly timezoneId?: string } = {},
): Promise<Installed> {
  const pitrus = await importTemplate(client, place, blueprint, image);
  made.pitrus = pitrus;
  const env = await environmentOf(client, pitrus.composeId);
  const { domain, setupToken } = checkTemplateGives(await domainsOf(client, pitrus.composeId), env);
  await deployAsItIs(client, pitrus, env);

  const origin = `https://${domain.host}`;
  const person = await openPerson(origin, options.beforeApi, {
    hosts: { [domain.host]: sslipAddress(domain.host) },
    anyCertificate: true,
    ...(options.timezoneId === undefined ? {} : { timezoneId: options.timezoneId }),
  });
  made.person = person;
  const { page } = person;
  const refused = await statusThrough(
    page,
    `http://${domain.host}`,
    "Pitrus to answer on the generated domain",
    () => true,
  );
  if (!refusesHttpOrigin(refused, domain.host)) {
    throw new Error("On the generated domain over HTTP, Pitrus does not refuse the origin as expected.");
  }
  await page.goto(`http://${domain.host}/`);
  await expectPage(page.getByTestId("refused")).toHaveAttribute("data-problem", "origin_http");
  await expectPage(page.getByTestId("refused")).toContainText("PITRUS_ORIGIN");

  await serveOverHttps(client, pitrus, domain);
  const started = await statusThrough(
    page,
    origin,
    "Pitrus to start over HTTPS",
    (status) => status.refused === undefined,
  );
  if (JSON.stringify(started) !== JSON.stringify({ setupRequired: true, setupTokenConfigured: true })) {
    throw new Error(`Over HTTPS, Pitrus gives the status ${JSON.stringify(started)}, not a first visit to make.`);
  }
  const unexpectedProblems = unexpectedBeforeHttps(person.problems.splice(0));
  return { pitrus, person, domain, origin, setupToken, unexpectedProblems };
}
