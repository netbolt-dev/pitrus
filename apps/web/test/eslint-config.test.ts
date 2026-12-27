import { fileURLToPath } from "node:url";

import { ESLint, type Linter } from "eslint";
import tseslint from "typescript-eslint";
import { describe, expect, it, vi } from "vitest";

// The guards of eslint.config.js at the root of the repository, run on code written here: the imports that the
// dependency rules cannot follow, the fixed waits of the tests, the texts written in a template, and the global names
// refused in the core. The type-aware rules are left out, since these snippets belong to no tsconfig.

const root = fileURLToPath(new URL("../../..", import.meta.url));

// Each test lints with the configuration of the whole repository, which takes seconds, and more on a busy machine
// (pnpm check runs every package at once): the default of 5 s is too short for it.
vi.setConfig({ testTimeout: 60_000 });

async function lint(filePath: string, code: string, later: Linter.Config[] = []): Promise<Linter.LintMessage[]> {
  const eslint = new ESLint({ cwd: root, overrideConfig: [tseslint.configs.disableTypeChecked, ...later] });
  const [result] = await eslint.lintText(code, { filePath: `${root}/${filePath}` });
  return result?.messages ?? [];
}

function rules(messages: Linter.LintMessage[]): (string | null)[] {
  return messages.map((message) => message.ruleId);
}

const SCRIPT = [
  'import { createRequire } from "node:module";',
  'import * as module from "node:module";',
  "export const name = String(Date.now());",
  "export const loaded = import(name);",
  "export const required = module.createRequire(name);",
].join("\n");

// The same three forms in a CommonJS module, where import statements do not parse.
const COMMONJS = [
  'const { createRequire } = require("node:module");',
  'const module = require("node:module");',
  "const name = String(Date.now());",
  "exports.loaded = import(name);",
  "exports.required = module.createRequire(name);",
].join("\n");

const FILES: Record<string, string> = {
  "apps/server/src/fixture.js": SCRIPT,
  "apps/server/src/fixture.mjs": SCRIPT,
  "apps/server/src/fixture.cjs": COMMONJS,
  "apps/web/src/fixture.jsx": SCRIPT,
  "apps/server/src/fixture.ts": SCRIPT,
  "apps/server/src/fixture.mts": SCRIPT,
  "apps/server/src/fixture.cts": SCRIPT,
  "apps/web/src/fixture.tsx": SCRIPT,
  "apps/web/src/FixtureView.vue": `<script setup lang="ts">\n${SCRIPT}\n</script>\n\n<template>\n  <p />\n</template>\n`,
};

describe("the ban of imports the dependency rules cannot follow", () => {
  for (const [file, code] of Object.entries(FILES)) {
    it(`holds in ${file.split(".").at(-1) ?? ""} files`, async () => {
      const found = rules(await lint(file, code)).filter((rule) => rule === "local/no-unfollowable-imports");
      expect(found).toHaveLength(3);
    });
  }

  it("holds when a later block sets its own no-restricted-syntax, or turns it off", async () => {
    for (const later of [
      { rules: { "no-restricted-syntax": ["error", "WithStatement"] } },
      { rules: { "no-restricted-syntax": "off" } },
    ] satisfies Linter.Config[]) {
      for (const [file, code] of Object.entries(FILES)) {
        const found = rules(await lint(file, code, [later])).filter((rule) => rule === "local/no-unfollowable-imports");
        expect(found, file).toHaveLength(3);
      }
    }
  });

  it("lets a string literal through", async () => {
    expect(rules(await lint("apps/web/src/fixture.ts", 'export const loaded = import("vue");'))).toEqual([]);
  });
});

