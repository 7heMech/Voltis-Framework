import type { ColumnNaming } from "@voltis/modules/Database/Types/ColumnNaming";

/**
 * `TableOptions` as `TableDefinition` consumes it: the primary key is
 * a plain list of property names, checked against the declared
 * columns at construction — the typed form (`TableOptions`) is the
 * userland lens over exactly this shape.
 */
export type TableDeclarationOptions = {
    readonly schema?: string;
    readonly columnNaming?: ColumnNaming;
    readonly primaryKey?: readonly string[];
};
