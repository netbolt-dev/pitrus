// Where a database is on the platform, as the screens say it (docs/adr/0055): what tells two databases of the same
// name apart. The place is what the platform shows, from the widest group to the narrowest; until Pitrus read it, the
// host name of the database in the platform's network stands in for it, since no other database has the same.

/** What the server knows of where a database is. */
export interface Placed {
  /** Empty until Pitrus read it on the platform, and in manual mode. */
  readonly place: readonly string[];
  readonly host: string | null;
}

/** The place of a database in words, or its host name while the place is unknown. */
export function placeText({ place, host }: Placed): string {
  return place.length > 0 ? place.join(" / ") : (host ?? "");
}

/** How the screens tell a database from the others: its place, and its name in a sentence. */
export interface ToldApart {
  readonly place: string;
  /** Its name, followed by its place when another database has the same name. */
  readonly label: string;
}

/**
 * Tells each database of a list from the others, by its identifier. Two databases of the same name in the same place
 * also show their host names. A database protected twice is one database: its host name and its place are the same.
 */
export function tellApart(
  databases: readonly (Placed & { readonly id: string; readonly name: string })[],
): ReadonlyMap<string, ToldApart> {
  return new Map(
    databases.map((database) => {
      const text = placeText(database);
      const named = databases.filter(
        (other) => other.name === database.name && (other.host !== database.host || placeText(other) !== text),
      );
      const together = named.some((other) => placeText(other) === text);
      const place = together ? `${text} (${database.host ?? ""})` : text;
      return [database.id, { place, label: named.length === 0 ? database.name : `${database.name} (${place})` }];
    }),
  );
}
