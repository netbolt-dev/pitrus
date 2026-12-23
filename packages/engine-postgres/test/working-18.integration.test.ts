// The working settings of a repointed copy on PostgreSQL 18 (test/working-suite.ts), in a file of its own so that the
// versions run in parallel.
import { defineWorkingSuite } from "./working-suite.js";

defineWorkingSuite(18);
