import type { ColumnDefinitions } from "@voltis/modules/Database/Schema/Types/ColumnDefinitions";
import type { ColumnNaming } from "@voltis/modules/Database/Types/ColumnNaming";

/**
 * The third argument of `table()`. `primaryKey` is typed to the
 * declared property names, so a composite key naming an unknown column
 * is a compile error first and a `SchemaDefinitionError` second.
 */
export type TableOptions<Definitions extends ColumnDefinitions> = {
    /** Schema qualification — an option, never parsed out of the table name. */
    readonly schema?: string;

    /** Omitted ≡ `ColumnNaming.SnakeCase`. */
    readonly columnNaming?: ColumnNaming;

    /** A composite primary key; `.primaryKey()` on one column is the shorthand. */
    readonly primaryKey?: readonly (keyof Definitions & string)[];
};
