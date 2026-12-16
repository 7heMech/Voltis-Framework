import type { ColumnDefinitions } from "#voltis/modules/Database/Schema/Types/ColumnDefinitions";
import type { ExportSite } from "#voltis/modules/Database/Schema/Registry/Types/ExportSite";
import type { TableDefinition } from "#voltis/modules/Database/Schema/TableDefinition";
import type { TableReference } from "#voltis/modules/Database/Schema/TableReference";

/**
 * One declared table as the registry holds it: its definition, the
 * identity key derived from it, every reference object registered
 * over it (an `alias()` is a second reference over one definition),
 * and every site that exported one of them.
 */
export type RegisteredTable = {
    readonly definition: TableDefinition;
    readonly identityKey: string;
    readonly references: readonly TableReference<string, ColumnDefinitions>[];
    readonly sites: readonly ExportSite[];
};
