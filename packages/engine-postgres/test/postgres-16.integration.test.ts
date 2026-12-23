// The integration suite of PostgreSQL 16 (test/suite.ts), in a file of its own so that the versions run in parallel.
import { defineVersionSuite } from "./suite.js";

defineVersionSuite(16);
