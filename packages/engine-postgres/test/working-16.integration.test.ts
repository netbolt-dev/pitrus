// The working settings of a repointed copy on PostgreSQL 16 (test/working-suite.ts), in a file of its own so that the
// versions run in parallel.
import { defineWorkingSuite } from "./working-suite.js";

defineWorkingSuite(16);
