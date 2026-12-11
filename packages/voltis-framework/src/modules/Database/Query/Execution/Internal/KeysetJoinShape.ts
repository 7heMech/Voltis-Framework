import { BinaryOperator } from "#voltis/modules/Database/Query/Ast/BinaryOperator";
import { JoinKind } from "#voltis/modules/Database/Query/Ast/JoinKind";
import { LogicalOperator } from "#voltis/modules/Database/Query/Ast/LogicalOperator";
import { QueryBuildError } from "#voltis/modules/Database/Errors/QueryBuildError";
import { TableReference } from "#voltis/modules/Database/Schema/TableReference";
import type { ColumnExpression } from "#voltis/modules/Database/Query/Expressions/Columns/ColumnExpression";
import type { ColumnNode, ExpressionNode } from "#voltis/modules/Database/Query/Ast/ExpressionNode";
import type { JoinNode } from "#voltis/modules/Database/Query/Ast/SourceNode";
import type { SelectStatementNode } from "#voltis/modules/Database/Query/Ast/StatementNode";
import type { SourceLike } from "#voltis/modules/Database/Query/Builders/Types/SourceLike";

/** One `a = b` a join's `on` condition asserts, in either orientation. */
type Equality = {
    readonly left: ExpressionNode;
    readonly right: ExpressionNode;
};

/**
 * What a keyset walk needs to know about the query's join shape, judged
 * once per walk: which aliases the joins make NULLABLE whatever their
 * declarations say — a row comparison against NULL loses rows silently,
 * so the never-null guard must see the joined result, not the table —
 * and which primary keys make a joined row UNIQUE, so the walk's key
 * tuple can end in them instead of repeating the base key across a
 * fan-out. A shape the walk cannot key honestly is refused here.
 *
 * Per join, in source order:
 *   - an INNER or CROSS join to a declared table adds that table's
 *     primary key to the tie-breakers: never NULL on either side, and
 *     unique per joined row together with the keys before it;
 *   - a LEFT join makes its joined alias nullable and must be provably
 *     to-one — its `on` pins the joined table's full primary key to a
 *     column of another source or a bound value, the belongs-to shape —
 *     so it cannot fan out and needs no key of its own;
 *   - a RIGHT or FULL join puts NULLs on the base side, whose key the
 *     walk compares; a LATERAL join can fan out per row; a joined named
 *     query or values source has no key the walk can verify. Each is
 *     refused.
 * 
 * The base source's own primary key leads the walk's key as before;
 * with joins present it must be a declared table too.
 */
export class KeysetJoinShape
{
    private constructor(
        private readonly nullableAliases: ReadonlySet<string>,
        public readonly joinedTieBreakers: readonly ColumnExpression[]
    )
    {
    }

    public static resolve(verb: string, node: SelectStatementNode, sources: readonly SourceLike[]): KeysetJoinShape
    {
        if (node.joins.length === 0)
        {
            return new KeysetJoinShape(new Set(), []);
        }

        const [base] = sources;

        if (base instanceof TableReference === false)
        {
            throw new QueryBuildError(
                `${verb} needs a declared table as the query's first source when it joins — its primary key leads the walk's key, ` +
                "and a named query's uniqueness cannot be verified"
            );
        }

        const nullableAliases = new Set<string>();
        const joinedTieBreakers: ColumnExpression[] = [];

        node.joins.forEach((join, index) =>
        {
            KeysetJoinShape.admit(verb, join, sources[index + 1], nullableAliases, joinedTieBreakers);
        });

        return new KeysetJoinShape(nullableAliases, joinedTieBreakers);
    }

    /** Whether a source's columns can be NULL in the joined result, whatever their declarations say. */
    public isNullable(alias: string): boolean
    {
        return this.nullableAliases.has(alias);
    }

