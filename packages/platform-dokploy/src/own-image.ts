// The compose file of Pitrus's own service, in which an update changes the image and nothing else (docs/adr/0058): the
// person may have added a network, a limit or a comment to it, and a file written again from a model would lose them.

/** The repository of an image: its name without its tag and its digest. */
export function imageRepository(image: string): string {
  const name = image.split("@", 1)[0] ?? "";
  // A colon before the last slash is a registry's port, never a tag.
  const colon = name.indexOf(":", name.lastIndexOf("/") + 1);
  return colon < 0 ? name : name.slice(0, colon);
}

/** An `image:` line: what comes before the reference, the reference, and what comes after it, its quotes included. */
const IMAGE_LINE = /^(\s*image:\s*(["']?))([^\s"'#]+)(\2\s*(?:#.*)?)$/u;

/**
 * The compose file with the image of a repository changed for another of the same repository. `undefined` unless exactly
 * one line names that repository: none when the file takes its image from a variable, or from a repository of the
 * person's own, and with two, nothing says which one is Pitrus.
 */
export function withImage(composeFile: string, image: string): string | undefined {
  const repository = imageRepository(image);
  let found = 0;
  const lines = composeFile.split("\n").map((line) => {
    const match = IMAGE_LINE.exec(line);
    if (match === null || imageRepository(match[3] ?? "") !== repository) return line;
    found += 1;
    return `${match[1] ?? ""}${image}${match[4] ?? ""}`;
  });
  return found === 1 ? lines.join("\n") : undefined;
}
