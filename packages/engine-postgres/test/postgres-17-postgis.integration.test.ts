// The integration suite of PostgreSQL 17 on the PostGIS image: geometries, their spatial index and the table of
// spatial reference systems come back in every restored database, and in the original after a copy back.
import { POSTGIS_IMAGE, POSTGIS_PLATFORM } from "./images.js";
import { defineVersionSuite } from "./suite.js";

defineVersionSuite(17, {
  name: "PostGIS",
  reference: POSTGIS_IMAGE,
  platform: POSTGIS_PLATFORM,
  extension: {
    // The image's own start creates the extension in the database it creates.
    setup:
      "CREATE EXTENSION IF NOT EXISTS postgis; " +
      "CREATE TABLE places (id int PRIMARY KEY, geom geometry(Point, 4326) NOT NULL); " +
      "INSERT INTO places VALUES (1, ST_SetSRID(ST_MakePoint(2.3522, 48.8566), 4326)), " +
      "(2, ST_SetSRID(ST_MakePoint(-0.5792, 44.8378), 4326)); " +
      "CREATE INDEX places_geom ON places USING gist (geom)",
    // The points in a box, through the index, and their distance on the spheroid to the other, which reads the
    // reference system 4326.
    check:
      "SELECT (SELECT extversion FROM pg_extension WHERE extname = 'postgis') || ' ' || " +
      "string_agg(ST_AsText(geom) || ' ' || round(ST_Distance(geom::geography, " +
      "ST_SetSRID(ST_MakePoint(-0.5792, 44.8378), 4326)::geography)), ',' ORDER BY id) " +
      "FROM places WHERE geom && ST_MakeEnvelope(0, 40, 10, 50, 4326)",
    expected: /^\d+\.\d+\.\d+ POINT\(2\.3522 48\.8566\) \d{6}$/u,
  },
});
