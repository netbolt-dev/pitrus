import type { en } from "./en.js";

/** The shape of the English texts, with any text in place of each one: what every other language provides. */
export type Translation<T> = { readonly [K in keyof T]: T[K] extends string ? string : Translation<T[K]> };

export type Messages = Translation<typeof en>;

/** The key of every text of a tree of texts, such as "signIn.title". */
export type Keys<T, Prefix extends string = ""> = {
  [K in keyof T & string]: T[K] extends string ? `${Prefix}${K}` : Keys<T[K], `${Prefix}${K}.`>;
}[keyof T & string];

export type MessageKey = Keys<typeof en>;
