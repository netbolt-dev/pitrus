import { describe, expect, it } from "vitest";

import { sectionOf } from "./trail.js";

describe("the section of a page", () => {
  it("is the page itself for a section of the menu", () => {
    expect(sectionOf("overview")).toBe("overview");
    expect(sectionOf("audit-log")).toBe("audit-log");
    expect(sectionOf("account")).toBe("account");
  });

  it("is the databases for the pages below them", () => {
    for (const page of ["protect", "protect-manual", "restore-database", "procedure"]) {
      expect(sectionOf(page)).toBe("databases");
    }
  });

  it("is none for a page outside the menu", () => {
    for (const page of ["sign-in", "setup", "not-found", "key-setup", "toString", "constructor"]) {
      expect(sectionOf(page)).toBeUndefined();
    }
  });
});
