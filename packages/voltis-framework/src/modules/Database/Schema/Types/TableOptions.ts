import type { ColumnDefinitions } from "@voltis/modules/Database/Schema/Types/ColumnDefinitions";
import type { ColumnNaming } from "@voltis/modules/Database/Types/ColumnNaming";
import type { SoftDeleteColumns } from "@voltis/modules/Database/Schema/Types/SoftDeleteColumns";
import type { Table } from "@voltis/modules/Database/Schema/Types/Table";
import type { TimestampColumns } from "@voltis/modules/Database/Schema/Types/TimestampColumns";
import type { TableConstraintCallbacks } from "@voltis/modules/Database/Schema/Types/TableConstraintCallbacks";

/**
 * The third argument of `table()`. `primaryKey` is typed to the
 * declared property names, so a composite key naming an unknown column
 * is a compile error first and a `SchemaDefinitionError` second; the
 * constraint callbacks receive the table reference typed over exactly
 * these declarations.
 */
export type TableOptions<Name extends string, Definitions extends ColumnDefinitions> =
    & {
        /** Schema qualification — an option, never parsed out of the table name. */
        readonly schema?: string;

        /** Omitted ≡ `ColumnNaming.SnakeCase`. */
        readonly columnNaming?: ColumnNaming;

        /** A composite primary key; `.primaryKey()` on one column is the shorthand. */
        readonly primaryKey?: readonly (keyof Definitions & string)[];
        /**
         * Turns soft deletes on, naming the column whose non-null value
         * marks a row retired — a nullable `timestamptz`, as
         * `softDeletes()` declares it. `true` means that column,
         * `deletedAt`, and is a compile error when the table does not
         * declare it; a string names a column declared another way.
         * Every query-builder read of the table then hides retired rows
         * unless it says `withTrashed()` / `onlyTrashed()`; writes to
         * the table run as written.
         */
        readonly softDeletes?:
            | (keyof SoftDeleteColumns extends keyof Definitions ? true : never)
            | (keyof Definitions & string);

        /**
         * Turns timestamps on, naming the two `timestamptz` columns
         * repository commits and query-builder writes stamp from the
         * framework clock: the creation time, set by an INSERT of values,
         * and the update time, set by an INSERT of values and by an UPDATE
         * — except a builder UPDATE whose only changes are increments and
         * decrements, unless it asks with `withTimestamps()`. An INSERT
         * from a select leaves both to the columns' defaults, a time a
         * write sets itself is kept, `withoutTimestamps()` turns stamping
         * off for one builder write, and raw SQL runs as written. `true`
         * means the columns `timestamps()` declares, `createdAt` and
         * `updatedAt`, and is a compile error when the table does not
         * declare them; an object names columns declared another way.
         */
        readonly timestamps?:
            | (keyof TimestampColumns extends keyof Definitions ? true : never)
            | { readonly createdAt: keyof Definitions & string; readonly updatedAt: keyof Definitions & string };

        /**
         * Turns optimistic locking on, naming the NOT NULL integer column
         * that versions each row: every repository or query-builder UPDATE
         * moves it on by one — an upsert's or a merge's update arm
         * included, unless the write sets the version itself or is a
         * builder write that says `withoutVersioning()` — and a
         * repository's save requires the version it loaded, so a row saved
         * by someone else since fails rather than being overwritten. An
         * INSERT leaves it to the column's default, and raw SQL runs as
         * written. `true` means a column named `version`, and is a compile
         * error when the table declares none; a string names a column
         * declared another way.
         */
        readonly versionColumn?:
            | ("version" extends keyof Definitions ? true : never)
            | (keyof Definitions & string);

        /** The table comment, recorded only. */
        readonly comment?: string;

        /**
         * The connection the table lives on. The query builder does not
         * route by it — addressing one stays `db(name)` — but the ORM
         * does: a repository reads and writes the table through it, a
         * commit writes the table's staged objects through it, and a
         * staging belongs to the transaction open on it. Omitted, they
         * use the default connection. The database validation rules read
         * it too, to choose the connection their checks run on.
         */
        readonly connection?: string;
    }
    & TableConstraintCallbacks<Table<Name, Definitions>>;
