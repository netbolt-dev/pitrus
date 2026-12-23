// Renders the share images of the site and its touch icon, never retouched by hand: run it again when an input changes.
//
//   pnpm --filter @pitrus/site share-images
//     Writes, in Playwright's Chromium, src/public/share/<code>.png for each published language (1200 by 630: the
//     horizontal logo, the hero's text and tagline of that language's home page, a crop of its restore screen, in the
//     light theme of the interface), src/public/apple-touch-icon.png (180 by 180: the slice of the logo on the theme's
//     ground), and .vitepress/share.json, the hash of the inputs of each. test/share-images.test.ts fails, naming this
//     command, once an input no longer matches its hash.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { REPOSITORY_ROOT } from "../.vitepress/markdown.ts";
import { type Hero, heroOf } from "../.vitepress/metadata.ts";
import { LANGUAGES, type LanguageCode, PUBLISHED_LANGUAGES, SITE_URL } from "../.vitepress/site.ts";
import { INTERFACE_STYLESHEET, tokensStylesheet } from "../.vitepress/tokens.ts";

const SITE = fileURLToPath(new URL("../", import.meta.url));
const SCRIPT = fileURLToPath(import.meta.url);

/** Where the images go, and the record of their inputs. */
export const SHARE_FOLDER = join(SITE, "src/public/share");
export const TOUCH_ICON = join(SITE, "src/public/apple-touch-icon.png");
export const RECORD = join(SITE, ".vitepress/share.json");

const LOGO = join(REPOSITORY_ROOT, "docs/logo/pitrus-horizontal.svg");
const SLICE = join(REPOSITORY_ROOT, "docs/logo/pitrus.svg");

/** The restore screen of a language, or the English one where the interface does not speak it. */
function screenOf(code: LanguageCode): string {
  const own = join(SITE, `src/public/screens/restore-${code}-light.webp`);
  return existsSync(own) ? own : join(SITE, "src/public/screens/restore-en-light.webp");
}

/** The tokens of the interface as the site reads them: the light theme on :root. */
function tokens(): string {
  return tokensStylesheet(readFileSync(INTERFACE_STYLESHEET, "utf8"));
}

function hashOf(parts: (string | Buffer)[]): string {
  const hash = createHash("sha256");
  for (const part of parts) {
    hash.update(part);
    hash.update("\0");
  }
  return hash.digest("hex").slice(0, 16);
}

/** The published languages, in the order of the site. */
const published = LANGUAGES.filter((language) => PUBLISHED_LANGUAGES.includes(language.code));

/**
 * The hash of the inputs of each image, by the name of its file: a language's texts, the logo, its screen, the tokens
 * and this script for a share image; the slice of the logo, the tokens and this script for the touch icon.
 */
export function inputHashes(): Record<string, string> {
  const shared = [tokens(), readFileSync(SCRIPT)];
  const record: Record<string, string> = {};
  for (const { code } of published) {
    const hero = heroOf(code);
    record[`share/${code}.png`] = hashOf([
      hero.text,
      hero.tagline,
      readFileSync(LOGO),
      readFileSync(screenOf(code)),
      ...shared,
    ]);
  }
  record["apple-touch-icon.png"] = hashOf([readFileSync(SLICE), ...shared]);
  return record;
}

