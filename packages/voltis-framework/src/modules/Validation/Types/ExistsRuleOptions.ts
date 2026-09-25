import type { Expression } from "@voltis/modules/Database/Query/Expressions/Expression";

/**
 * Options for `.exists(column, options)`, captured when the chain is
 * built: `where` is a boolean expression over the checked column's own
 * table (`teams.archivedAt.isNull()`), ANDed into the check.
 */
export type ExistsRuleOptions<TableAlias extends string = string> = {
    readonly where?: Expression<boolean | null, TableAlias, boolean> | undefined;
};
