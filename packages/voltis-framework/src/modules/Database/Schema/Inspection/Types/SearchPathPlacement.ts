/**
 * Where the relation a table name reaches sits on a connection's search
 * path, beside the schema a `create table` naming no schema creates in:
 *
 * - `creation-schema`: in that schema.
 * - `ahead-of-creation-schema`: in a schema the search path reaches
 *   first, such as `pg_catalog` or the session's temporary schema, or in
 *   any schema when no schema the search path names exists. A table
 *   created under the same name would never be reached by it.
 * - `behind-creation-schema`: in a schema the search path reaches later.
 *   A table created under the same name would be reached instead of it.
 */
export type SearchPathPlacement = "creation-schema" | "ahead-of-creation-schema" | "behind-creation-schema";
