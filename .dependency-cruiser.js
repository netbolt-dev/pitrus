// Boundaries between the packages, checked by `pnpm check` (`pnpm deps:check`).
// Hexagonal architecture: the core knows no adapter, an adapter knows only the core,
// and each program (agent, server, web) is deployed on its own.
// These rules see static imports; ESLint forbids the dynamic forms they cannot follow (eslint.config.js).
/** @type {import("dependency-cruiser").IConfiguration} */
export default {
  forbidden: [
    // The first two rules follow imports from module to module ("reachable"): a module that relays an import
    // does not hide it, wherever it is.
    {
      name: "core-imports-no-package",
      comment: "The core knows neither the platform nor the engine: it reaches no other package of the workspace.",
      severity: "error",
      from: { path: "^packages/core/" },
      to: { path: "^(apps|packages)/", pathNot: "^packages/core/", reachable: true },
    },
    {
      name: "adapter-imports-only-core",
      comment: "An adapter (a package other than core) reaches the core, never another adapter nor a program.",
      severity: "error",
      from: { path: "^packages/([^/]+)/", pathNot: "^packages/core/" },
      to: { path: "^(apps|packages)/", pathNot: ["^packages/core/", "^packages/$1/"], reachable: true },
    },
    {
      name: "core-imports-no-node-module",
      comment:
        "The code of the core runs in browsers too: it imports no module of Node.js. Its tests and their helpers may.",
      severity: "error",
      from: { path: "^packages/core/src/", pathNot: "\\.test(-support)?\\.ts$" },
      to: { dependencyTypes: ["core"] },
    },
    {
      name: "no-import-outside-packages",
      comment:
        "A package imports no file of the repository outside apps/ and packages/, but those named in pathNot: " +
        "such a file could relay an import between packages. docs/logo/ holds images, which the web interface " +
        "shows and which import nothing; vitest.shared.ts, the limits of the tests, which imports nothing either.",
      severity: "error",
      from: { path: "^(apps|packages)/" },
      to: {
        pathNot: ["^(apps|packages)/", "(^|/)node_modules/", "^docs/logo/[^/]+\\.svg$", "^vitest\\.shared\\.ts$"],
        couldNotResolve: false,
        dependencyTypesNot: ["core"],
      },
    },
    {
      name: "program-imports-no-program",
      comment: "A program (apps/) is built and deployed on its own: it imports no other program.",
      severity: "error",
      from: { path: "^apps/([^/]+)/" },
      to: { path: "^apps/", pathNot: "^apps/$1/" },
    },
    {
      name: "import-packages-by-name",
      comment:
        "A package imports another one by its name, through the exports of its package.json, never by a relative path.",
      severity: "error",
      from: { path: "^(apps|packages)/([^/]+)/" },
      to: { path: "^(apps|packages)/", pathNot: "^$1/$2/", dependencyTypes: ["local"] },
    },
    {
      name: "no-circular",
      comment: "Modules that import each other, directly or through others.",
      severity: "error",
      from: {},
      to: { circular: true },
    },
    {
      name: "not-to-unresolvable",
      comment:
        "An import that resolves to nothing: a typo, or a dependency missing from package.json. A module a Vite " +
        "plugin of the workspace serves (virtual:pitrus-*) has no file to resolve to.",
      severity: "error",
      from: {},
      to: { couldNotResolve: true, pathNot: "^virtual:pitrus-" },
    },
    {
      name: "no-non-package-json",
      comment: "Every imported npm package is declared in the package.json of the package that imports it.",
      severity: "error",
      from: {},
      to: { dependencyTypes: ["npm-no-pkg", "npm-unknown"] },
    },
    {
      name: "not-to-dev-dep",
      comment: "Code that ships imports dependencies, never devDependencies: only tests may.",
      severity: "error",
      from: { path: "^(apps|packages)/[^/]+/src/", pathNot: "\\.test\\.ts$" },
      to: { dependencyTypes: ["npm-dev"] },
    },
    {
      name: "not-to-test",
      comment: "Only tests import test files.",
      severity: "error",
      from: { pathNot: "\\.test\\.ts$" },
      to: { path: "\\.test\\.ts$" },
    },
    {
      name: "no-deprecated-core",
      comment: "A deprecated Node.js module.",
      severity: "error",
      from: {},
      to: { dependencyTypes: ["core"], path: "^(punycode|domain|constants|sys|_linklist|_stream_wrap)$" },
    },
  ],
  options: {
    // npm packages and the build output of a package appear in the graph, so the rules above apply to an import of
    // them, but are not cruised. Excluding the build output would let an import of another package's dist/ through.
    doNotFollow: { path: ["(^|/)node_modules/", "^(apps|packages)/[^/]+/(dist|dist-gallery|coverage|\\.turbo)/"] },
    tsPreCompilationDeps: true,
    combinedDependencies: false,
    enhancedResolveOptions: {
      exportsFields: ["exports"],
      // "@pitrus/source" points a workspace package at its sources, so the check needs no build.
      conditionNames: ["@pitrus/source", "import", "require", "node", "default", "types"],
      extensions: [".ts", ".mts", ".cts", ".js", ".mjs", ".cjs", ".json"],
      mainFields: ["module", "main", "types", "typings"],
    },
  },
};
