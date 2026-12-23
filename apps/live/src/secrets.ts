// The secrets of a trial, searched for in what it read and printed. A finding names the secret by what it is and the
// line by its number, never the line itself: a check that fails must not print what it found.

/** A secret of the trial, with what it is. */
export interface KnownSecret {
  readonly what: string;
  readonly value: string;
}

/** Texts this short are no secret of the trial, and would match by chance. */
const MIN_SECRET_LENGTH = 8;

/** Whether a line shows one of the secrets. */
export function showsSecret(line: string, secrets: readonly KnownSecret[]): boolean {
  return secrets.some((secret) => secret.value.length >= MIN_SECRET_LENGTH && line.includes(secret.value));
}

/** Where secrets show in lines of a source: `<what> in <source>, line <n>`, without the line or the secret. */
export function findSecrets(source: string, lines: readonly string[], secrets: readonly KnownSecret[]): string[] {
  const found: string[] = [];
  lines.forEach((line, index) => {
    for (const secret of secrets) {
      if (secret.value.length >= MIN_SECRET_LENGTH && line.includes(secret.value)) {
        found.push(`${secret.what} in ${source}, line ${String(index + 1)}`);
      }
    }
  });
  return found;
}

/** The lines, each that shows a secret replaced by a placeholder: what may be printed of them. */
export function masked(lines: readonly string[], secrets: readonly KnownSecret[]): string[] {
  return lines.map((line) => (showsSecret(line, secrets) ? "[a line that shows a secret of the trial]" : line));
}

/** The search for a trial's secrets: the one way the trial checks and prints what it read. */
export class SecretSearch {
  constructor(private readonly secrets: readonly KnownSecret[]) {}

  /** Where the secrets show in the lines of a source, named, never shown. */
  leaks(source: string, lines: readonly string[]): string[] {
    return findSecrets(source, lines, this.secrets);
  }

  /** The lines, those that show a secret replaced: what may be printed of them. */
  masked(lines: readonly string[]): string[] {
    return masked(lines, this.secrets);
  }

  /** Values received from outside (an alert's body), as lines that may be printed: JSON, masked. */
  printable(label: string, values: readonly unknown[]): string[] {
    return this.masked(values.map((value) => `${label}: ${JSON.stringify(value)}`));
  }
}
