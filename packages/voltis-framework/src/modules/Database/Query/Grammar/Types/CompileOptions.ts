/**
 * What a compilation may be told beyond the statement: the aliases an
 * enclosing query has in scope, so a correlated subquery compiled on
 * its own resolves the outer references it leaves free.
 */
export type CompileOptions = {
    readonly outerScope?: readonly string[];
};
