// The colours, radii and fonts of the site are those of the interface, read from apps/web/src/style.css when the site
// builds: never a copy (docs/adr/0051). The interface picks its theme by data-theme on <html>; VitePress by the class
// "dark". This module takes the custom properties of the three sets of the interface (both themes, and what they
// share) and writes them under the selectors of VitePress.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import postcss, { type Rule } from "postcss";
import type { Plugin } from "vite";

/** The stylesheet of the interface, the one source of the tokens. */
export const INTERFACE_STYLESHEET = fileURLToPath(new URL("../../web/src/style.css", import.meta.url));

const MODULE = "virtual:pitrus-tokens.css";
const RESOLVED = `\0${MODULE}`;

/** The selectors of the interface, each with the set of custom properties it holds. */
const SETS = {
  shared: ":root",
  dark: ':root[data-theme="dark"]',
  light: ':root[data-theme="light"]',
} as const;

/** The custom properties of one rule of the stylesheet, at its top level, in their order. */
function customProperties(rule: Rule): [string, string][] {
  const properties: [string, string][] = [];
  rule.each((node) => {
    if (node.type === "decl" && node.prop.startsWith("--")) {
      properties.push([node.prop, node.value]);
    }
  });
  return properties;
}

/** The custom properties of each set of the interface: what both themes share, the dark theme and the light one. */
type TokenSets = Record<keyof typeof SETS, [string, string][]>;

/**
 * The custom properties of the three sets of the stylesheet. Throws if a set is missing, or if the two themes do not
 * define the same properties, rather than build a site whose colours would drift from the interface.
 */
function tokenSets(source: string): TokenSets {
  const found: Partial<TokenSets> = {};
  postcss.parse(source).each((node) => {
    if (node.type !== "rule") {
      return;
    }
    for (const [set, selector] of Object.entries(SETS) as [keyof typeof SETS, string][]) {
      if (node.selectors.map((s) => s.trim()).includes(selector)) {
        found[set] = [...(found[set] ?? []), ...customProperties(node)];
      }
    }
  });
  const { shared, dark, light } = found;
  if (shared === undefined || dark === undefined || light === undefined) {
    throw new Error(`The stylesheet of the interface lacks one of the rules ${Object.values(SETS).join(", ")}.`);
  }
  const names = (set: [string, string][]): string =>
    set
      .map(([name]) => name)
      .sort()
      .join(" ");
  if (names(dark) !== names(light)) {
    throw new Error("The dark and light themes of the interface do not define the same custom properties.");
  }
  return { shared, dark, light };
}

/** The background of the page in each theme, for the colour a browser gives its own bar (the "theme-color"). */
export function pageBackgrounds(source: string): { light: string; dark: string } {
  const { dark, light } = tokenSets(source);
  const background = (set: [string, string][]): string => {
    const value = set.find(([name]) => name === "--bg")?.[1];
    if (value === undefined) {
      throw new Error("The stylesheet of the interface gives no --bg to one of its themes.");
    }
    return value;
  };
  return { light: background(light), dark: background(dark) };
}

/**
 * The tokens of the interface as a stylesheet for VitePress: the shared ones and the light theme on :root, the dark
 * theme on .dark. Throws as tokenSets does.
 */
export function tokensStylesheet(source: string): string {
  const { shared, dark, light } = tokenSets(source);
  const block = (selector: string, properties: [string, string][]): string =>
    `${selector} {\n${properties.map(([name, value]) => `  ${name}: ${value};`).join("\n")}\n}\n`;
  return [
    "/* Generated from apps/web/src/style.css when the site builds (apps/site/.vitepress/tokens.ts). */",
    block(":root", [...shared, ...light]),
    block(".dark", dark),
  ].join("\n");
}

/** The Vite plugin that serves the tokens as the module "virtual:pitrus-tokens.css". */
export function interfaceTokens(): Plugin {
  return {
    name: "pitrus-interface-tokens",
    resolveId(id) {
      return id === MODULE ? RESOLVED : undefined;
    },
    load(id) {
      if (id !== RESOLVED) {
        return undefined;
      }
      this.addWatchFile(INTERFACE_STYLESHEET);
      return tokensStylesheet(readFileSync(INTERFACE_STYLESHEET, "utf8"));
    },
  };
}
