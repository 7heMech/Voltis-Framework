import type { SchemaSource } from "@voltis/modules/Database/Schema/Registry/Types/SchemaSource";

/** One schema file the scan found, with the source it is attributed to. */
export type DiscoveredSchemaSourceFile = {
    readonly absolutePath: string;
    readonly relativePath: string;
    readonly source: SchemaSource;
};
