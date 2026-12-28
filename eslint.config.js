// ESLint for the code of every package: the strict type-aware rules of typescript-eslint for the TypeScript, the
// rules of eslint-plugin-vue for the components of the web interface, and for every module, the ban of the imports
// that no static tool can follow.
// Each package runs `eslint .` from its own folder; formatting is left to Prettier. The type-aware rules
// need every linted file in a tsconfig.json: a package's own takes src/ and the configuration files at
// its root (*.config.ts), which its tsconfig.build.json leaves out of the build. The web interface keeps what runs
// in Node.js (configuration files, end-to-end tests) in its tsconfig.node.json.
import js from "@eslint/js";
import pluginVue from "eslint-plugin-vue";
import { defineConfig, globalIgnores } from "eslint/config";
import tseslint from "typescript-eslint";

// The imports and elements of the web interface that only its kit (apps/web/src/kit) may use.
const VUE_I18N = { name: "vue-i18n", message: "Use useTexts from src/i18n, whose keys the type checker knows." };
const KIT_ONLY = "Use the components of src/kit, which build on Reka UI (docs/adr/0025).";
const STYLE_ELEMENT =
  "This part of Reka UI writes a <style> element, which the content security policy blocks (docs/adr/0025).";
// What renders a <style> element (Viewport, and the viewports of Select, Combobox and ScrollArea, with their aliases),
// and what builds on them.
const REKA_STYLE_ELEMENTS = [
  "AutocompleteViewport",
  "AutocompleteVirtualizer",
  "ComboboxViewport",
  "ComboboxVirtualizer",
  "ListboxVirtualizer",
  "ScrollAreaCorner",
  "ScrollAreaRoot",
  "ScrollAreaScrollbar",
  "ScrollAreaScrollbarGlimpse",
  "ScrollAreaThumb",
  "ScrollAreaViewport",
  "ScrollAreaVirtualizer",
  "SelectScrollDownButton",
  "SelectScrollUpButton",
  "SelectViewport",
  "SplitterGroup",
  "SplitterPanel",
  "SplitterResizeHandle",
  "TreeVirtualizer",
  "Viewport",
];
// Reka UI's other entry points (namespaced, vapor, internal, date…) hold the same parts under other names: only the kit
// imports Reka UI, and only from its main entry.
const REKA_SUBPATHS = {
  group: ["reka-ui/*"],
  message: "Import Reka UI from its main entry, in the kit only (docs/adr/0025).",
};
const WEB_FILES = "apps/web/src/**/*.{js,mjs,cjs,jsx,ts,mts,cts,tsx,vue}";
const NATIVE_CONTROLS = [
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
];

// An exception to a rule is an eslint-disable comment that gives its reason after "--".
const local = {
  rules: {
    "disable-with-reason": {
      meta: {
        type: "problem",
        docs: { description: 'Every eslint-disable comment gives its reason after "--".' },
        messages: { reason: 'Give the reason for this exception after "--".' },
        schema: [],
      },
      create(context) {
        return {
          Program() {
            for (const comment of context.sourceCode.getAllComments()) {
              if (/^\s*eslint-disable/u.test(comment.value) && !/\s-{2,}\s+\S/u.test(comment.value)) {
                context.report({ loc: comment.loc, messageId: "reason" });
              }
            }
          },
        };
      },
    },
  },
};

// no-restricted-imports sees import statements only: Reka UI loaded by import() would escape the kit, or, inside it,
// the ban of the parts that write a <style> element. Reka UI is imported statically, in the kit only.
local.rules["no-dynamic-reka-ui"] = {
  meta: {
    type: "problem",
    docs: { description: "Reka UI is never loaded by import()." },
    messages: { dynamicReka: "Import Reka UI statically, in src/kit only (docs/adr/0025): not through import()." },
    schema: [],
  },
  create(context) {
    return {
      ImportExpression(node) {
        if (node.source.type === "Literal" && /^reka-ui(\/|$)/u.test(String(node.source.value))) {
          context.report({ node, messageId: "dynamicReka" });
        }
      },
    };
  },
};

