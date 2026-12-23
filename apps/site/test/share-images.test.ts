import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { inputHashes, RECORD, SHARE_FOLDER, TOUCH_ICON } from "../scripts/share-images.ts";
import { LANGUAGES, PUBLISHED_LANGUAGES } from "../.vitepress/site.ts";

const COMMAND = "pnpm --filter @pitrus/site share-images";

/** The width and height a PNG file declares in its header. */
function sizeOf(file: string): [number, number] {
  const bytes = readFileSync(file);
  return [bytes.readUInt32BE(16), bytes.readUInt32BE(20)];
}

// The share images and the touch icon are rendered by scripts/share-images.ts, never retouched: once a text of a home
// page's hero, the logo, a restore screen, the tokens of the interface or the script change, they are rendered again.
describe("the share images", () => {
  it("were rendered from the inputs as they are now", () => {
    const recorded: unknown = JSON.parse(readFileSync(RECORD, "utf8"));
    expect(recorded, `The share images are behind their inputs: run \`${COMMAND}\`, then commit the images.`).toEqual(
      inputHashes(),
    );
  });

  it("exist for each published language, at 1200 by 630 and under 200 KB, and the touch icon at 180 by 180", () => {
    for (const language of LANGUAGES.filter((candidate) => PUBLISHED_LANGUAGES.includes(candidate.code))) {
      const file = join(SHARE_FOLDER, `${language.code}.png`);
      expect(sizeOf(file), file).toEqual([1200, 630]);
      expect(statSync(file).size, file).toBeLessThan(200 * 1024);
    }
    expect(sizeOf(TOUCH_ICON)).toEqual([180, 180]);
  });
});
