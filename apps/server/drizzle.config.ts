import { defineConfig } from "drizzle-kit";

// drizzle-kit writes the migrations of src/database/schema.ts into drizzle/, which the server applies when it starts.
export default defineConfig({
  dialect: "sqlite",
  schema: "./src/database/schema.ts",
  out: "./drizzle",
});
