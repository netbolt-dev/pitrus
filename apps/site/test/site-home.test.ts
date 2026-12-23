import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

// The home page is VitePress's own, copied with a <main> for its root (SiteHome.vue): the copy holds only while it is
// the same as the installed original, but for that root. An upgrade of VitePress fails here until the copy is compared
// with its new original and the version it names is changed.

/** The VitePress the site builds with, as its dependency installs it. */
const VITEPRESS = fileURLToPath(new URL("../node_modules/vitepress", import.meta.url));
const ORIGINAL = readFileSync(join(VITEPRESS, "dist/client/theme-default/components/VPHome.vue"), "utf8");
const COPY = readFileSync(new URL("../.vitepress/theme/components/SiteHome.vue", import.meta.url), "utf8");

/** A part of a Vue file, its spaces made one, as Prettier may lay out the copy otherwise. */
function partOf(file: string, tag: "template" | "style"): string {
  const opening = tag === "template" ? "<template>" : "<style scoped>";
  const start = file.indexOf(opening);
  const end = file.lastIndexOf(`</${tag}>`);
  return file
    .slice(start, end)
    .replace(/\s+/gu, " ")
    .replace(/\s*(\/?>)/gu, "$1")
    .trim();
}

describe("the copy of VitePress's home page", () => {
  it("was copied from the installed VitePress", () => {
    const version = /copied from VitePress (\S+?),/u.exec(COPY)?.[1];
    const installed = (JSON.parse(readFileSync(join(VITEPRESS, "package.json"), "utf8")) as { version: string })
      .version;
    expect(version, "compare SiteHome.vue with the new VPHome.vue, then name the new version").toBe(installed);
  });

  it("is the original but for its root, a <main>", () => {
    const template = partOf(COPY, "template");
    expect(template).toMatch(/^<template> <main class="VPHome"/u);
    expect(template.replace("<main ", "<div ").replace(/<\/main>$/u, "</div>")).toBe(partOf(ORIGINAL, "template"));
    expect(partOf(COPY, "style")).toBe(partOf(ORIGINAL, "style"));
  });
});
