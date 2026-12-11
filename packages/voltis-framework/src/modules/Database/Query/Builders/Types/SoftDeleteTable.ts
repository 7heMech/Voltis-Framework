import type { TableDefinition } from "#voltis/modules/Database/Schema/TableDefinition";

/**
 * What `withTrashed()` / `onlyTrashed()` take: a table reference, or an
 * `alias()` of one, named by the alias it stands under in the
 * statement.
 */
export type SoftDeleteTable = {
    readonly $alias: string;
    readonly $name: string;
    readonly $definition: TableDefinition;
};
