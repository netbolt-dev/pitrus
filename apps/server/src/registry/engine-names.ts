// The names the screens show the engines by (section 7 of the architecture): the words of the interface stay neutral
// (docs/adr/0027), and a database's engine comes with its data, as "PostgreSQL 17", never written in a text. Each
// adapter gives its own; an engine none names, such as the fake engine of the tests, shows its neutral name.
import { ENGINE_DISPLAY_NAME, ENGINE_NAME } from "@pitrus/engine-postgres";

const DISPLAY_NAMES: Readonly<Record<string, string>> = { [ENGINE_NAME]: ENGINE_DISPLAY_NAME };

/** The name the screens show an engine by, from its neutral name. */
export function engineDisplayName(engine: string): string {
  return DISPLAY_NAMES[engine] ?? engine;
}
