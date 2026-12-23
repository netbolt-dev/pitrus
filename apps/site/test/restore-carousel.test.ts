import { existsSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { TEXTS } from "../.vitepress/i18n/index.ts";
import SIZES from "../.vitepress/screens.json";
import { SCREEN_LANGUAGES, SCREENS } from "../.vitepress/site.ts";
import { FOCUS_RATIO, INTERVAL, slideAfter, SLIDES } from "../.vitepress/theme/restore-carousel.ts";

const SCREENS_DIR = fileURLToPath(new URL("../src/public/screens", import.meta.url));

// The restore's carousel on the home page: one slide per step, each a real screen taken by `pnpm screenshots`, which
// must be there in each language and theme, named for whoever cannot see it.
describe("the restore's carousel", () => {
  it("has one slide per step of the four, each its own screen", () => {
    for (const texts of Object.values(TEXTS)) {
      expect(SLIDES).toHaveLength(texts.restoreSteps.steps.length);
    }
    expect(new Set(SLIDES.map((slide) => slide.screen)).size).toBe(SLIDES.length);
  });

  it("has each slide's picture in each language the interface speaks, in both themes", () => {
    const missing = SLIDES.flatMap((slide) =>
      SCREEN_LANGUAGES.flatMap((language) =>
        ["light", "dark"].map((theme) => `${slide.screen}-${language}-${theme}.webp`),
      ),
    ).filter((file) => !existsSync(`${SCREENS_DIR}/${file}`));
    expect(missing).toEqual([]);
  });

  it("gives every slide one size, so that none leaves its box half empty", () => {
    const sizes: Record<string, { width: number; height: number } | undefined> = SIZES;
    const shapes = SLIDES.map((slide) => JSON.stringify(sizes[slide.screen]));
    expect(sizes[SLIDES[0]?.screen ?? "restore"]).toBeDefined();
    expect(new Set(shapes).size).toBe(1);
  });

  it("names each slide for whoever cannot see it, and its controls, in each language", () => {
    for (const [language, texts] of Object.entries(TEXTS)) {
      for (const slide of SLIDES) {
        expect(texts.screens[slide.screen].length, `${language}: ${slide.screen}`).toBeGreaterThan(20);
      }
      for (const [name, text] of Object.entries(texts.carousel)) {
        expect(text.length, `${language}: ${name}`).toBeGreaterThan(0);
      }
    }
  });

  it("says how long a restore really takes, on the slide of the restore itself", () => {
    expect(SLIDES.filter((slide) => slide.realTime).map((slide) => slide.screen)).toEqual(["restored"]);
  });

  it("keeps in the repository only the screens the site shows", () => {
    const shown = new Set<string>(SCREENS);
    const unused = readdirSync(SCREENS_DIR).filter((file) => !shown.has(file.split("-")[0] ?? ""));
    expect(unused).toEqual([]);
  });

  it("shows on a narrow screen a part of each slide that lies within its picture, and reads at its size", () => {
    const sizes: Record<string, { width: number; height: number } | undefined> = SIZES;
    for (const slide of SLIDES) {
      const size = sizes[slide.screen];
      expect(size, slide.screen).toBeDefined();
      const { x, y, width } = slide.focus;
      expect(x, slide.screen).toBeGreaterThanOrEqual(0);
      expect(y, slide.screen).toBeGreaterThanOrEqual(0);
      expect(x + width, slide.screen).toBeLessThanOrEqual(size?.width ?? 0);
      expect(y + width * FOCUS_RATIO, slide.screen).toBeLessThanOrEqual(size?.height ?? 0);
      // On a phone of 375 px, about 340 px wide: the text of the screen drawn at three quarters of its size or more.
      expect(width, slide.screen).toBeLessThanOrEqual(480);
    }
  });

  it("shows each step seven seconds, the last slide followed by the first", () => {
    expect(INTERVAL).toBe(7000);
    expect(slideAfter(0, 1)).toBe(1);
    expect(slideAfter(SLIDES.length - 1, 1)).toBe(0);
    expect(slideAfter(0, -1)).toBe(SLIDES.length - 1);
    expect(slideAfter(2, 0)).toBe(2);
  });
});
