// The version of an agent, as the screens show it (docs/adr/0059): its image's tag.

/** The tag of an image: what follows the last colon after the last slash, else its digest, or its name. */
export function imageVersion(image: string): string {
  const [name = "", digest] = image.split("@");
  const last = name.slice(name.lastIndexOf("/") + 1);
  const colon = last.lastIndexOf(":");
  if (colon >= 0) return last.slice(colon + 1);
  return digest === undefined ? last : digest.slice(0, 19);
}
