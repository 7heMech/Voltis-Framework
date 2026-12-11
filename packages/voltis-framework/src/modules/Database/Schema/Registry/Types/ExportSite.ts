import type { SchemaSource } from "#voltis/modules/Database/Schema/Registry/Types/SchemaSource";

/** One export of a table reference: the file and the name it is exported under. */
export type ExportSite = {
    readonly source: SchemaSource;
    readonly exportName: string;
};