describe("the texts of the screens", () => {
  const component = (template: string, script = "") =>
    `<script setup lang="ts">\n${script}\n</script>\n\n<template>\n  ${template}\n</template>\n`;

  it("refuses a text written in a template", async () => {
    expect(rules(await lint("apps/web/src/FixtureView.vue", component("<p>Sign in</p>")))).toContain(
      "vue/no-bare-strings-in-template",
    );
    expect(rules(await lint("apps/web/src/FixtureView.vue", component('<nav aria-label="Main menu" />')))).toContain(
      "vue/no-bare-strings-in-template",
    );
  });

  it("refuses a string in an interpolation or bound to an attribute people read", async () => {
    for (const template of [
      '<p>{{ "Hello" }}</p>',
      "<p>{{ `Hello` }}</p>",
      '<p>{{ ready ? "Ready" : t("app.loading") }}</p>',
      "<nav :aria-label=\"'Main menu'\" />",
      '<img :alt="`Logo`" src="" />',
      "<input :placeholder=\"'Name'\" />",
      "<abbr :title=\"'Point in time'\" />",
    ]) {
      const script = "const ready = true;\nconst t = (key: string) => key;";
      expect(rules(await lint("apps/web/src/FixtureView.vue", component(template, script))), template).toContain(
        "vue/no-restricted-syntax",
      );
    }
  });

  it("lets through the key given to t, and bindings that are not text", async () => {
    const script = [
      'import { useTexts } from "./i18n/index.js";',
      "const { t } = useTexts();",
      'const name = "en";',
    ].join("\n");
    for (const template of [
      '<p>{{ t("signIn.title") }}</p>',
      "<p>{{ t(`language.${name}`) }}</p>",
      "<nav :aria-label=\"t('nav.label')\" />",
      "<RouterLink :to=\"{ name: 'overview' }\" />",
      "<p v-if=\"name === 'fr'\" :class=\"'muted'\" />",
    ]) {
      const found = rules(await lint("apps/web/src/FixtureView.vue", component(template, script)));
      expect(
        found.filter((rule) => rule === "vue/no-restricted-syntax" || rule === "vue/no-bare-strings-in-template"),
        template,
      ).toEqual([]);
    }
  });

  it("refuses $t, and vue-i18n outside src/i18n: texts go through the typed useTexts", async () => {
    expect(rules(await lint("apps/web/src/FixtureView.vue", component('<p>{{ $t("signIn.title") }}</p>')))).toContain(
      "vue/no-restricted-syntax",
    );
    expect(
      rules(await lint("apps/web/src/FixtureView.vue", component("<p />", 'import { useI18n } from "vue-i18n";'))),
    ).toContain("no-restricted-imports");
  });

  it("accepts a text from the translations", async () => {
    const script = 'import { useTexts } from "./i18n/index.js";\nconst { t } = useTexts();';
    expect(
      rules(await lint("apps/web/src/FixtureView.vue", component('<p>{{ t("signIn.title") }}</p>', script))),
    ).toEqual([]);
  });
});

