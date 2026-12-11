import { JoinKind } from "#voltis/modules/Database/Query/Ast/JoinKind";
import { LogicalOperator } from "#voltis/modules/Database/Query/Ast/LogicalOperator";
import { QueryBuildError } from "#voltis/modules/Database/Errors/QueryBuildError";
import { SoftDeleteMode } from "#voltis/modules/Database/Query/Builders/Types/SoftDeleteMode";
import { StatementBuilder } from "#voltis/modules/Database/Query/Builders/StatementBuilder";
import { UnaryOperator } from "#voltis/modules/Database/Query/Ast/UnaryOperator";
import type { ColumnNode, ExpressionNode } from "#voltis/modules/Database/Query/Ast/ExpressionNode";
import type {
    DeleteStatementNode,
    MergeStatementNode,
    SelectStatementNode,
    SetOperationNode,
    UpdateStatementNode,
} from "#voltis/modules/Database/Query/Ast/StatementNode";
import type { JoinNode, SourceNode, TableSourceNode } from "#voltis/modules/Database/Query/Ast/SourceNode";
import type { SoftDeleteScope } from "#voltis/modules/Database/Query/Builders/Internal/SoftDeleteScope";

/**
 * The read filter for tables declaring the `softDeletes` option: turns
 * the statement a builder was given into the statement it runs, with
 * the predicates that hide (or, under `onlyTrashed()`, keep only) each
 * soft-delete source's retired rows. It works on the builder's own
 * sources only — a subquery, a CTE body or a set operation's side is a
 * builder of its own and was filtered when it was handed over.
 *
 * Each soft-delete source gets its predicate in WHERE. A joined one
 * also gets it in its join's ON (except a cross join, which has none),
 * so a retired row never matches and never stops a live row from being
 * null-extended; and a right or full join's ON also carries the
 * predicates of the sources it null-extends. A null-extended row has a
 * null soft-delete column, so the WHERE copies keep it under the live
 * filter. Under `onlyTrashed()` a null-extendable source's WHERE copy
 * is `(key IS NULL OR column IS NOT NULL)` instead, which keeps the
 * null-extended rows by their primary key, so such a source needs one.
 *
 * Write targets are never filtered: an UPDATE or DELETE matches its
 * WHERE exactly. What a write reads — an UPDATE's FROM, a DELETE's
 * USING — is filtered in WHERE; a MERGE source is refused unless the
 * merge reads every row, because no predicate can sit in a MERGE's ON.
 *
 * An `onlyTrashed()` naming no table keeps only the retired rows of
 * every soft-delete source, so a statement that reads none is refused:
 * no row of any other table is ever retired, and the statement would
 * read every row — a write every row of its target, which is never
 * filtered.
 */
export class SoftDeleteAssembler
{
    public static assembleSelect(
        node: SelectStatementNode | SetOperationNode,
        scope: SoftDeleteScope
    ): SelectStatementNode | SetOperationNode
    {
        if (node.kind === "set_operation")
        {
            return node;
        }

        const sources = node.from === null ? [] : [node.from, ...node.joins.map((join) => join.source)];

        SoftDeleteAssembler.requireNamedSourcesRead(scope, sources);
        SoftDeleteAssembler.requireSoftDeleteSourceForOnlyTrashed(
            scope,
            sources,
            "onlyTrashed() works on retired rows, and this statement reads no table that declares the softDeletes option, so " +
            "none of its rows is ever retired; a subquery, a named query or a CTE body takes onlyTrashed() on its own builder"
        );

        const nullExtendableIndexes = SoftDeleteAssembler.nullExtendableSourceIndexes(node.joins);
        const wherePredicates = sources.flatMap((source, sourceIndex) =>
            SoftDeleteAssembler.wherePredicateFor(source, scope, nullExtendableIndexes.has(sourceIndex))
        );
        const joins = node.joins.map((join, joinIndex) => SoftDeleteAssembler.filteredJoin(join, joinIndex, sources, scope));
        const isJoinFiltered = joins.some((join, joinIndex) => join !== node.joins[joinIndex]);

        if (wherePredicates.length === 0 && isJoinFiltered === false)
        {
            return node;
        }

        return { ...node, joins, where: SoftDeleteAssembler.conjoinAll(node.where, wherePredicates) };
    }

    /** An UPDATE's FROM sources are filtered in WHERE; the target runs as written. */
    public static assembleUpdate(node: UpdateStatementNode, scope: SoftDeleteScope): UpdateStatementNode
    {
        SoftDeleteAssembler.requireNamedSourcesRead(scope, node.from);
        // TODO(VOLT-606): decide whether onlyTrashed() should narrow the table
        // this update changes, beside or instead of this refusal.
        SoftDeleteAssembler.requireSoftDeleteSourceForOnlyTrashed(
            scope,
            node.from,
            "onlyTrashed() works on the retired rows of the tables an update reads in from(), and this one reads none that " +
            "declares the softDeletes option; the table it updates is never filtered, so match that table's retired rows in where()"
        );

        const wherePredicates = node.from.flatMap((source) => SoftDeleteAssembler.wherePredicateFor(source, scope, false));

        return wherePredicates.length === 0
            ? node
            : { ...node, where: SoftDeleteAssembler.conjoinAll(node.where, wherePredicates) };
    }

