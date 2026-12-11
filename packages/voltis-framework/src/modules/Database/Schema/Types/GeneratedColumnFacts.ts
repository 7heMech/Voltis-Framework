import type { GeneratedExpression } from "#voltis/modules/Database/Schema/Types/GeneratedExpression";

/**
 * A `.generatedAs(() => expression)` thunk — deferred, because the
 * expression names the table's own columns and the table reference
 * does not exist while its columns are being declared. Stored
 * uncalled: nothing at this phase evaluates it.
 */
export type GeneratedExpressionThunk = () => GeneratedExpression<unknown>;

/**
 * What a `.generatedAs(...)` declaration records: the expression thunk,
 * stored uncalled, and whether the computed value is stored or virtual.
 */
export type GeneratedColumnFacts = {
    readonly expression: GeneratedExpressionThunk;
    readonly isStored: boolean;
};
