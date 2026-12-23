// The guides of docs/guides, served as they are at /guides/<name>: the files of the repository are their one copy.
import { readFileSync } from "node:fs";
import { basename } from "node:path";

import { defineRoutes } from "vitepress";

export default defineRoutes({
  watch: ["../../../../docs/guides/*.md"],
  paths(files) {
    return files.map((file) => ({
      params: { guide: basename(file, ".md") },
      content: readFileSync(file, "utf8"),
    }));
  },
});
