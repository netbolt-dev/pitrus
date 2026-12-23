// What the build of the server ships: its dist holds the server, never the development entry of the end-to-end tests
// (src/e2e.ts), with its fake platform, engine and agent, which tsconfig.e2e.json builds apart into dist-e2e.
import { fileURLToPath } from "node:url";

import ts from "typescript";
import { describe, expect, it } from "vitest";

const root = fileURLToPath(new URL("..", import.meta.url));

function sourcesOf(project: string): string[] {
  const path = `${root}${project}`;
  const read = ts.readConfigFile(path, (file) => ts.sys.readFile(file));
  if (read.error !== undefined) throw new Error(ts.flattenDiagnosticMessageText(read.error.messageText, "\n"));
  const config: unknown = read.config;
  const parsed = ts.parseJsonConfigFileContent(config, ts.sys, root, undefined, path);
  return parsed.fileNames.map((file) => file.slice(root.length));
}

describe("the build of the server", () => {
  it("ships the server, without the development entry of the end-to-end tests", () => {
    const shipped = sourcesOf("tsconfig.build.json");
    expect(shipped).toContain("src/main.ts");
    expect(shipped).not.toContain("src/e2e.ts");
    expect(shipped.filter((file) => file.endsWith(".test.ts") || file.endsWith(".test-support.ts"))).toEqual([]);
  });

  it("builds the development entry apart", () => {
    expect(sourcesOf("tsconfig.e2e.json")).toContain("src/e2e.ts");
  });
});