describe("the kit of the interface", () => {
  const component = (template: string, script = "") =>
    `<script setup lang="ts">\n${script}\n</script>\n\n<template>\n  ${template}\n</template>\n`;
  const restricted = (messages: Linter.LintMessage[]) =>
    rules(messages).filter((rule) => rule === "vue/no-restricted-html-elements");

  it("refuses a native control written in a screen", async () => {
    for (const element of [
      "button",
      "datalist",
      "details",
      "dialog",
      "fieldset",
      "input",
      "label",
      "meter",
      "optgroup",
      "option",
      "progress",
      "select",
      "summary",
      "table",
      "textarea",
    ]) {
      const template = `<${element} />`;
      const found = restricted(await lint("apps/web/src/views/FixtureView.vue", component(template)));
      expect(found, template).toEqual(["vue/no-restricted-html-elements"]);
    }
  });

  it("lets the kit write native controls, and screens use the kit", async () => {
    expect(restricted(await lint("apps/web/src/kit/UiFixture.vue", component('<button type="button" />')))).toEqual([]);
    const script = 'import { UiButton } from "../kit/index.js";';
    expect(restricted(await lint("apps/web/src/views/FixtureView.vue", component("<UiButton />", script)))).toEqual([]);
  });

  const imports = (messages: Linter.LintMessage[]) =>
    rules(messages).filter((rule) => rule === "no-restricted-imports");

  it("refuses Reka UI outside the kit, in components and in scripts of any kind", async () => {
    const code = 'import { DialogRoot } from "reka-ui";\nexport const used = DialogRoot;';
    expect(imports(await lint("apps/web/src/views/FixtureView.vue", component("<p />", code)))).toHaveLength(1);
    for (const file of ["fixture.js", "fixture.ts", "fixture.tsx", "fixture.mjs", "views/fixture.jsx"]) {
      expect(imports(await lint(`apps/web/src/${file}`, code)), file).toHaveLength(1);
    }
    expect(imports(await lint("apps/web/src/i18n/index.ts", code))).toHaveLength(1);
    expect(imports(await lint("apps/web/src/kit/UiFixture.vue", component("<p />", code)))).toEqual([]);
    expect(imports(await lint("apps/web/src/kit/fixture.ts", code))).toEqual([]);
  });

  it("refuses every other entry point of Reka UI, in the kit too", async () => {
    for (const code of [
      'import { Dialog } from "reka-ui/namespaced";',
      'import { DialogRoot } from "reka-ui/vapor";',
      'import { useId } from "reka-ui/internal";',
      'import { createMonth } from "reka-ui/date";',
    ]) {
      expect(imports(await lint("apps/web/src/views/FixtureView.vue", component("<p />", code))), code).toHaveLength(1);
      expect(imports(await lint("apps/web/src/kit/UiFixture.vue", component("<p />", code))), code).toHaveLength(1);
      expect(imports(await lint("apps/web/src/kit/fixture.js", code)), code).toHaveLength(1);
    }
  });

  it("refuses Reka UI loaded by import(), outside the kit and in it", async () => {
    for (const code of ['export const reka = import("reka-ui");', 'export const date = import("reka-ui/date");']) {
      for (const file of ["views/FixtureView.vue", "kit/UiFixture.vue"]) {
        expect(rules(await lint(`apps/web/src/${file}`, component("<p />", code))), `${file}: ${code}`).toContain(
          "local/no-dynamic-reka-ui",
        );
      }
      for (const file of ["fixture.ts", "kit/fixture.js", "i18n/index.ts"]) {
        expect(rules(await lint(`apps/web/src/${file}`, code)), `${file}: ${code}`).toContain(
          "local/no-dynamic-reka-ui",
        );
      }
    }
    expect(rules(await lint("apps/web/src/fixture.ts", 'export const vue = import("vue");'))).not.toContain(
      "local/no-dynamic-reka-ui",
    );
  });

  it("refuses inside the kit the parts of Reka UI that write a <style> element", async () => {
    for (const part of [
      "SelectViewport",
      "ComboboxViewport",
      "AutocompleteViewport",
      "Viewport",
      "ScrollAreaVirtualizer",
    ]) {
      const code = `import { ${part} } from "reka-ui";`;
      expect(imports(await lint("apps/web/src/kit/UiFixture.vue", component("<p />", code))), part).toHaveLength(1);
    }
  });

  it("still refuses vue-i18n inside the kit", async () => {
    const script = 'import { useI18n } from "vue-i18n";';
    expect(rules(await lint("apps/web/src/kit/UiFixture.vue", component("<p />", script)))).toContain(
      "no-restricted-imports",
    );
  });
});

describe("the core", () => {
  it("still refuses the globals of browsers alone", async () => {
    expect(rules(await lint("packages/core/src/fixture.ts", "export const here = window.location.href;"))).toContain(
      "no-restricted-globals",
    );
  });
});

describe("the ban of the fixed waits in the tests", () => {
  const waits = async (file: string, code: string): Promise<number> =>
    rules(await lint(file, code)).filter((rule) => rule === "local/no-fixed-wait").length;

  it("refuses a wait for a fixed time, whatever its form", async () => {
    for (const code of [
      "await new Promise((resolve) => setTimeout(resolve, 500));",
      "await new Promise((resolve) => { setTimeout(resolve, 500); });",
      "await sleep(500);",
      "await page.waitForTimeout(500);",
    ]) {
      expect(await waits("apps/server/src/fixture.test.ts", code), code).toBe(1);
      expect(await waits("apps/web/e2e/fixture.spec.ts", code), code).toBe(1);
      expect(await waits("packages/core/test/suite.ts", code), code).toBe(1);
    }
  });

  it("lets through a loop on a condition, a helper that takes its delay, a time limit, and the code of a program", async () => {
    for (const code of [
      "while (!ready()) await sleep(5);",
      "while (!ready()) await new Promise((resolve) => setTimeout(resolve, 5));",
      "const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));",
      "test.setTimeout(90_000);",
      "setTimeout(() => { answer(); }, 20);",
    ]) {
      expect(await waits("apps/server/src/fixture.test.ts", code), code).toBe(0);
    }
    expect(await waits("apps/server/src/fixture.ts", "await sleep(500);")).toBe(0);
  });
});