// The dependency rules (.dependency-cruiser.js) follow static imports only: these forms load a module they cannot
// see. A rule of its own rather than entries of no-restricted-syntax, whose options a later block would replace
// without a word (apps/web/test/eslint-config.test.ts shows that it holds). An exception is an
// eslint-disable-next-line comment, with its reason.
const isCreateRequire = (node) =>
  (node?.type === "Identifier" && node.name === "createRequire") ||
  (node?.type === "Literal" && node.value === "createRequire");

local.rules["no-unfollowable-imports"] = {
  meta: {
    type: "problem",
    docs: { description: "Imports go through forms that the dependency rules can follow." },
    messages: {
      computedImport: "import() takes a string literal, which the dependency rules can follow.",
      createRequire: "createRequire loads modules that the dependency rules cannot see: use import.",
    },
    schema: [],
  },
  create(context) {
    return {
      ImportExpression(node) {
        if (node.source.type !== "Literal") {
          context.report({ node, messageId: "computedImport" });
        }
      },
      ImportSpecifier(node) {
        if (isCreateRequire(node.imported)) {
          context.report({ node, messageId: "createRequire" });
        }
      },
      MemberExpression(node) {
        if (isCreateRequire(node.property)) {
          context.report({ node, messageId: "createRequire" });
        }
      },
      Property(node) {
        if (node.parent.type === "ObjectPattern" && isCreateRequire(node.key)) {
          context.report({ node, messageId: "createRequire" });
        }
      },
    };
  },
};

// A test that waits for a fixed time passes on a quiet machine and fails on a busy one, or passes without proving
// anything when what it waits for comes later (docs/adr/0060). It waits for what it expects instead. A timer in a loop
// is let through: it spaces out the looks at a condition. So is the helper that takes its delay as a parameter: its
// calls are looked at. The waits written before the rule are counted in the eslint-suppressions.json of each package.
const TEST_FILES = [
  "**/*.{test,spec}.{js,mjs,ts,mts}",
  "{apps,packages}/*/test/**/*.{js,mjs,ts,mts}",
  "apps/*/e2e/**/*.{js,mjs,ts,mts}",
];
const FUNCTIONS = new Set(["ArrowFunctionExpression", "FunctionDeclaration", "FunctionExpression"]);
const LOOPS = new Set(["DoWhileStatement", "ForInStatement", "ForOfStatement", "ForStatement", "WhileStatement"]);

/** The nodes around a node, the nearest first. */
function* around(node) {
  for (let outer = node.parent; outer; outer = outer.parent) yield outer;
}

/** Whether a node is in a loop of its own function. */
function inLoop(node) {
  for (const outer of around(node)) {
    if (LOOPS.has(outer.type)) return true;
    if (FUNCTIONS.has(outer.type)) return false;
  }
  return false;
}

/** Whether an expression is a parameter of a function around it. */
const isParameter = (node) =>
  node?.type === "Identifier" &&
  [...around(node)].some(
    (outer) =>
      FUNCTIONS.has(outer.type) &&
      outer.params.some((parameter) => parameter.type === "Identifier" && parameter.name === node.name),
  );

