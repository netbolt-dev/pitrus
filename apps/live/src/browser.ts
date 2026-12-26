// The person at the interface, for the trials on the test Dokploy: Chromium driven by Playwright, in English, with a
// virtual authenticator whose passkeys have the PRF extension, which unlocks the sealed keys (as in apps/web/e2e).
import { type Browser, type BrowserContext, chromium, type Page } from "@playwright/test";

export interface Person {
  readonly browser: Browser;
  readonly context: BrowserContext;
  readonly page: Page;
  /** Every request to the API: its method and path, and its body, which a trial searches for secrets. */
  readonly sent: { readonly path: string; readonly body: string }[];
  /** The errors the page logged or threw. */
  readonly problems: string[];
  /** The device is lost: its passkeys are gone, and it makes others. */
  readonly losePasskeys: () => Promise<void>;
}

/** How the browser of a person differs from the default one. */
export interface PersonOptions {
  /** The time zone of the browser; the machine's unless given. */
  readonly timezoneId?: string;
  /**
   * Host names the browser reaches at an address of the trial's choosing, without asking any DNS (Chromium's
   * `--host-resolver-rules`): the domain a platform generates names the server's address in it already.
   */
  readonly hosts?: Readonly<Record<string, string>>;
  /**
   * Accepts a certificate no authority signed: the default certificate of the platform's proxy, which a trial serves
   * HTTPS with rather than ask a public authority for one (docs/adr/0038). Passkeys work there, in Chromium.
   */
  readonly anyCertificate?: boolean;
}

/**
 * Opens the page of a person, in the time zone given or the machine's; `beforeApi` sees the path of each request to
 * the API before it leaves, so that a trial writes down what it names before Pitrus creates anything under it.
 */
export async function openPerson(
  origin: string,
  beforeApi?: (path: string) => void,
  options: PersonOptions = {},
): Promise<Person> {
  const rules = Object.entries(options.hosts ?? {}).map(([host, address]) => `MAP ${host} ${address}`);
  const browser = await chromium.launch(
    rules.length === 0 ? {} : { args: [`--host-resolver-rules=${rules.join(",")}`] },
  );
  const context = await browser.newContext({
    baseURL: origin,
    locale: "en-US",
    acceptDownloads: true,
    ...(options.timezoneId === undefined ? {} : { timezoneId: options.timezoneId }),
    ...(options.anyCertificate === true ? { ignoreHTTPSErrors: true } : {}),
  });
  if (beforeApi !== undefined) {
    await context.route(
      (url) => url.pathname.startsWith("/api/"),
      async (route) => {
        beforeApi(new URL(route.request().url()).pathname);
        await route.continue();
      },
    );
  }
  const page = await context.newPage();
  const sent: { path: string; body: string }[] = [];
  const problems: string[] = [];
  context.on("request", (request) => {
    const url = new URL(request.url());
    if (url.pathname.startsWith("/api/")) {
      sent.push({ path: `${request.method()} ${url.pathname}`, body: request.postData() ?? "" });
    }
  });
  page.on("console", (message) => {
    if (message.type() === "error" && !/status of 40[0139]|status of 429/u.test(message.text())) {
      problems.push(message.text());
    }
  });
  page.on("pageerror", (error) => problems.push(error.message));
  const cdp = await context.newCDPSession(page);
  await cdp.send("WebAuthn.enable");
  const { authenticatorId } = await cdp.send("WebAuthn.addVirtualAuthenticator", {
    options: {
      protocol: "ctap2",
      transport: "internal",
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
      hasPrf: true,
    },
  });
  const losePasskeys = async (): Promise<void> => {
    await cdp.send("WebAuthn.clearCredentials", { authenticatorId });
  };
  return { browser, context, page, sent, problems, losePasskeys };
}
