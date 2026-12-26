import { describe, expect, it } from "vitest";

import { imageRepository, withImage } from "./own-image.js";

const DIGEST = `sha256:${"a".repeat(64)}`;

describe("the repository of an image", () => {
  it.each([
    ["ghcr.io/pitrus/server:1.2.0", "ghcr.io/pitrus/server"],
    [`ghcr.io/pitrus/server:1.2.0@${DIGEST}`, "ghcr.io/pitrus/server"],
    [`ghcr.io/pitrus/server@${DIGEST}`, "ghcr.io/pitrus/server"],
    ["registry.example:5000/pitrus/server", "registry.example:5000/pitrus/server"],
    ["registry.example:5000/pitrus/server:1.2.0", "registry.example:5000/pitrus/server"],
    ["postgres:18", "postgres"],
  ])("of %s is %s", (image, repository) => {
    expect(imageRepository(image)).toBe(repository);
  });
});

describe("the image of a compose file", () => {
  const NEWER = `ghcr.io/pitrus/server:1.3.0@${DIGEST}`;

  it.each([
    ["plain", "    image: ghcr.io/pitrus/server:1.2.0", `    image: ${NEWER}`],
    ["quoted", '    image: "ghcr.io/pitrus/server:1.2.0"', `    image: "${NEWER}"`],
    ["commented", "    image: 'ghcr.io/pitrus/server:1.2' # mine", `    image: '${NEWER}' # mine`],
    ["without a tag", "    image: ghcr.io/pitrus/server", `    image: ${NEWER}`],
    ["with Windows line ends", "    image: ghcr.io/pitrus/server:1.2.0\r", `    image: ${NEWER}\r`],
  ])("changes alone, %s", (_how, line, changed) => {
    const around = (image: string) => `services:\n  pitrus:\n${image}\n    # image: ghcr.io/pitrus/server:0.1.0\n`;
    expect(withImage(around(line), NEWER)).toBe(around(changed));
  });

  it("leaves the other services' images", () => {
    const file = (image: string) => `services:\n  a:\n    image: ${image}\n  b:\n    image: postgres:18\n`;
    expect(withImage(file("ghcr.io/pitrus/server:1.2.0"), NEWER)).toBe(file(NEWER));
  });

  it.each([
    ["none is of that repository", "    image: ghcr.io/pitrus/server-fork:1.2.0"],
    ["a variable gives it", "    image: ${IMAGE}"],
    ["two are", "    image: ghcr.io/pitrus/server:1.2.0\n  b:\n    image: ghcr.io/pitrus/server:1.1.0"],
  ])("is not changed when %s", (_why, lines) => {
    expect(withImage(`services:\n  a:\n${lines}\n`, NEWER)).toBeUndefined();
  });
});
