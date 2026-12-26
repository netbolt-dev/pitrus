import { describe, expect, it } from "vitest";

import { en } from "./en.js";
import { es } from "./es.js";
import { fr } from "./fr.js";
import type { Messages } from "./messages.js";

// The type checker makes each language hold every key of en.ts, and no other (messages.ts). These tests check the
// values.

interface Tree {
  readonly [key: string]: string | Tree;
}

function leaves(tree: Tree, prefix = ""): [string, string][] {
  return Object.entries(tree).flatMap(([key, value]) =>
    typeof value === "string" ? [[`${prefix}${key}`, value] as [string, string]] : leaves(value, `${prefix}${key}.`),
  );
}

const placeholders = (text: string) => [...text.matchAll(/\{(\w+)\}/gu)].map((match) => match[1]).sort();

/**
 * The texts that are the same in every language, on purpose: the name of the tool, the names of the languages in
 * their own language, and the formats of an alert channel, which are names of products and of a format.
 */
const SAME_EVERYWHERE = [
  "app.name",
  "language.en",
  "language.fr",
  "language.es",
  "settings.formatDiscord",
  "settings.formatSlack",
  "settings.formatJson",
  // The name of the simple level, the same word in the three languages (docs/glossary.md, key opening).
  "keyOpening.simple",
  // Only a format: two minutes and the arrow between them, as the boards write a range.
  "settings.retentionConfirmRange",
];

/**
 * The texts that are only values around a format these languages write as English does: a time in UTC, the keys of
 * the keyboard, a version after its engine, a colon without a space before it, and the units of a size.
 */
const FORMATS = [
  "kit.utc",
  "kit.exactTime",
  "procedure.targetUtc",
  "kit.ctrlKey",
  "kit.escapeKey",
  "databases.engineVersion",
  "monitoring.alertOn",
  "kit.labelValue",
  "kit.timeFormat",
  "switchover.removedObject",
  "monitoring.sizes.bytes",
  "monitoring.sizes.kibibytes",
  "monitoring.sizes.mebibytes",
  "monitoring.sizes.gibibytes",
  "monitoring.sizes.tebibytes",
];

interface Translation {
  readonly name: string;
  readonly texts: Messages;
  /**
   * The keys whose text is the English one, on purpose, besides SAME_EVERYWHERE: the words the language keeps as they
   * are (docs/glossary.md, "Words each language keeps"), and the texts that are only a value or a format.
   */
  readonly kept: readonly string[];
  /** The name of the keys of the chains in that language, from the glossary (chain key). */
  readonly chainKey: RegExp;
}

const TRANSLATIONS: readonly Translation[] = [
  {
    name: "French",
    texts: fr,
    kept: [
      // The image of a database, the same word (docs/glossary.md).
      "databases.image",
      // The format of a time, written as in English.
      "kit.timeFormat",
      // Passkey, which French keeps (docs/glossary.md).
      "account.passkeysTitle",
      "databases.actions",
      "protect.image",
      "instruction.valueArguments",
      "instruction.valueDescription",
      "instruction.valueDockerImage",
      "manual.port",
      // Agent is the same word in both languages (docs/glossary.md), and the title of an agent is its word and its
      // identifier.
      "monitoring.agent",
      "administrators.toAgents",
      // Actions, the same word in both languages: the column of the actions of each administrator, read only.
      "administrators.actions",
      // The same word, or a format of the values, in both languages.
      "kit.minutes",
      "kit.reka.dateFieldMinute",
      "kit.utc",
      "procedure.targetUtc",
      "procedure.summaryTable",
      "procedure.summaryCount",
      "kit.exactTime",
      "kit.ctrlKey",
      "kit.reka.toastLabel",
      "kit.reka.toastViewportLabel",
      // Agent is the same word in French (docs/glossary.md); an engine and its version are values.
      "nav.agents",
      // The same word in both languages.
      "nav.menu",
      "agents.title",
      "agents.version",
      "audit.action",
      "audit.count",
      "audit.countOne",
      "databases.engineVersion",
      // Words of the storage and of the places of a chain that French takes as they are (docs/glossary.md).
      "retention.versioning",
      "retention.placeBasis",
      "retention.placeSegment",
      // The name of the strict level, the same word in French (docs/glossary.md, key opening).
      "keyOpening.strict",
      // The same words in French: a passkey, and the protection it gives.
      "visit.account.passkey",
      "visit.account.protection",
    ],
    chainKey: /clés? de chaîne/iu,
  },
  {
    name: "Spanish",
    texts: es,
    kept: [
      // The original database, the same word.
      "databases.original",
      ...FORMATS,
      // The same words in Spanish: the original database, and the plural of base (docs/glossary.md).
      "procedure.original",
      "retention.placeBasis",
    ],
    chainKey: /claves? de cadena/iu,
  },
];