    /** A DELETE's USING sources are filtered in WHERE; the target runs as written. */
    public static assembleDelete(node: DeleteStatementNode, scope: SoftDeleteScope): DeleteStatementNode
    {
        SoftDeleteAssembler.requireNamedSourcesRead(scope, node.using);
        // TODO(VOLT-606): decide whether onlyTrashed() should narrow the table
        // this delete removes rows from, beside or instead of this refusal.
        SoftDeleteAssembler.requireSoftDeleteSourceForOnlyTrashed(
            scope,
            node.using,
            "onlyTrashed() works on the retired rows of the tables a delete reads in using(), and this one reads none that " +
            "declares the softDeletes option; the table it deletes from is never filtered, so match that table's retired rows in where()"
        );

        const wherePredicates = node.using.flatMap((source) => SoftDeleteAssembler.wherePredicateFor(source, scope, false));

        return wherePredicates.length === 0
            ? node
            : { ...node, where: SoftDeleteAssembler.conjoinAll(node.where, wherePredicates) };
    }

    /**
     * A merge reads its source through ON, where a filter would turn a
     * retired source row into NOT MATCHED and fire the insert arms, so a
     * soft-delete table is accepted as the source only when the merge
     * reads every row. A named query is filtered by its own builder.
     */
    public static assembleMerge(node: MergeStatementNode, scope: SoftDeleteScope): MergeStatementNode
    {
        SoftDeleteAssembler.requireNamedSourcesRead(scope, [node.source]);

        const source = node.source;

        if (SoftDeleteAssembler.isSoftDeleteTable(source) === false || scope.modeFor(source.alias) === SoftDeleteMode.WithTrashed)
        {
            return node;
        }

        throw new QueryBuildError(
            `merge() cannot read the soft-delete table '${source.alias}' as its source — a filter in a MERGE's ON would ` +
            "turn a retired source row into NOT MATCHED and fire the insert arms; merge from a filtered named query " +
            "(from(table).as(name)), or call withTrashed() to merge every row, retired ones included"
        );
    }

    private static filteredJoin(join: JoinNode, joinIndex: number, sources: readonly SourceNode[], scope: SoftDeleteScope): JoinNode
    {
        // A cross join has no ON; its source's WHERE copy filters it.
        if (join.joinKind === JoinKind.Cross)
        {
            return join;
        }

        const onPredicates = SoftDeleteAssembler.onPredicateFor(join.source, scope);

        if (join.joinKind === JoinKind.Right || join.joinKind === JoinKind.Full)
        {
            // The sources before the join: the FROM source and every
            // earlier join's — all of them null-extended by this one.
            for (const earlierSource of sources.slice(0, joinIndex + 1))
            {
                onPredicates.push(...SoftDeleteAssembler.onPredicateFor(earlierSource, scope));
            }
        }

        return onPredicates.length === 0
            ? join
            : { ...join, on: SoftDeleteAssembler.conjoinAll(join.on, onPredicates) };
    }

    /**
     * The sources a join can fill with nulls, by position (the FROM
     * source is 0, the first join's source 1): a left or full join's
     * own source, and every source before a right or full join.
     */
    private static nullExtendableSourceIndexes(joins: readonly JoinNode[]): ReadonlySet<number>
    {
        const indexes = new Set<number>();

        joins.forEach((join, joinIndex) =>
        {
            const joinedSourceIndex = joinIndex + 1;

            if (join.joinKind === JoinKind.Left || join.joinKind === JoinKind.Full)
            {
                indexes.add(joinedSourceIndex);
            }

            if (join.joinKind === JoinKind.Right || join.joinKind === JoinKind.Full)
            {
                for (let earlierIndex = 0; earlierIndex < joinedSourceIndex; earlierIndex += 1)
                {
                    indexes.add(earlierIndex);
                }
            }
        });

        return indexes;
    }

    /** A source's WHERE copy, or none when it is not a soft-delete table or reads every row. */
    private static wherePredicateFor(source: SourceNode, scope: SoftDeleteScope, isNullExtendable: boolean): ExpressionNode[]
    {
        if (SoftDeleteAssembler.isSoftDeleteTable(source) === false)
        {
            return [];
        }

        const table = source;
        const mode = scope.modeFor(table.alias);

        switch (mode)
        {
            case SoftDeleteMode.WithTrashed:
                return [];
            case SoftDeleteMode.Live:
                return [SoftDeleteAssembler.unary(UnaryOperator.IsNull, SoftDeleteAssembler.softDeleteColumnOf(table))];
            case SoftDeleteMode.OnlyTrashed:
                return [SoftDeleteAssembler.onlyTrashedWherePredicate(table, isNullExtendable)];
            default:
                return SoftDeleteAssembler.unknownMode(mode);
        }
    }

