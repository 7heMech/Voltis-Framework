import type { ColumnNaming } from "@voltis/modules/Database/Types/ColumnNaming";

/**
 * `TableOptions` as `TableDefinition` consumes it: the primary key is
 * a plain list of property names, checked against the declared
 * columns at construction — the typed form (`TableOptions`) is the
 * userland lens over exactly this shape, plus the constraint
 * callbacks `table()` resolves before the definition is final.
 */
export type TableDeclarationOptions = {
    readonly schema?: string;
    readonly columnNaming?: ColumnNaming;
    readonly primaryKey?: readonly string[];
    readonly softDeletes?: true | string;
    readonly timestamps?: true | { readonly createdAt: string; readonly updatedAt: string };
    readonly versionColumn?: true | string;
    readonly comment?: string;
    readonly connection?: string;
};
