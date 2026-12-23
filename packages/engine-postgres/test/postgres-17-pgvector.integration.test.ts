// The integration suite of PostgreSQL 17 on the pgvector image: vectors and their HNSW index come back in every
// restored database, and in the original after a copy back.
import { PGVECTOR_IMAGE } from "./images.js";
import { defineVersionSuite } from "./suite.js";

defineVersionSuite(17, {
  name: "pgvector",
  reference: PGVECTOR_IMAGE,
  extension: {
    setup:
      "CREATE EXTENSION vector; " +
      "CREATE TABLE items (id int PRIMARY KEY, embedding vector(3) NOT NULL); " +
      "INSERT INTO items VALUES (1, '[1,0,0]'), (2, '[0,1,0]'), (3, '[0.9,0.1,0]'), (4, '[0,0,1]'); " +
      "CREATE INDEX items_embedding ON items USING hnsw (embedding vector_l2_ops)",
    // The two nearest neighbours of a vector, through the index.
    check:
      "SELECT (SELECT extversion FROM pg_extension WHERE extname = 'vector') || ' ' || " +
      "string_agg(id::text, ',' ORDER BY rank) FROM (SELECT id, row_number() OVER () AS rank " +
      "FROM (SELECT id FROM items ORDER BY embedding <-> '[1,0,0]' LIMIT 2) nearest) ranked",
    expected: /^\d+\.\d+\.\d+ 1,3$/u,
  },
});