    /** A source's ON copy, or none when it is not a soft-delete table or reads every row. */
    private static onPredicateFor(source: SourceNode, scope: SoftDeleteScope): ExpressionNode[]
    {
        if (SoftDeleteAssembler.isSoftDeleteTable(source) === false)
        {
            return [];
        }

        const table = source;
        const mode = scope.modeFor(table.alias);

        switch (mode)
        {
            case SoftDeleteMode.WithTrashed:
                return [];
            case SoftDeleteMode.Live:
                return [SoftDeleteAssembler.unary(UnaryOperator.IsNull, SoftDeleteAssembler.softDeleteColumnOf(table))];
            case SoftDeleteMode.OnlyTrashed:
                return [SoftDeleteAssembler.unary(UnaryOperator.IsNotNull, SoftDeleteAssembler.softDeleteColumnOf(table))];
            default:
                return SoftDeleteAssembler.unknownMode(mode);
        }
    }

    /**
     * `column IS NOT NULL`, or — when a join can null-extend the source —
     * `(key IS NULL OR column IS NOT NULL)`, which keeps a
     * null-extended row by its primary key (never null in a real row).
     */
    private static onlyTrashedWherePredicate(table: TableSourceNode & { readonly softDeleteColumn: string }, isNullExtendable: boolean): ExpressionNode
    {
        const isRetired = SoftDeleteAssembler.unary(UnaryOperator.IsNotNull, SoftDeleteAssembler.softDeleteColumnOf(table));

        if (isNullExtendable === false)
        {
            return isRetired;
        }

        const [keyProperty] = table.primaryKey;

        if (keyProperty === undefined)
        {
            throw new QueryBuildError(
                `onlyTrashed() cannot filter '${table.alias}' here — a join can fill it with nulls, and telling a ` +
                "null-extended row from a retired one needs the table's primary key, which it does not declare"
            );
        }

        return {
            kind: "logical",
            operator: LogicalOperator.Or,
            operands: [SoftDeleteAssembler.unary(UnaryOperator.IsNull, SoftDeleteAssembler.columnOf(table, keyProperty)), isRetired],
        };
    }

    /** Every table a `withTrashed()` / `onlyTrashed()` call named must be a soft-delete source of the statement. */
    private static requireNamedSourcesRead(scope: SoftDeleteScope, sources: readonly SourceNode[]): void
    {
        const softDeleteAliases = new Set(
            sources.filter((source) => SoftDeleteAssembler.isSoftDeleteTable(source)).map((source) => source.alias)
        );

        for (const named of scope.namedSources())
        {
            if (softDeleteAliases.has(named.alias) === false)
            {
                throw new QueryBuildError(`${named.verb} names '${named.alias}', which this statement does not read as a soft-delete source`);
            }
        }
    }

    /**
     * An `onlyTrashed()` naming no table needs a soft-delete source among
     * `sources`, the ones the statement's filter covers; `refusal` says
     * which those are for the statement's kind.
     */
    private static requireSoftDeleteSourceForOnlyTrashed(scope: SoftDeleteScope, sources: readonly SourceNode[], refusal: string): void
    {
        if (scope.asksOnlyRetiredRowsOfEverySource() && sources.some((source) => SoftDeleteAssembler.isSoftDeleteTable(source)) === false)
        {
            throw new QueryBuildError(refusal);
        }
    }

    private static isSoftDeleteTable(source: SourceNode): source is TableSourceNode & { readonly softDeleteColumn: string }
    {
        return source.kind === "table" && source.softDeleteColumn !== undefined;
    }

    private static softDeleteColumnOf(table: TableSourceNode & { readonly softDeleteColumn: string }): ColumnNode
    {
        return SoftDeleteAssembler.columnOf(table, table.softDeleteColumn);
    }

    private static columnOf(table: TableSourceNode, property: string): ColumnNode
    {
        const column = table.columns.find((candidate) => candidate.property === property);

        if (column === undefined)
        {
            throw new QueryBuildError(`the source '${table.alias}' carries no column for the property '${property}'`);
        }

        return { kind: "column", table: table.alias, column: column.column, property };
    }

    private static unary(operator: UnaryOperator, operand: ExpressionNode): ExpressionNode
    {
        return { kind: "unary", operator, operand };
    }

    private static conjoinAll(existing: ExpressionNode | null, additions: readonly ExpressionNode[]): ExpressionNode | null
    {
        return additions.reduce<ExpressionNode | null>((conjoined, addition) => StatementBuilder.conjoin(conjoined, addition), existing);
    }

    private static unknownMode(mode: never): never
    {
        throw new QueryBuildError(`unknown soft-delete mode '${String(mode)}'`);
    }
}
