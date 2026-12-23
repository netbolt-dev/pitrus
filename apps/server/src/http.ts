import { existsSync } from "node:fs";
import { join } from "node:path";

import type { NestExpressApplication } from "@nestjs/platform-express";
import cookieParser from "cookie-parser";
import express, { type NextFunction, type Request, type Response } from "express";
import helmet from "helmet";

import type { Config } from "./config.js";
import { sameOrigin } from "./security/same-origin.js";
import type { TrustedProxies } from "./security/trusted-proxies.js";

/**
 * The headers of every response (helmet): a content security policy with no inline script or style and nothing from
 * another origin, no framing, no referrer, and HSTS over HTTPS.
 */
export function securityHeaders(https: boolean) {
  return helmet({
    contentSecurityPolicy: {
      useDefaults: false,
      directives: {
        "default-src": ["'self'"],
        "script-src": ["'self'"],
        "style-src": ["'self'"],
        "img-src": ["'self'", "data:"],
        "font-src": ["'self'"],
        "connect-src": ["'self'"],
        "object-src": ["'none'"],
        "base-uri": ["'none'"],
        "form-action": ["'self'"],
        "frame-ancestors": ["'none'"],
        ...(https ? { "upgrade-insecure-requests": [] } : {}),
      },
    },
    crossOriginEmbedderPolicy: true,
    referrerPolicy: { policy: "no-referrer" },
    strictTransportSecurity: https ? { maxAge: 63_072_000, includeSubDomains: true } : false,
  });
}

/** Serves the built web interface, and its index.html for every other path outside /api. */
export function webInterface(webRoot: string) {
  const files = express.static(webRoot, {
    index: false,
    setHeaders: (response, path) => {
      // Vite names assets by their content: they never change.
      response.setHeader(
        "Cache-Control",
        path.includes("/assets/") ? "public, max-age=31536000, immutable" : "no-cache",
      );
    },
  });
  return [
    files,
    (request: Request, response: Response, next: NextFunction) => {
      if ((request.method !== "GET" && request.method !== "HEAD") || request.path.startsWith("/api/")) {
        next();
        return;
      }
      response.setHeader("Cache-Control", "no-cache");
      // Relative to the root: send refuses an absolute path that crosses a hidden folder, such as a checkout in .claude/.
      response.sendFile("index.html", { root: webRoot });
    },
  ];
}

/**
 * The headers, cookies and origin check of every request, and the web interface. The address of a client is the
 * address of its peer, unless that peer is a trusted proxy (docs/adr/0039).
 */
export function configureHttp(app: NestExpressApplication, config: Config, proxies: TrustedProxies): void {
  app.set("trust proxy", (address: string) => proxies.trusts(address));
  app.disable("x-powered-by");
  app.use(securityHeaders(config.origin.startsWith("https:")));
  app.use(cookieParser());
  app.use("/api", sameOrigin(config.origin));
  if (existsSync(join(config.webRoot, "index.html"))) {
    app.use(webInterface(config.webRoot));
  }
}
