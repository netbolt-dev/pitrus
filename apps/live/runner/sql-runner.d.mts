// The types of runner/sql-runner.mjs, for the trial's tests.
import type { ObjectStorage } from "@pitrus/core";

export declare const MARKER: string;

export interface Query {
  readonly host: string;
  readonly user: string;
  readonly password: number;
  readonly sql: string;
}

export interface Request {
  readonly id: string;
  readonly queries: readonly Query[];
}

export type Answer =
  { readonly id: string; readonly outputs: readonly string[] } | { readonly id: string; readonly error: string };

export type Program = (
  file: string,
  args: readonly string[],
  env: Readonly<Record<string, string>>,
) => Promise<{ readonly code: number; readonly stdout: string; readonly stderr: string }>;

export declare function runQuery(
  query: Query,
  password: string,
  run?: Program,
  wait?: (ms: number) => Promise<void>,
): Promise<string>;

export declare function answer(
  request: Request,
  passwords: ReadonlyMap<number, string>,
  query?: (query: Query, password: string) => Promise<string>,
): Promise<Answer>;

export declare function serve(
  storage: ObjectStorage,
  passwords: ReadonlyMap<number, string>,
  options?: {
    readonly pollMs?: number;
    readonly stop?: () => boolean;
    readonly query?: (query: Query, password: string) => Promise<string>;
    readonly log?: (line: string) => void;
  },
): Promise<void>;

export declare function passwordsOf(environment: Readonly<Record<string, string | undefined>>): Map<number, string>;
