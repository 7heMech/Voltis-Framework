/**
 * Where the relation a table name reaches is, compared with the creation
 * schema: the schema a `create table` that names no schema creates its
 * table in, which is the first schema on the connection's search path that
 * exists.
 *
 * - `in-creation-schema`: in the creation schema.
 * - `before-creation-schema`: in a schema Postgres looks in before the
 *   creation schema. That is one it looks in without the search path naming
 *   it, the session's temporary schema or `pg_catalog`, or any schema when
 *   no schema the search path names exists.
 * - `after-creation-schema`: in a schema later on the search path than the
 *   creation schema.
 */
export type SearchPathPlacement = "in-creation-schema" | "before-creation-schema" | "after-creation-schema";
