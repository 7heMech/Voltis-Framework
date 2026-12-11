import type { SchemaSource } from "#voltis/modules/Database/Schema/Registry/Types/SchemaSource";

/**
 * Where an enum declaration was reached: exported directly from a file
 * (`exportName` set), or through a table's column (`tableName` and
 * `propertyName` set), the file being the table's in that case.
 */
export type EnumSite = {
    readonly source: SchemaSource;
    readonly exportName: string | null;
    readonly tableName: string | null;
    readonly propertyName: string | null;
};
