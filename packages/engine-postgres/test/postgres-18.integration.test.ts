// The integration suite of PostgreSQL 18 (test/suite.ts), in a file of its own so that the versions run in parallel.
import { defineVersionSuite } from "./suite.js";

defineVersionSuite(18);