const english = new Map(leaves(en));

/**
 * The notions of Dokploy (docs/glossary.md), in every language: the words of the screens stay neutral, and name them
 * under the platform's own key only.
 */
const PLATFORM_WORDS = new RegExp(
  [
    "dokploy|compose|app name|project|volume helper|\\bmembers?\\b",
    "nom de l'application|projet|assistant de volume|création du volume|\\bmembres?\\b",
    "nombre de la aplicación|proyecto|asistente de volumen|creación del volumen|\\bmiembros?\\b",
  ].join("|"),
  "iu",
);

/** The key of a chain is never a key "of the backups": the master key seals every chain key (docs/glossary.md). */
const MISNAMED_CHAIN_KEYS = /keys? of the backups(?! of the tool)|clés? des sauvegardes(?! de l'outil)/iu;

describe("the English texts", () => {
  it("are never empty", () => {
    for (const [key, text] of english) {
      expect(text.trim(), key).not.toBe("");
    }
  });

  it("name the notions of a platform under its own key only", () => {
    const outside = [...english].filter(([key, text]) => !key.startsWith("platform.") && PLATFORM_WORDS.test(text));
    expect(outside.map(([key]) => key)).toEqual([]);
  });

  it("name the keys of the chains as the glossary does", () => {
    expect([...english].filter(([, text]) => MISNAMED_CHAIN_KEYS.test(text)).map(([key]) => key)).toEqual([]);
    for (const key of ["procedure.chainKeys", "errors.chain_keys_needed", "errors.wrong_chain_key"]) {
      expect(english.get(key), key).toMatch(/chain keys?/iu);
    }
  });

  it("use no character that vue-i18n reads as syntax, but the braces of a value", () => {
    for (const [key, text] of english) {
      expect(text.replace(/\{\w+\}/gu, ""), key).not.toMatch(/[{}@$|]/u);
    }
  });
});

describe.each(TRANSLATIONS)("the $name texts", ({ texts, kept, chainKey }) => {
  const translated = new Map(leaves(texts));

  it("have the same keys as the English ones", () => {
    expect([...translated.keys()].sort()).toEqual([...english.keys()].sort());
  });

  it("are translated: a text copied from English is a text without a translation", () => {
    const same = [...english].filter(([key, text]) => translated.get(key) === text).map(([key]) => key);
    expect(same.sort()).toEqual([...SAME_EVERYWHERE, ...kept].sort());
  });

  it("are never empty", () => {
    for (const [key, text] of translated) {
      expect(text.trim(), key).not.toBe("");
    }
  });

  it("use the same values as the English ones", () => {
    for (const [key, text] of english) {
      expect(placeholders(translated.get(key) ?? ""), key).toEqual(placeholders(text));
    }
  });

  it("name the notions of a platform under its own key only: the words of the screens stay neutral", () => {
    const outside = [...translated].filter(([key, text]) => !key.startsWith("platform.") && PLATFORM_WORDS.test(text));
    expect(outside.map(([key]) => key)).toEqual([]);
  });

  it("name the keys of the chains as the glossary does", () => {
    expect([...translated].filter(([, text]) => MISNAMED_CHAIN_KEYS.test(text)).map(([key]) => key)).toEqual([]);
    for (const key of ["procedure.chainKeys", "errors.chain_keys_needed", "errors.wrong_chain_key"]) {
      expect(translated.get(key), key).toMatch(chainKey);
    }
  });

  it("give a word to type that can be typed: the screen compares it with what is typed, in lower case", () => {
    const word = translated.get("account.resetWord") ?? "";
    expect(word).toMatch(/^\p{Ll}+$/u);
  });

  it("use no character that vue-i18n reads as syntax, but the braces of a value", () => {
    for (const [key, text] of translated) {
      expect(text.replace(/\{\w+\}/gu, ""), key).not.toMatch(/[{}@$|]/u);
    }
  });
});
