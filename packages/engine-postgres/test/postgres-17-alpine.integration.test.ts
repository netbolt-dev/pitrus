// The integration suite of PostgreSQL 17 on the official Alpine image, whose tools are BusyBox's: the reconstruction
// runs on the database's own image.
import { ALPINE_IMAGE } from "./images.js";
import { defineVersionSuite } from "./suite.js";

defineVersionSuite(17, { name: "Alpine", reference: ALPINE_IMAGE });
