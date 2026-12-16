import type { Instant } from "#voltis/modules/DateTime/Instant";

/**
 * What a compilation may be told beyond the statement: the aliases an
 * enclosing query has in scope, so a correlated subquery compiled on
 * its own resolves the outer references it leaves free; and the time
 * its writes stamp their tables' timestamps with, which a statement
 * that stamps one cannot compile without.
 */
export type CompileOptions = {
    readonly outerScope?: readonly string[];
    readonly statementTime?: Instant;
};
