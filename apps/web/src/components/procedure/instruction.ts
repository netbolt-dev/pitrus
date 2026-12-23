// What the steps of manual mode share (docs/adr/0027): the facts the person reads on the platform, of a database a
// step created or that a step asks for, and the logs of a task a panel asks the person to copy from the platform.
import type { MessageKey } from "../../i18n/messages.js";

/** The facts a step asks for, in the order of the form, with their label. */
const FACTS: Record<string, MessageKey> = {
  database: "instruction.askDatabase",
  ref: "instruction.askRef",
  dataVolumes: "instruction.askDataVolumes",
  host: "instruction.askHost",
  image: "instruction.askImage",
  server: "instruction.askServer",
  dataPath: "instruction.askDataPath",
};

/** The label of a fact asked for. */
export function factKey(name: string): MessageKey {
  return FACTS[name] ?? "instruction.askRef";
}

/** The hint of a fact asked for: the data volumes go one per line. */
export function factHintKey(name: string): MessageKey | undefined {
  return name === "dataVolumes" ? "instruction.askDataVolumesHint" : undefined;
}

/** The facts as the person typed them: a list for the data volumes, one per line, a text for the others. */
export function factsTyped(
  asked: readonly string[],
  facts: Readonly<Record<string, string>>,
): Record<string, string | string[]> {
  const typed: Record<string, string | string[]> = {};
  for (const name of asked) {
    const text = (facts[name] ?? "").trim();
    typed[name] =
      name === "dataVolumes"
        ? text
            .split(/\r?\n/u)
            .map((line) => line.trim())
            .filter((line) => line !== "")
        : text;
  }
  return typed;
}

/**
 * The logs of a task a step's job prints, which the person copies from the platform for the server to read: a
 * restore's summary task, a copy back's check task. The panel of the procedure says which, and for which step.
 */
export interface InstructionLogs {
  readonly label: MessageKey;
  readonly hint: MessageKey;
  readonly testid: string;
}