const escape = (text: string): string =>
  text.replace(/&/gu, "&amp;").replace(/</gu, "&lt;").replace(/>/gu, "&gt;").replace(/"/gu, "&quot;");

/** The address of a stylesheet of a font of the site, by file URL. */
const fontStylesheet = (module: string): string => pathToFileURL(fileURLToPath(import.meta.resolve(module))).href;

/** The page of a card: what the site's stylesheet would draw, with the interface's tokens, Geist and Geist Mono. */
function page(body: string, style: string): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<link rel="stylesheet" href="${fontStylesheet("@fontsource-variable/geist/wght.css")}">
<link rel="stylesheet" href="${fontStylesheet("@fontsource-variable/geist-mono/wght.css")}">
<style>
${tokens()}
html, body { margin: 0; background: var(--bg); }
body { font-family: var(--font); color: var(--text); -webkit-font-smoothing: antialiased; }
${style}
</style>
</head>
<body>${body}</body>
</html>`;
}

/**
 * A share card: the text on the left, on the ground of the theme; on the right, the restore screen of the language,
 * framed by a line and cut by the edges of the card: its form of the minute, from its corner to its shortcuts.
 */
function card(code: LanguageCode, hero: Hero): string {
  const language = LANGUAGES.find((candidate) => candidate.code === code)?.lang ?? "en";
  return page(
    `<main class="card" lang="${language}">
  <div class="side">
    <img class="logo" src="${pathToFileURL(LOGO).href}" alt="">
    <div class="words">
      <h1>${escape(hero.text)}</h1>
      <p>${escape(hero.tagline)}</p>
    </div>
    <p class="address">${escape(new URL(SITE_URL).host)}</p>
  </div>
  <div class="screen"><img src="${pathToFileURL(screenOf(code)).href}" alt=""></div>
</main>`,
    `
.card { position: relative; width: 1200px; height: 630px; overflow: hidden; background: var(--bg); }
.side { position: absolute; top: 64px; bottom: 56px; left: 72px; width: 500px; display: flex; flex-direction: column; }
.logo { display: block; height: 44px; width: auto; align-self: flex-start; }
.words { margin: auto 0; }
h1 { margin: 0; font-size: 46px; line-height: 54px; font-weight: 600; letter-spacing: -0.02em; text-wrap: balance; }
.words p { margin: 20px 0 0; color: var(--muted); font-size: 21px; line-height: 31px; text-wrap: pretty; }
.address { margin: 0; padding-top: 16px; border-top: 1px solid var(--line); color: var(--muted);
  font-family: var(--font-mono); font-size: 17px; line-height: 24px; }
.screen { position: absolute; top: 132px; left: 640px; width: 640px; height: 600px; overflow: hidden;
  border: 1px solid var(--line-strong); border-radius: var(--radius-lg); background: var(--bg); }
.screen img { position: absolute; top: -64px; left: -16px; width: 1048px; height: auto; }
`,
  );
}

/** The touch icon: the slice of the logo on the ground of the theme, with a margin; the system rounds its corners. */
function touchIcon(): string {
  return page(
    `<main class="icon"><img src="${pathToFileURL(SLICE).href}" alt=""></main>`,
    `
.icon { display: grid; place-items: center; width: 180px; height: 180px; background: var(--bg); }
.icon img { width: 136px; height: 136px; }
`,
  );
}

async function render(): Promise<void> {
  const { chromium } = await import("@playwright/test");
  const folder = mkdtempSync(join(tmpdir(), "pitrus-share-"));
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({ deviceScaleFactor: 1, colorScheme: "light" });
    const tab = await context.newPage();
    const shoot = async (html: string, file: string, width: number, height: number): Promise<void> => {
      const source = join(folder, "card.html");
      writeFileSync(source, html);
      await tab.setViewportSize({ width, height });
      await tab.goto(pathToFileURL(source).href);
      await tab.evaluate(async () => {
        await document.fonts.ready;
        await Promise.all([...document.images].map((image) => image.decode()));
      });
      await tab.screenshot({ path: file, type: "png", clip: { x: 0, y: 0, width, height } });
      console.log(`${file.slice(SITE.length)}: ${String(Math.round(statSync(file).size / 1024))} KiB`);
    };
    mkdirSync(SHARE_FOLDER, { recursive: true });
    for (const { code } of published) {
      await shoot(card(code, heroOf(code)), join(SHARE_FOLDER, `${code}.png`), 1200, 630);
    }
    await shoot(touchIcon(), TOUCH_ICON, 180, 180);
  } finally {
    await browser.close();
    rmSync(folder, { recursive: true, force: true });
  }
  writeFileSync(RECORD, `${JSON.stringify(inputHashes(), null, 2)}\n`);
  console.log(`${RECORD.slice(SITE.length)}: the inputs of each image, recorded.`);
}

if (process.argv[1] !== undefined && fileURLToPath(pathToFileURL(process.argv[1])) === SCRIPT) {
  await render();
}
