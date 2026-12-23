import type { NextFunction, Request, Response } from "express";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/**
 * Refuses a request that changes something unless the browser says it comes from the interface itself: the Origin
 * header must be the configured origin. With SameSite=Strict cookies, a second guard against cross-site requests.
 */
export function sameOrigin(origin: string) {
  return (request: Request, response: Response, next: NextFunction): void => {
    if (SAFE_METHODS.has(request.method)) {
      next();
      return;
    }
    const fetchSite = request.get("sec-fetch-site");
    if (request.get("origin") !== origin || (fetchSite !== undefined && fetchSite !== "same-origin")) {
      response.status(403).json({ code: "forbidden_origin" });
      return;
    }
    next();
  };
}
