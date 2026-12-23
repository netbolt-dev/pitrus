import { describe, expect, it } from "vitest";

import { chooseLocale, localeOf } from "./locales.js";

describe("the choice of the language", () => {
  it("keeps the language chosen on this device", () => {
    expect(chooseLocale("es", ["fr-FR", "en"])).toBe("es");
    expect(chooseLocale("fr", ["en"])).toBe("fr");
  });

  it("takes the first language of the browser that the interface speaks", () => {
    expect(chooseLocale(null, ["ja-JP", "es-MX", "fr"])).toBe("es");
    expect(chooseLocale(null, ["de-AT", "fr-CA"])).toBe("fr");
    expect(chooseLocale("klingon", ["FR-ca"])).toBe("fr");
  });

  it("leaves a language it no longer speaks, chosen on this device, for the browser's", () => {
    expect(chooseLocale("de", ["fr-FR", "en"])).toBe("fr");
    expect(chooseLocale("pt-BR", ["pt-BR", "es"])).toBe("es");
  });

  it("reads a tag of the browser by its primary subtag", () => {
    expect(localeOf("es-MX")).toBe("es");
    expect(localeOf("FR-ca")).toBe("fr");
    expect(localeOf("pt-BR")).toBeUndefined();
  });

  it("falls back to English", () => {
    expect(chooseLocale(null, ["ja-JP", "zh"])).toBe("en");
    expect(chooseLocale(null, ["de-DE", "pt-BR"])).toBe("en");
    expect(chooseLocale(null, [])).toBe("en");
  });
});
