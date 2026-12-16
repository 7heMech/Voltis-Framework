import type { ColumnExpression } from "#voltis/modules/Database/Query/Expressions/Columns/ColumnExpression";
import type { SourceFamilies } from "#voltis/modules/Database/Query/Builders/Types/QueryState";
import type { SourceNode } from "#voltis/modules/Database/Query/Ast/SourceNode";

/**
 * What `from()` and the joins accept: a table reference, an aliased
 * table, or a named query. The phantoms type the query's state; the
 * runtime members are what the builder reads — the columns a `null`
 * projection expands to, the free aliases the source leaves for the
 * outer query, and the source node the grammar emits.
 */
export type SourceLike = {
    readonly $alias: string;
    readonly $row: object;
    readonly $families: SourceFamilies;
    readonly $free: string;
    readonly $columns: readonly ColumnExpression[];
    readonly $freeAliases: readonly string[];
    $toSourceNode(): SourceNode;
};
