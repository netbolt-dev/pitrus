// A server that refused to start (docs/adr/0038): its settings keep it from running, such as an origin over plain
// HTTP, which the domain a platform generates for a template is. Rather than stop, and be started again and again by
// the platform, it serves the web interface, which shows why and what to change, and answers nothing else: no tool
// data is opened, no account exists, no request reaches a platform. It never shows the value of a setting, except the
// origin over HTTP or at an IP address, and then only its scheme, host and port: an origin refused for its credentials,
// path or query is never repeated, since the status answers anyone.
import express, { type Express } from "express";

import type { ConfigError, ConfigProblem } from "./config.js";
import { securityHeaders, webInterface } from "./http.js";
import { PLATFORM_NAME } from "./settings/settings.js";

/** What the screen shows of a refusal. */
export interface Refusal {
  readonly problem: ConfigProblem;
  /** The environment variable to change. */
  readonly setting?: string;
  /** The scheme, host and port of the origin it was given, for an origin over HTTP or at an IP address. */
  readonly origin?: string;
}

/** The longest origin the screen repeats. */
const ORIGIN_SHOWN = 200;

/** The scheme, host and port of an origin, and nothing else of it; nothing for a value that is no address. */
function shownOrigin(value: string | undefined): string | undefined {
  try {
    const origin = new URL(value?.trim() ?? "").origin;
    return origin === "null" || origin.length > ORIGIN_SHOWN ? undefined : origin;
  } catch {
    return undefined;
  }
}

/** The refusal of a setting, as the screen shows it. */
export function refusalOf(error: ConfigError, env: Readonly<Record<string, string | undefined>>): Refusal {
  const origin =
    error.problem === "origin_http" || error.problem === "origin_ip" ? shownOrigin(env.PITRUS_ORIGIN) : undefined;
  return {
    problem: error.problem,
    ...(error.setting === undefined ? {} : { setting: error.setting }),
    ...(origin === undefined ? {} : { origin }),
  };
}

/**
 * The application of a refused server: the status says why, every other route of the API answers 503, and the web
 * interface is served with the same headers as when the server runs.
 */
export function refusalApp(refusal: Refusal, webRoot: string): Express {
  const app = express();
  app.disable("x-powered-by");
  app.use(securityHeaders(false));
  app.get("/api/status", (_request, response) => {
    response.setHeader("Cache-Control", "no-store");
    response.json({
      setupRequired: false,
      setupTokenConfigured: false,
      platform: PLATFORM_NAME,
      refused: refusal,
    });
  });
  app.use("/api", (_request, response) => {
    response.status(503).json({ code: "server_refused_to_start" });
  });
  app.use(webInterface(webRoot));
  return app;
}