    private static admit(
        verb: string,
        join: JoinNode,
        source: SourceLike | undefined,
        nullableAliases: Set<string>,
        joinedTieBreakers: ColumnExpression[]
    ): void
    {
        if (source === undefined)
        {
            throw new QueryBuildError(`${verb} found a join with no source beside it — the query's sources and joins disagree`);
        }

        if (join.lateral)
        {
            throw new QueryBuildError(
                `${verb} cannot walk the lateral join to '${source.$alias}' — a lateral subquery can produce several rows for one row of ` +
                "the sources before it, so no key stays unique; move the join into a named query, or walk the base table and load the " +
                "joined rows per page"
            );
        }

        if (source instanceof TableReference === false)
        {
            throw new QueryBuildError(
                `${verb} cannot walk the join to '${source.$alias}' — a named query or values source has no primary key the walk can ` +
                "verify as unique; move the join into a named query ordered by a unique key, or walk the base table and load the joined " +
                "rows per page"
            );
        }

        const table = source as TableReference<string, never>;

        switch (join.joinKind)
        {
            case JoinKind.Inner:
            case JoinKind.Cross:
                joinedTieBreakers.push(...KeysetJoinShape.primaryKeyOf(verb, table));
                return;
            case JoinKind.Left:
                nullableAliases.add(table.$alias);
                KeysetJoinShape.requireToOne(verb, join, table);
                return;
            case JoinKind.Right:
                throw new QueryBuildError(
                    `${verb} cannot walk the right join to '${table.$alias}' — it puts NULLs on the base side, whose key the walk ` +
                    `compares; write it as a left join from '${table.$alias}', or use paginateByOffset()`
                );
            case JoinKind.Full:
                throw new QueryBuildError(
                    `${verb} cannot walk the full join to '${table.$alias}' — neither side is preserved, so no key can be NULL-free; ` +
                    "use paginateByOffset()"
                );
            default:
                return KeysetJoinShape.unknownJoinKind(join.joinKind);
        }
    }

    private static primaryKeyOf(verb: string, table: TableReference<string, never>): readonly ColumnExpression[]
    {
        if (table.$primaryKey.length === 0)
        {
            throw new QueryBuildError(`${verb} needs a primary key on '${table.$name}' to make a joined row unique`);
        }

        return table.$primaryKey;
    }

    /**
     * A left join cannot fan out when its `on` pins the joined table's
     * FULL primary key — every key column equated to a column of another
     * source or to a bound value. Anything looser is refused: the walk
     * cannot see that the join is to-one, and one that is not repeats
     * the base key silently.
     */
    private static requireToOne(verb: string, join: JoinNode, table: TableReference<string, never>): void
    {
        const pinnedProperties = new Set<string>();

        for (const equality of KeysetJoinShape.equalitiesOf(join.on))
        {
            const pinnedProperty = KeysetJoinShape.pinnedPropertyOf(equality, table.$alias);

            if (pinnedProperty !== null)
            {
                pinnedProperties.add(pinnedProperty);
            }
        }

        const isToOne = table.$primaryKey.length > 0 && table.$primaryKey.every((column) => pinnedProperties.has(column.$column));

        if (isToOne === false)
        {
            throw new QueryBuildError(
                `${verb} cannot walk the left join to '${table.$alias}' — its on() condition does not pin every column of ` +
                `'${table.$alias}'s primary key to a column of another source or a bound value, so the join can fan out and the walk's ` +
                "key would repeat; join on the primary key (a belongs-to join), or walk the base table and load the joined rows per page"
            );
        }
    }

    /** Every `=` the condition asserts unconditionally: the condition itself, or the operands of an `and`; an `or` pins nothing. */
    private static equalitiesOf(condition: ExpressionNode | null): readonly Equality[]
    {
        if (condition === null)
        {
            return [];
        }

        if (condition.kind === "binary" && condition.operator === BinaryOperator.Equal)
        {
            return [{ left: condition.left, right: condition.right }];
        }

        if (condition.kind === "logical" && condition.operator === LogicalOperator.And)
        {
            return condition.operands.flatMap((operand) => KeysetJoinShape.equalitiesOf(operand));
        }

        return [];
    }

    /** The joined table's property an equality pins: one side its column, the other a column of a different source or a bound value. */
    private static pinnedPropertyOf(equality: Equality, alias: string): string | null
    {
        if (KeysetJoinShape.isColumnOf(equality.left, alias) && KeysetJoinShape.isPinningSide(equality.right, alias))
        {
            return equality.left.property;
        }

        if (KeysetJoinShape.isColumnOf(equality.right, alias) && KeysetJoinShape.isPinningSide(equality.left, alias))
        {
            return equality.right.property;
        }

        return null;
    }

    private static isColumnOf(node: ExpressionNode, alias: string): node is ColumnNode
    {
        return node.kind === "column" && node.table === alias;
    }

    private static isPinningSide(node: ExpressionNode, alias: string): boolean
    {
        return node.kind === "bind" || (node.kind === "column" && node.table !== alias);
    }

    private static unknownJoinKind(joinKind: never): never
    {
        throw new QueryBuildError(`unknown join kind '${String(joinKind)}'`);
    }
}
