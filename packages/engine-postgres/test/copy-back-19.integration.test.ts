// The copy-back suite of PostgreSQL 19 (test/copy-back-suite.ts), in a file of its own so that the versions run in
// parallel.
import { defineCopyBackSuite } from "./copy-back-suite.js";

defineCopyBackSuite(19);
