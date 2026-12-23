import { expect, type Page } from "@playwright/test";

import { en } from "../src/i18n/en.ts";
import type { Messages } from "../src/i18n/messages.ts";

// What every screen must hold in each language (docs/adr/0043): every text in the language of the run, none left in
// English or shown by its key, and every text inside its place, none cut or spilling out of it.

interface Tree {
  readonly [key: string]: string | Tree;
}

function leaves(tree: Tree, prefix = ""): [string, string][] {
  return Object.entries(tree).flatMap(([key, value]) =>
    typeof value === "string" ? [[`${prefix}${key}`, value] as [string, string]] : leaves(value, `${prefix}${key}.`),
  );
}

/**
 * The pieces of English that would show only if a text were left untranslated: each English text that differs in
 * the language of the run, cut at its values, in pieces long enough not to be a word the languages share, and that
 * no text of the run's language holds (a name of a screen of the platform, kept in English, is one).
 */
function englishPieces(messages: Messages): string[] {
  const translated = new Map(leaves(messages));
  const all = [...translated.values()].join("\n");
  const pieces = leaves(en)
    .filter(([key, text]) => translated.get(key) !== text)
    .flatMap(([, text]) => text.split(/\{\w+\}/u).map((piece) => piece.trim()))
    .filter((piece) => piece.length >= 16 && piece.includes(" ") && !all.includes(piece));
  return [...new Set(pieces)];
}

/** The keys of the texts, which vue-i18n would show in place of a text it lacks. */
const KEYS = leaves(en).map(([key]) => key);

// The scripts below run in the page, which the type checker of the tests does not know (no DOM in Node.js): they are
// strings, as page.evaluate takes them.

/** The texts a person reads or hears on the page: what is shown, and the names and hints given to assistive tools. */
const TEXTS_OF_PAGE = `(() => {
  const names = ["aria-label", "placeholder", "title", "alt"];
  const attributes = [...document.querySelectorAll("[aria-label], [placeholder], [title], [alt]")].flatMap(
    (element) => names.map((name) => element.getAttribute(name) ?? ""),
  );
  return [document.title, document.body.innerText, ...attributes].join("\\n");
})()`;

/**
 * The elements whose content goes past their box: a text cut by an ellipsis or by a hidden overflow, or spilling over
 * its neighbours. Elements made to scroll, those hidden for assistive tools only (one pixel wide), and the values in
 * monospace, which the kit cuts on purpose (a key, an identifier, a command), are left out, and so are the elements
 * that match a selector of `ignored`. When the page scrolls sideways, the elements past its right edge that hold none
 * that is are named: the ones that push it.
 */
const overflowsOfPage = (ignored: readonly string[]) => `(() => {
  const ignored = ${JSON.stringify(ignored)};
  const found = [];
  const root = document.documentElement;
  const name = (element) => element.tagName.toLowerCase() +
    (typeof element.className === "string" && element.className.trim() !== ""
      ? "." + element.className.trim().replace(/\\s+/gu, ".")
      : "");
  const text = (element) => (element.innerText || element.textContent || "").trim().replace(/\\s+/gu, " ").slice(0, 80);
  if (root.scrollWidth > root.clientWidth + 1) {
    const past = [...document.body.querySelectorAll("*")].filter(
      (element) => element.getBoundingClientRect().right > root.clientWidth + 1,
    );
    const pushing = past.filter((element) => !past.some((other) => other !== element && element.contains(other)));
    found.push("the page scrolls sideways: " + root.scrollWidth + " for " + root.clientWidth + " pixels, past the edge: " +
      pushing.map((element) => name(element) + ' "' + text(element) + '"').join(", "));
  }
  for (const element of document.body.querySelectorAll("*")) {
    const style = getComputedStyle(element);
    if (style.display === "none" || style.visibility === "hidden" || element.getClientRects().length === 0) continue;
    if (element.clientWidth <= 1 || element.clientHeight <= 1 || element.closest(".mono") !== null) continue;
    if (ignored.some((selector) => element.matches(selector))) continue;
    const wide = !["auto", "scroll"].includes(style.overflowX) && element.scrollWidth > element.clientWidth + 1;
    const tall = ["hidden", "clip"].includes(style.overflowY) && element.scrollHeight > element.clientHeight + 1;
    if (wide) found.push(name(element) + ' "' + text(element) + '" (' + element.scrollWidth + " for " + element.clientWidth + " wide)");
    if (tall) found.push(name(element) + ' "' + text(element) + '" (' + element.scrollHeight + " for " + element.clientHeight + " tall)");
  }
  return found;
})()`;

/**
 * Fails when the page shows a text left in English or a key in place of a text, in a run of another language, or
 * when a text goes past its place. `what` names the screen and its state in the failure; `ignore`, selectors of
 * elements whose width is not the check's, each with its reason where it is called.
 */
export async function expectComplete(
  page: Page,
  messages: Messages,
  what: string,
  ignore: readonly string[] = [],
): Promise<void> {
  await page.evaluate("document.fonts.ready.then(() => undefined)");
  const texts = await page.evaluate<string>(TEXTS_OF_PAGE);
  const leftInEnglish = messages === en ? [] : englishPieces(messages).filter((piece) => texts.includes(piece));
  expect(leftInEnglish, `${what}: texts left in English`).toEqual([]);
  const shownAsKeys = KEYS.filter((key) =>
    new RegExp(`(^|[^\\w.])${key.replaceAll(".", "\\.")}($|[^\\w.])`, "u").test(texts),
  );
  expect(shownAsKeys, `${what}: keys shown in place of their text`).toEqual([]);
  expect(await page.evaluate<string[]>(overflowsOfPage(ignore)), `${what}: texts past their place`).toEqual([]);
}
