// The slides of the restore's carousel on the home page (RestoreCarousel.vue): one per step of the four, each the
// screen of the interface as it shows at that step, taken by `pnpm screenshots`. Nothing in it is sped up: it shows
// each step as it is, and says how long the restore itself really takes.
import type { ScreenName } from "../site.ts";

/**
 * The part of a slide's picture that matters, in the CSS pixels of the picture (1048 by 740, `.vitepress/screens.json`):
 * from `x` and `y`, `width` wide and five fourths of it high. On a narrow screen the slide shows that part alone, large
 * enough to read, where the whole screen would be drawn at a third of its size. Its top and bottom fall between blocks
 * of the screen; where its sides cannot help cutting through text, as around a dialog wider than high, `fade` fades
 * them out, so that the cut reads as a crop.
 */
export interface Focus {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly fade?: boolean;
}

export interface Slide {
  readonly screen: ScreenName;
  /** Whether the slide says how long a restore really takes, under its picture. */
  readonly realTime: boolean;
  readonly focus: Focus;
}

/**
 * One per step, in order: the minute chosen, the day lit in the calendar; the restored database, beside its steps; the
 * check before a copy back, what it found; and the copy back confirmed, its dialog with the original's name typed.
 */
export const SLIDES: readonly Slide[] = [
  // The calendar alone, 16 px of its panel on either side: the line that ends the panel, at 397, stays outside.
  { screen: "restore", realTime: false, focus: { x: 40, y: 160, width: 352 } },
  { screen: "restored", realTime: true, focus: { x: 583, y: 12, width: 430 } },
  // What the check found, its card whole in every language: from 154 to 729 at most, between the line that ends the
  // panel of the steps, at 564, and the picture's right side.
  { screen: "check", realTime: false, focus: { x: 566, y: 148, width: 470 } },
  { screen: "confirm", realTime: false, focus: { x: 184, y: 16, width: 448, fade: true } },
];

/** The height of a focus over its width: the box of a slide on a narrow screen. */
export const FOCUS_RATIO = 5 / 4;

/**
 * How long a slide stays before the next, in milliseconds, while the carousel turns on its own: the time to read a
 * step's title and note, about twenty words, at three words a second.
 */
export const INTERVAL = 7000;

/** The slide `offset` slides away from `index`, the last followed by the first. */
export function slideAfter(index: number, offset: number): number {
  return (((index + offset) % SLIDES.length) + SLIDES.length) % SLIDES.length;
}
