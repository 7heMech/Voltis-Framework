import { Expression } from "#voltis/modules/Database/Query/Expressions/Expression";
import { NamedQuery } from "#voltis/modules/Database/Query/Builders/NamedQuery";
import { SetOperator } from "#voltis/modules/Database/Query/Ast/SetOperator";
import type { FlatFamiliesOf, FlatRowOf } from "#voltis/modules/Database/Query/Builders/Types/QueryResult";
import type { NamedQueryTable } from "#voltis/modules/Database/Query/Builders/Types/NamedQueryColumns";
import type { QueryState } from "#voltis/modules/Database/Query/Builders/Types/QueryState";
import type { SelectQueryBuilder } from "#voltis/modules/Database/Query/Builders/SelectQueryBuilder";
import type { SetOperationNode } from "#voltis/modules/Database/Query/Ast/StatementNode";

/**
 * A recursive CTE, declared at the query rather than the verb:
 * `recursive(name, base, (self) => step)` names the union of the base
 * query and the step query, where `self` is the named query's own
 * reference — typed from the base's flat row — for the step to join.
 * `with()` emits `with recursive` when any member is one, so `with()`
 * stays the single CTE verb.
 */
export function recursive<Name extends string, Base extends QueryState, Step extends QueryState>(
    name: Name,
    base: SelectQueryBuilder<Base>,
    step: (self: NamedQueryTable<Name, FlatRowOf<Base>, FlatFamiliesOf<Base>, never>) => SelectQueryBuilder<Step>
): NamedQueryTable<Name, FlatRowOf<Base>, FlatFamiliesOf<Base>, Base["free"] | Exclude<Step["free"], Name>>
{
    // The self reference carries the base statement: inside the step
    // the grammar emits the CTE's name (the enclosing `with` declares
    // it) and expands its columns from the declaration.
    const self = base.toNamedQuery(name, { isRecursive: true });
    const stepQuery = step(self as unknown as NamedQueryTable<Name, FlatRowOf<Base>, FlatFamiliesOf<Base>, never>);
    
    const union: SetOperationNode = {
        kind: "set_operation",
        with: null,
        operator: SetOperator.UnionAll,
        left: base.toSelectNode(),
        right: stepQuery.toSelectNode(),
        orderBy: [],
        limit: null,
        offset: null,
    };
    
    const freeAliases = Expression.mergeAliases(
        base.freeAliases,
        stepQuery.freeAliases.filter((alias) => alias !== name)
    );

    return new NamedQuery(name, union, self.$columns, freeAliases, true) as unknown as
        NamedQueryTable<Name, FlatRowOf<Base>, FlatFamiliesOf<Base>, Base["free"] | Exclude<Step["free"], Name>>;
}