local.rules["no-fixed-wait"] = {
  meta: {
    type: "problem",
    docs: { description: "A test waits for what it expects, never for a fixed time." },
    messages: {
      fixedWait:
        "This waits for a fixed time: the test fails on a busy machine. Wait for what it expects (expect.poll, " +
        "vi.waitFor, a loop on the condition, a fake clock), or give the reason of the exception.",
    },
    schema: [],
  },
  create(context) {
    return {
      CallExpression(node) {
        const { callee } = node;
        const report = () => {
          context.report({ node, messageId: "fixedWait" });
        };
        // page.waitForTimeout(1000)
        if (callee.type === "MemberExpression" && callee.property.name === "waitForTimeout") report();
        if (callee.type !== "Identifier") return;
        // await sleep(1000)
        if (["delay", "sleep"].includes(callee.name) && node.parent.type === "AwaitExpression") {
          if (!inLoop(node) && !isParameter(node.arguments[0])) report();
        }
        // new Promise((resolve) => setTimeout(resolve, 1000))
        if (callee.name === "setTimeout") {
          const executor = [...around(node)].find((outer) => FUNCTIONS.has(outer.type));
          const [done, delay] = node.arguments;
          if (
            executor?.parent.type === "NewExpression" &&
            executor.parent.callee.name === "Promise" &&
            done?.type === "Identifier" &&
            executor.params[0]?.name === done.name &&
            !inLoop(executor.parent) &&
            !isParameter(delay)
          ) {
            report();
          }
        }
      },
    };
  },
};

// The attributes of an element whose value people read or hear.
const TEXT_ATTRIBUTES =
  "/^(alt|title|placeholder|label|aria-label|aria-description|aria-placeholder|aria-roledescription|aria-valuetext)$/";

// The code of the core runs in Node.js (agent, server) and in browsers: no global of the browser alone. Its build
// types it with lib "webworker" (packages/core/tsconfig.build.json), which still declares the worker's globals
// (self, importScripts, postMessage, indexedDB, caches, location, navigator), and the page's are refused too. Listed
// by hand: the workspace has no list of globals per environment (docs/adr/0007).
const browserOnlyGlobals = [
  "window",
  "document",
  "localStorage",
  "sessionStorage",
  "navigator",
  "location",
  "self",
  "importScripts",
  "postMessage",
  "indexedDB",
  "caches",
].map((name) => ({ name, message: "The core runs in Node.js too: this global exists in browsers only." }));

