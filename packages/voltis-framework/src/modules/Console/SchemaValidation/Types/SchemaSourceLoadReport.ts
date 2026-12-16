import type { DiscoveredSchemaSourceFile } from "#voltis/modules/Console/SchemaValidation/Types/DiscoveredSchemaSourceFile";
import type { SchemaFinding } from "#voltis/modules/Database/Schema/Registry/Types/SchemaFinding";
import type { SchemaRegistry } from "#voltis/modules/Database/Schema/Registry/SchemaRegistry";

/**
 * What loading the scanned files produced: the filled registry, the
 * files that imported, and a finding for every file that did not.
 */
export type SchemaSourceLoadReport = {
    readonly registry: SchemaRegistry;
    readonly loadedFiles: readonly DiscoveredSchemaSourceFile[];
    readonly findings: readonly SchemaFinding[];
};
