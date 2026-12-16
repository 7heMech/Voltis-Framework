import type { Expression } from "#voltis/modules/Database/Query/Expressions/Expression";

/**
 * Options for `.unique(column, options)`, captured when the chain is
 * built:
 *
 *  - `ignore` — the primary-key value of the row being updated, so the
 *    row's own value doesn't count as a duplicate. Needs a table with a
 *    single-column primary key; leave it out (or `undefined`) to ignore
 *    nothing. Never take it from the payload: a client could exempt
 *    another row.
 *  - `where` — a boolean expression over the checked column's own
 *    table (`users.deletedAt.isNull()`), ANDed into the check.
 */
export type UniqueRuleOptions<TableAlias extends string = string> = {
    readonly ignore?: string | number | bigint | undefined;
    readonly where?: Expression<boolean | null, TableAlias, boolean> | undefined;
};