export default defineConfig(
  globalIgnores([
    "**/dist/",
    "**/coverage/",
    "**/.turbo/",
    ".claude/",
    "prototype/",
    "apps/web/test-results/",
    "apps/web/dist-gallery/",
    "apps/site/dist-cache/",
    "apps/site/test-results/",
    "apps/server/dist-e2e/",
    "apps/web/e2e/.data/",
    // Code written by a generator, checked by the compiler only: Dokploy's client, generated from its openapi.json
    // (packages/platform-dokploy/scripts/generate-client.ts).
    "packages/platform-dokploy/src/generated/",
  ]),
  {
    files: ["**/*.{js,mjs,cjs,jsx,ts,mts,cts,tsx,vue}"],
    plugins: { local },
    linterOptions: {
      reportUnusedDisableDirectives: "error",
      reportUnusedInlineConfigs: "error",
    },
    rules: {
      "local/disable-with-reason": "error",
      "local/no-unfollowable-imports": "error",
    },
  },
  {
    files: ["**/*.{ts,mts,cts,tsx,vue}"],
    extends: [js.configs.recommended, tseslint.configs.strictTypeChecked, tseslint.configs.stylisticTypeChecked],
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
        extraFileExtensions: [".vue"],
      },
    },
    rules: {
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_", caughtErrorsIgnorePattern: "^_" },
      ],
    },
  },
  {
    files: TEST_FILES,
    rules: { "local/no-fixed-wait": "error" },
  },
  // Components of the web interface: vue-eslint-parser for the file, typescript-eslint for its script. After the
  // block above, whose parser it replaces for these files.
  {
    files: ["**/*.vue"],
    // Without its layout rules: formatting is left to Prettier.
    extends: [pluginVue.configs["flat/recommended"], pluginVue.configs["no-layout-rules"]],
    languageOptions: {
      parserOptions: {
        parser: tseslint.parser,
        extraFileExtensions: [".vue"],
      },
    },
    rules: {
      // The type checker (vue-tsc) knows the globals, as typescript-eslint sets it for .ts files.
      "no-undef": "off",
    },
  },
  // What the web interface runs in Node.js has its own tsconfig, which the project service does not find by itself.
  {
    files: ["apps/web/*.config.ts", "apps/web/build/**/*.ts", "apps/web/e2e/**/*.ts", "apps/web/test/**/*.ts"],
    languageOptions: {
      parserOptions: {
        projectService: false,
        project: "apps/web/tsconfig.node.json",
        tsconfigRootDir: import.meta.dirname,
      },
    },
  },
  // NestJS: modules are classes that only carry a decorator.
  {
    files: ["apps/server/src/**/*.ts"],
    rules: {
      "@typescript-eslint/no-extraneous-class": ["error", { allowWithDecorator: true }],
    },
  },
  // Every text of a screen comes from the translations (apps/web/src/i18n): a text written in a template fails, and
  // components use the typed useTexts, whose keys the type checker knows, rather than vue-i18n directly.
  {
    files: ["apps/web/src/**/*.vue"],
    rules: {
      "vue/no-bare-strings-in-template": "error",
      "vue/no-restricted-syntax": [
        "error",
        {
          selector: "Identifier[name=/^\\$(t|te|tm|rt|d|n)$/]",
          message: "Use t from useTexts (src/i18n), whose keys the type checker knows.",
        },
        // vue/no-bare-strings-in-template sees plain text and static attributes only: a string in an interpolation
        // ({{ "..." }}) or bound to an attribute that people read (:title="'...'") is text too. The key given to t is
        // not.
        ...[
          "VElement > VExpressionContainer",
          `VAttribute[directive=true][key.name.name='bind'][key.argument.name=${TEXT_ATTRIBUTES}] > VExpressionContainer`,
        ].map((container) => ({
          selector: `${container} :matches(Literal[raw=/^['"]/], TemplateLiteral):not(CallExpression[callee.name='t'] > *)`,
          message: 'A text of a screen comes from the translations: t("key") from useTexts (src/i18n).',
        })),
      ],
    },
  },
  {
    files: [WEB_FILES],
    rules: { "local/no-dynamic-reka-ui": "error" },
  },
  // The screens use the kit of the interface (apps/web/src/kit, docs/adr/0025), never Reka UI directly; the kit
  // uses no part of Reka UI that writes a <style> element, which the content security policy blocks. One block per
  // set of files, since a later block replaces the options of no-restricted-imports.
  {
    files: [WEB_FILES],
    ignores: ["apps/web/src/kit/**", "apps/web/src/i18n/index.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        { paths: [VUE_I18N, { name: "reka-ui", message: KIT_ONLY }], patterns: [REKA_SUBPATHS] },
      ],
    },
  },
  {
    files: ["apps/web/src/i18n/index.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        { paths: [{ name: "reka-ui", message: KIT_ONLY }], patterns: [REKA_SUBPATHS] },
      ],
    },
  },
  {
    files: ["apps/web/src/kit/**/*.{js,mjs,cjs,jsx,ts,mts,cts,tsx,vue}"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: [VUE_I18N, { name: "reka-ui", importNames: REKA_STYLE_ELEMENTS, message: STYLE_ELEMENT }],
          patterns: [REKA_SUBPATHS],
        },
      ],
    },
  },
  // A control of a screen comes from the kit, which gives it its look, its keyboard and its roles: a native control
  // written in a screen fails.
  {
    files: ["apps/web/src/**/*.vue"],
    ignores: ["apps/web/src/kit/**"],
    rules: {
      "vue/no-restricted-html-elements": [
        "error",
        {
          element: NATIVE_CONTROLS,
          message: "A control of a screen comes from the kit (src/kit): UiButton, UiTextField, UiSelect, UiTable…",
        },
      ],
    },
  },
  {
    files: ["packages/core/src/**/*.{js,mjs,cjs,ts,mts,cts}"],
    ignores: ["**/*.test.ts", "**/*.test-support.ts"],
    rules: {
      "no-restricted-globals": ["error", ...browserOnlyGlobals],
    },
  },
);
