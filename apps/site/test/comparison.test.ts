import { describe, expect, it } from "vitest";

import { TEXTS } from "../.vitepress/i18n/index.ts";
import { CELLS, GROUPS, nameParts, PRODUCT_NAMES, TOOLS } from "../.vitepress/theme/comparison.ts";

// The comparison names real tools: each cell needs its source, and each note the cell it qualifies.
describe("the comparison", () => {
  const cells = Object.entries(CELLS).flatMap(([row, tools]) =>
    TOOLS.map((tool) => ({ row, tool, cell: tools[tool] })),
  );

  it("lists each row in exactly one group", () => {
    const grouped = Object.values(GROUPS).flat();
    expect([...grouped].sort()).toEqual(Object.keys(CELLS).sort());
    expect(new Set(grouped).size).toBe(grouped.length);
  });

  it("gives every cell an official source, or a page of the site", () => {
    for (const { row, tool, cell } of cells) {
      expect(cell.source, `${row}.${tool}`).toMatch(/^(https:\/\/|\/)/u);
    }
  });

  it("explains every partial answer", () => {
    for (const { row, tool, cell } of cells) {
      if (cell.value === "partial") {
        expect(cell.note, `${row}.${tool}`).toBe(true);
      }
    }
  });

  it("has the notes of the cells that take one, and no other, in every language", () => {
    const expected = cells
      .filter(({ cell }) => cell.note === true)
      .map(({ row, tool }) => `${row}.${tool}`)
      .sort();
    for (const [language, texts] of Object.entries(TEXTS)) {
      expect(Object.keys(texts.comparison.notes).sort(), language).toEqual(expected);
    }
  });
});

// A word longer than its column breaks: the table sets each product's name apart, whole on its line.
describe("the names of the comparison", () => {
  it("are set apart from the words around them, in order, nothing lost", () => {
    expect(nameParts("Al minuto, PostgreSQL 15 a 19")).toEqual([
      { text: "Al minuto, ", name: false },
      { text: "PostgreSQL", name: true },
      { text: " 15 a 19", name: false },
    ]);
    expect(nameParts("Auf dem Barman-Server, mit WAL-G")).toEqual([
      { text: "Auf dem ", name: false },
      { text: "Barman", name: true },
      { text: "-Server, mit ", name: false },
      { text: "WAL-G", name: true },
    ]);
    expect(nameParts("Dokploy's own tab")).toEqual([
      { text: "Dokploy", name: true },
      { text: "'s own tab", name: false },
    ]);
  });

  it("leaves a name within a longer word alone", () => {
    expect(nameParts("PostgreSQLs and Pitrusx")).toEqual([{ text: "PostgreSQLs and Pitrusx", name: false }]);
  });

  it("sets apart every name the texts give, in every language", () => {
    for (const [language, texts] of Object.entries(TEXTS)) {
      const all = [...Object.values(texts.comparison.rows), ...Object.values(texts.comparison.notes)];
      const named = new Set(
        all.flatMap((text) =>
          nameParts(text)
            .filter((part) => part.name)
            .map((part) => part.text),
        ),
      );
      for (const name of ["PostgreSQL", "Dokploy", "TimescaleDB", "WarehousePG", "OpenPGP", "Nagios", "Barman"]) {
        expect(named.has(name), `${language}: ${name}`).toBe(true);
      }
      expect(
        [...named].every((name) => PRODUCT_NAMES.includes(name)),
        language,
      ).toBe(true);
    }
  });
});
