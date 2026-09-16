import type { DiscoveredSchemaSourceFile } from "@voltis/modules/Console/SchemaValidation/Types/DiscoveredSchemaSourceFile";
import type { SchemaFinding } from "@voltis/modules/Database/Schema/Registry/Types/SchemaFinding";

/**
 * What a scan produced: no roots to scan at all (a production bundle,
 * or a directory that is not a Voltis app), or the files found under
 * the schema roots plus any finding the scan itself raised, such as a
 * file whose real path escapes the app root.
 */
export type SchemaSourceDiscovery =
    | { readonly outcome: "no-scan-roots" }
    | { readonly outcome: "scanned"; readonly files: readonly DiscoveredSchemaSourceFile[]; readonly findings: readonly SchemaFinding[] };
