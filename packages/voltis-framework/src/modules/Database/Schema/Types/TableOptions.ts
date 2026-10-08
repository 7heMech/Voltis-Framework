import type { ColumnDefinitions } from "@voltis/modules/Database/Schema/Types/ColumnDefinitions";
import type { ColumnNaming } from "@voltis/modules/Database/Types/ColumnNaming";
import type { Table } from "@voltis/modules/Database/Schema/Types/Table";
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
         * The column whose non-null value marks a row retired — a
         * nullable `timestamptz`, as `softDeletes()` declares it. Every
         * query-builder read of the table then hides retired rows
         * unless it says `withTrashed()` / `onlyTrashed()`; writes to
         * the table run as written.
         */
        readonly softDeletes?: keyof Definitions & string;

        /** The table comment, recorded only. */
        readonly comment?: string;

        /**
         * The connection the table lives on. The query builder does not
         * route by it — addressing one stays `db(name)` — but the database
         * validation rules read it to choose the connection their checks
         * run on.
         */
        readonly connection?: string;
    }
    & TableConstraintCallbacks<Table<Name, Definitions>>;
