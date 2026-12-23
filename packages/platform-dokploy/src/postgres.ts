// What Dokploy imposes for a database of its PostgreSQL type, kept here so that the rest of the adapter stays
// neutral: the engine's neutral name and the port its containers listen on, on Dokploy's network. Dokploy's other
// database types (MySQL, MariaDB, MongoDB) would each get theirs.

/** The neutral name of the engine of Dokploy's PostgreSQL services. */
export const POSTGRES_ENGINE = "postgresql";

/** The port a PostgreSQL service listens on, inside Dokploy's network. */
export const POSTGRES_PORT = 5432;
