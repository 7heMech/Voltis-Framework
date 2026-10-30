import { BinaryOperator } from "@voltis/modules/Database/Query/Ast/BinaryOperator";
import { ColumnFamily } from "@voltis/modules/Database/Schema/Types/ColumnFamily";
import { DatabaseValueDomain } from "@voltis/modules/Database/Sql/DatabaseValueDomain";
import { DeclaredDecode } from "@voltis/modules/Database/Schema/Types/DeclaredDecode";
import { LogicalOperator } from "@voltis/modules/Database/Query/Ast/LogicalOperator";
import { NullPlacement } from "@voltis/modules/Database/Query/Ast/NullPlacement";
import { QueryBuildError } from "@voltis/modules/Database/Errors/QueryBuildError";
import { QueryGrammarResolver } from "@voltis/modules/Database/Query/Grammar/QueryGrammarResolver";
import { SPLICE_INTO } from "@voltis/modules/Database/Sql/SpliceProtocol";
import { SortDirection } from "@voltis/modules/Database/Query/Ast/SortDirection";
import { UnaryOperator } from "@voltis/modules/Database/Query/Ast/UnaryOperator";
import type { ColumnEncryption } from "@voltis/modules/Database/Types/ColumnEncryption";
import type { BindNode, ExpressionNode } from "@voltis/modules/Database/Query/Ast/ExpressionNode";
import type { BooleanOperators } from "@voltis/modules/Database/Query/Expressions/Types/BooleanOperators";
import type { Comparand } from "@voltis/modules/Database/Query/Expressions/Types/Comparand";
import type { DatabaseValue } from "@voltis/modules/Database/Types/DatabaseValue";
import type { EqualityOperators } from "@voltis/modules/Database/Query/Expressions/Types/EqualityOperators";
import type { ExpressionParts } from "@voltis/modules/Database/Query/Expressions/Types/ExpressionParts";
import type { NullableOperators } from "@voltis/modules/Database/Query/Expressions/Types/NullableOperators";
import type { OrderItemNode } from "@voltis/modules/Database/Query/Ast/ProjectionNode";
import type { SelectStatementNode, SetOperationNode } from "@voltis/modules/Database/Query/Ast/StatementNode";
import type { SingleColumnQuery } from "@voltis/modules/Database/Query/Expressions/Types/SingleColumnQuery";
import type { SpliceSink } from "@voltis/modules/Database/Sql/Types/SpliceSink";
import type { SqlDialect } from "@voltis/modules/Database/Sql/SqlDialect";
import type { SqlSpliceable } from "@voltis/modules/Database/Sql/SpliceProtocol";

/**
 * The expression core: `Expression`, `BooleanExpression`,
 * `OrderExpression` and `AliasedExpression` — four classes in ONE
 * module, deliberately. Every comparison on the base constructs a
 * `BooleanExpression`, every `asc()` an `OrderExpression`, every
 * `as()` an `AliasedExpression`, and `BooleanExpression` extends the
 * base: an ESM base module that imports a module which `extends` it
 * evaluates that subclass body while the base is still in its
 * temporal dead zone (a load-order failure, not a type error), so the
 * mutually-constructing core shares one module. Every other expression
 * class lives in its own file and extends the base from here.
 *
 * An expression is an immutable class instance wrapping a plain AST
 * node, carrying two phantom types — its result type and the aliases
 * it references — plus the runtime facts the grammar, projection and
 * decoder read. Every comparison argument is a value (BOUND, always)
 * or an expression (its node, references unioned in); the
 * `bindComparand` hook is where a family adds its cast.
 *
 * Every expression implements the splice protocol: interpolated into a
 * tagged template (`db().sql\`… where ${users.id} = ${id}\``) it
 * writes its own text through the dialect's grammar into the template's
 * sink, so its binds continue the template's numbering.
 */
export class Expression<Type, Refs extends string, NeverNull extends boolean = false, Key extends string | null = string | null>
    implements EqualityOperators<Refs, Type>, NullableOperators<Refs>, SqlSpliceable
{
    public declare readonly $type: Type;
    public declare readonly $refs: Refs;
    public declare readonly $neverNull: NeverNull;
    public declare readonly $family: ColumnFamily;

    /** The projection key a bare use lands under (`count` for `count()`); `null` means `.as()` is required. */
    public readonly $as: Key;

    public readonly node: ExpressionNode;
    public readonly referencedAliases: readonly string[];
    public readonly family: ColumnFamily;
    public readonly decode: DeclaredDecode;
    public readonly isNeverNull: boolean;

    /** The cipher facts of an encrypted column's cell, carried by the column and whatever carries its cell onward; `null` for everything else. */
    public readonly encryption: ColumnEncryption | null;

    public constructor(parts: ExpressionParts<Key>)
    {
        this.node = parts.node;
        this.referencedAliases = parts.referencedAliases;
        this.family = parts.family;
        this.decode = parts.decode;
        this.isNeverNull = parts.isNeverNull;
        this.encryption = parts.encryption ?? null;
        this.$as = parts.defaultKey;
    }

    public [SPLICE_INTO](sink: SpliceSink, dialect: SqlDialect): void
    {
        QueryGrammarResolver.resolve(dialect).spliceExpression(this.node, sink);
    }

    public as<Alias extends string>(alias: Alias): AliasedExpression<Alias, Type, Refs, NeverNull, this["$family"]>
    {
        if (alias.length === 0 || alias.includes("\0"))
        {
            throw new QueryBuildError("an output alias must be a non-empty name without NUL characters");
        }

        if (alias === "__proto__")
        {
            throw new QueryBuildError("an output alias cannot be '__proto__' — assigned on a row object it sets the prototype, not a property");
        }

        return new AliasedExpression<Alias, Type, Refs, NeverNull, this["$family"]>(this, alias);
    }

    public eq<OtherRefs extends string = never>(value: Comparand<NonNullable<Type>, OtherRefs>): BooleanExpression<Refs | OtherRefs>
    {
        return this.compare(BinaryOperator.Equal, value);
    }

    public ne<OtherRefs extends string = never>(value: Comparand<NonNullable<Type>, OtherRefs>): BooleanExpression<Refs | OtherRefs>
    {
        return this.compare(BinaryOperator.NotEqual, value);
    }

    public in<OtherRefs extends string = never>(
        values: readonly Type[] | SingleColumnQuery<Type | null, OtherRefs>
    ): BooleanExpression<Refs | OtherRefs>
    {
        return this.membership(values, false);
    }

    public notIn<OtherRefs extends string = never>(
        values: readonly Type[] | SingleColumnQuery<Type | null, OtherRefs>
    ): BooleanExpression<Refs | OtherRefs>
    {
        return this.membership(values, true);
    }

    public isNull(): BooleanExpression<Refs>
    {
        return new BooleanExpression(
            { kind: "unary", operator: UnaryOperator.IsNull, operand: this.node },
            this.referencedAliases
        );
    }

    public isNotNull(): BooleanExpression<Refs>
    {
        return new BooleanExpression(
            { kind: "unary", operator: UnaryOperator.IsNotNull, operand: this.node },
            this.referencedAliases
        );
    }

    public isDistinctFrom<OtherRefs extends string = never>(
        value: Comparand<Type, OtherRefs> | null
    ): BooleanExpression<Refs | OtherRefs>
    {
        return this.compare(BinaryOperator.IsDistinctFrom, value);
    }

    public isNotDistinctFrom<OtherRefs extends string = never>(
        value: Comparand<Type, OtherRefs> | null
    ): BooleanExpression<Refs | OtherRefs>
    {
        return this.compare(BinaryOperator.IsNotDistinctFrom, value);
    }

    public asc(): OrderExpression<Refs>
    {
        this.requireOrderable();

        return new OrderExpression(this.orderItem(SortDirection.Ascending), this.referencedAliases);
    }

    public desc(): OrderExpression<Refs>
    {
        this.requireOrderable();

        return new OrderExpression(this.orderItem(SortDirection.Descending), this.referencedAliases);
    }

    /**
     * The order item this expression produces — the hook a family
     * overrides to carry the facts the node alone cannot say. The base
     * marks whether the value can never be NULL; the temporal family
     * adds its kind, so a keyset walk can carry the boundary at full
     * precision.
     */
    protected orderItem(direction: SortDirection): OrderItemNode
    {
        return { kind: "order_item", expression: this.node, direction, nulls: null, isNeverNull: this.isNeverNull, temporalKind: null };
    }

    /**
     * How a plain VALUE binds when compared against this expression —
     * the family hook: enums add their type cast, vectors their text
     * form, JSON leaves the cast the comparand's own type implies. The
     * base binds as-is; the adapter serialises the datetime primitives.
     */
    protected bindComparand(value: DatabaseValue): ExpressionNode
    {
        return { kind: "bind", value, castTo: null };
    }

    /** The whole list as ONE array bind (`= any($n)`); families that cast a value cast the array. */
    protected bindComparandList(values: readonly DatabaseValue[]): BindNode
    {
        return { kind: "bind", value: values, castTo: null };
    }

    /**
     * An operand's node — THE funnel every comparison, range, pattern,
     * arithmetic and assignment argument passes through: an expression
     * contributes its own node (never an encrypted one), and anything
     * else binds, validated to the value domain first. `null` is
     * refused here for the same reason `in()` refuses a null element:
     * an unknown operand makes the whole expression unknown for every
     * row — a comparison matches nothing, a computation yields null —
     * and only the null-safe pair means it, which binds null on its
     * own path in `compare()`.
     */
    protected comparandNode(value: unknown): ExpressionNode
    {
        if (value instanceof Expression)
        {
            Expression.requireUnencryptedOperand(value);

            return value.node;
        }

        if (value === null)
        {
            throw new QueryBuildError(
                "a null operand makes the expression unknown for every row — a comparison then matches nothing and a computation yields " +
                "null; test for null with isNull() / isNotNull(), compare null-safely with isDistinctFrom() / isNotDistinctFrom(), or " +
                "coalesce() the operand"
            );
        }

        if (DatabaseValueDomain.isValue(value) === false)
        {
            throw new QueryBuildError(DatabaseValueDomain.refusal(value));
        }

        return this.bindComparand(value);
    }

    /**
     * The node a value takes when ASSIGNED to this expression — a
     * write's route, distinct from a comparison's so a family can
     * accept a value it refuses to compare against: an encrypted
     * column takes a plain value to encrypt and compares against
     * nothing.
     *
     * `null` is one such value. A comparison against it is unknown for
     * every row, so the funnel refuses it; an assignment MEANS SQL
     * NULL — `set x = null`, an insert row's absent value, a values
     * source's empty cell — which is why the three call sites that
     * reach here all tell the caller to bind null. Everything else
     * assigns exactly as it compares.
     */
    protected assignmentNode(value: unknown): ExpressionNode
    {
        if (value === null)
        {
            return { kind: "bind", value: null, castTo: null };
        }

        return this.comparandNode(value);
    }

    /** This expression's references, unioned with a comparand's when it is an expression. */
    protected referencesWith(value: unknown): readonly string[]
    {
        return value instanceof Expression
            ? Expression.mergeAliases(this.referencedAliases, value.referencedAliases)
            : this.referencedAliases;
    }

    /**
     * One binary comparison. The null-safe pair — `is distinct from`
     * and its negation — is the one position that MEANS a null
     * comparand, so it binds null on its own path past the funnel's
     * refusal; every other operator's null goes through the funnel
     * and is refused there.
     */
    protected compare<OtherRefs extends string>(
        operator: BinaryOperator,
        value: Comparand<Type, OtherRefs> | null
    ): BooleanExpression<Refs | OtherRefs>
    {
        this.requireComparable();

        const isNullSafe = operator === BinaryOperator.IsDistinctFrom || operator === BinaryOperator.IsNotDistinctFrom;
        const right = isNullSafe && value === null ? this.bindComparand(null) : this.comparandNode(value);

        return new BooleanExpression(
            { kind: "binary", operator, left: this.node, right },
            this.referencesWith(value)
        );
    }

    /**
     * This expression's construction parts with the given overrides —
     * what every derived expression is built from. The default key is
     * kept unless the overrides set one (`null` for a derived value that
     * needs `.as()`); TypeScript's spread typing cannot express "the
     * override wins when given", hence the one cast.
     */
    protected partsWith<OverrideKey extends string | null = Key>(
        overrides: Partial<ExpressionParts<OverrideKey>>
    ): ExpressionParts<OverrideKey>
    {
        return {
            node: this.node,
            referencedAliases: this.referencedAliases,
            family: this.family,
            decode: this.decode,
            isNeverNull: this.isNeverNull,
            defaultKey: this.$as,
            ...overrides,
        } as ExpressionParts<OverrideKey>;
    }

    /**
     * The node a value takes when it is assigned to `expression`: an
     * expression contributes its own node, anything else binds under
     * the family's cast — the write builders' route to the protected
     * assignment hook, so an insert row or a `set` value binds exactly
     * as a `where` comparand does, except where a family assigns
     * differently from how it compares.
     *
     * Two objects are neither: an aliased expression (`.as()` names a
     * selected column and is not itself an `Expression`) and any other
     * spliceable — a select builder, a named query, a table reference,
     * a tagged fragment. Bound as values they would reach the driver as
     * serialised objects, so both are refused by name.
     */
    public static valueNodeFor(expression: Expression<unknown, string, boolean>, value: unknown): ExpressionNode
    {
        if (value instanceof AliasedExpression)
        {
            throw new QueryBuildError(
                `an aliased expression cannot be assigned as a value — as('${value.$as}') names a selected column; assign the expression itself`
            );
        }

        if (value instanceof Expression === false && typeof value === "object" && value !== null && SPLICE_INTO in value)
        {
            throw new QueryBuildError(
                "a query object cannot be assigned as a value — a select builder, a named query, a table reference or a tagged fragment " +
                "is not a value; assign an expression instead (a scalar subquery through single())"
            );
        }

        return expression.assignmentNode(value);
    }

    /** The union of alias lists, order-preserving and de-duplicated. */
    public static mergeAliases(...lists: readonly (readonly string[])[]): readonly string[]
    {
        const merged: string[] = [];

        for (const list of lists)
        {
            for (const alias of list)
            {
                if (merged.includes(alias) === false)
                {
                    merged.push(alias);
                }
            }
        }

        return merged;
    }

    /** An encrypted expression for a refusal message: the column by name when it is a column reference, the carrier by kind otherwise. */
    public static describeEncrypted(expression: Expression<unknown, string, boolean>): string
    {
        if ("$column" in expression && typeof expression.$column === "string" && "$table" in expression && typeof expression.$table === "string")
        {
            return `the encrypted column '${expression.$column}' of '${expression.$table}'`;
        }

        if (expression.node.kind === "excluded")
        {
            return `excluded() of the encrypted column '${expression.node.column}'`;
        }

        if (expression.node.kind === "subquery")
        {
            return "a single-column query selecting an encrypted column";
        }

        return "an encrypted column's value";
    }

    /**
     * The comparison half of the encrypted refusal, shared by every
     * carrier of an encrypted value — the column's own overrides and
     * the base funnel alike — so `excluded()` of the column and a
     * `single()` selecting it refuse in the same words as the column.
     */
    protected static encryptedComparisonRefusal(expression: Expression<unknown, string, boolean>): QueryBuildError
    {
        return new QueryBuildError(
            `${Expression.describeEncrypted(expression)} cannot be compared by value — the database holds only ciphertext, so the ` +
            "comparison would match nothing and the plaintext would cross the wire in the clear; read the rows and compare in the " +
            "application, or keep a searchable column beside it"
        );
    }

    /** The ordering half, shared the same way. */
    protected static encryptedOrderingRefusal(expression: Expression<unknown, string, boolean>): QueryBuildError
    {
        return new QueryBuildError(`${Expression.describeEncrypted(expression)} cannot order rows — ciphertext has no meaningful order; order by another column`);
    }

    /**
     * The LEFT-HAND half of the encrypted refusal, for a value that
     * carries the encrypted family without being the column — `excluded()`
     * of it, a `single()` selecting it: the column overrides its own
     * members, but a carrier inherits the base ones, and a comparison
     * through them would bind the plaintext comparand in the clear
     * beside a token it can never equal.
     */
    private requireComparable(): void
    {
        if (this.family === ColumnFamily.Encrypted)
        {
            throw Expression.encryptedComparisonRefusal(this);
        }
    }

    private requireOrderable(): void
    {
        if (this.family === ColumnFamily.Encrypted)
        {
            throw Expression.encryptedOrderingRefusal(this);
        }
    }

    /**
     * The OPERAND half of the encrypted-column refusal. The column
     * refuses its own members, but a comparison or computation whose
     * OTHER side is an encrypted column would splice its ciphertext in
     * just the same — `email.eq(ssn)` can only match nothing,
     * `email.concat(ssn)` would return the token typed as text. Every
     * operand position funnels through `comparandNode`, so one check
     * here closes them all; the assignment route inherits it, and
     * `excluded()` of the same encrypted column stays the one expression
     * an encrypted column itself accepts, on its own override.
     */
    private static requireUnencryptedOperand(operand: Expression<unknown, string, boolean>): void
    {
        if (operand.family !== ColumnFamily.Encrypted)
        {
            return;
        }

        throw new QueryBuildError(
            `${Expression.describeEncrypted(operand)} cannot be an operand — the database holds only its ciphertext, so the ` +
            "comparison or computation would work on the token; read the rows and compare in the application, or keep a " +
            "searchable column beside it"
        );
    }

    /**
     * The subquery form of the operand refusal: `email.in(select ssn …)`
     * would match plaintexts against tokens and find nothing. The column
     * a single-column select yields is its projected item — or the one
     * source's first declared column when nothing was selected.
     */
    private static requireUnencryptedSingleColumn(statement: SelectStatementNode | SetOperationNode, verb: string): void
    {
        if (Expression.singleColumnFamilyOf(statement) === ColumnFamily.Encrypted)
        {
            throw new QueryBuildError(
                `${verb} cannot match against a subquery that selects an encrypted column — the database holds only its ciphertext, ` +
                "so no plaintext would ever match; read the rows and compare in the application"
            );
        }
    }

    private static singleColumnFamilyOf(statement: SelectStatementNode | SetOperationNode): ColumnFamily | null
    {
        if (statement.kind === "set_operation")
        {
            return Expression.singleColumnFamilyOf(statement.left);
        }

        if (statement.projection !== null)
        {
            return statement.projection.find((item) => item.hidden === false)?.family ?? null;
        }

        const source = statement.from;

        if (source === null)
        {
            return null;
        }

        if (source.kind === "subquery_source")
        {
            return source.statement.kind === "select" || source.statement.kind === "set_operation"
                ? Expression.singleColumnFamilyOf(source.statement)
                : null;
        }

        return source.columns.at(0)?.family ?? null;
    }

    private membership<OtherRefs extends string>(
        values: readonly Type[] | SingleColumnQuery<Type | null, OtherRefs>,
        negated: boolean
    ): BooleanExpression<Refs | OtherRefs>
    {
        this.requireComparable();

        if (Array.isArray(values))
        {
            // `x <> all(array[1, null])` is NULL for every row — the
            // classic silent bug — so a null element is refused before
            // the wire, pointing at the operator that means it.
            const nullPosition = values.findIndex((element) => element === null);

            if (nullPosition !== -1)
            {
                throw new QueryBuildError(
                    `the list given to ${negated ? "notIn" : "in"}() holds null at position ${nullPosition} — ` +
                    `a null never matches in a list; test for it with isNull() instead`
                );
            }

            if (DatabaseValueDomain.isValueList(values) === false)
            {
                throw new QueryBuildError(DatabaseValueDomain.refusal(values));
            }

            // ANY/ALL compares scalar elements, even for a multidimensional
            // array. Whole-array membership needs one comparison per cell.
            if (this.family === ColumnFamily.Array)
            {
                if (values.length === 0)
                {
                    return new BooleanExpression({ kind: "bind", value: negated, castTo: null }, this.referencedAliases);
                }

                return new BooleanExpression({
                    kind: "logical",
                    operator: negated ? LogicalOperator.And : LogicalOperator.Or,
                    operands: values.map((value) => ({
                        kind: "binary",
                        operator: negated ? BinaryOperator.NotEqual : BinaryOperator.Equal,
                        left: this.node,
                        right: this.comparandNode(value),
                    })),
                }, this.referencedAliases);
            }

            return new BooleanExpression(
                {
                    kind: "in_list",
                    expression: this.node,
                    list: this.bindComparandList(values),
                    negated,
                },
                this.referencedAliases
            );
        }

        const subquery = values as SingleColumnQuery<Type | null, OtherRefs>;
        const statement = subquery.toSelectNode();

        Expression.requireUnencryptedSingleColumn(statement, negated ? "notIn()" : "in()");

        return new BooleanExpression(
            { kind: "in_subquery", expression: this.node, statement, negated },
            Expression.mergeAliases(this.referencedAliases, subquery.freeAliases)
        );
    }
}

/**
 * A boolean-valued expression: `where()` material, with the
 * combinators on the expression itself. `and` / `or`
 * flatten same-operator nesting so the compiled tree reads as written;
 * the third generic exists only so a derived nullable boolean keeps its
 * `| null`.
 */
export class BooleanExpression<Refs extends string, NeverNull extends boolean = false, Type extends boolean | null = boolean>
    extends Expression<Type, Refs, NeverNull>
    implements BooleanOperators<Refs>
{
    public declare readonly $family: "boolean";

    public constructor(
        node: ExpressionNode,
        referencedAliases: readonly string[],
        options: { readonly isNeverNull?: boolean; readonly defaultKey?: string | null } = {}
    )
    {
        super({
            node,
            referencedAliases,
            family: ColumnFamily.Boolean,
            decode: DeclaredDecode.None,
            isNeverNull: options.isNeverNull ?? false,
            defaultKey: options.defaultKey ?? null,
        });
    }

    public and<OtherRefs extends string = never>(other: BooleanExpression<OtherRefs, boolean>): BooleanExpression<Refs | OtherRefs>
    {
        return this.combine(LogicalOperator.And, other);
    }

    public or<OtherRefs extends string = never>(other: BooleanExpression<OtherRefs, boolean>): BooleanExpression<Refs | OtherRefs>
    {
        return this.combine(LogicalOperator.Or, other);
    }

    public not(): BooleanExpression<Refs>
    {
        return new BooleanExpression(
            { kind: "unary", operator: UnaryOperator.Not, operand: this.node },
            this.referencedAliases
        );
    }

    public isTrue(): BooleanExpression<Refs>
    {
        return new BooleanExpression(
            { kind: "unary", operator: UnaryOperator.IsTrue, operand: this.node },
            this.referencedAliases
        );
    }

    public isFalse(): BooleanExpression<Refs>
    {
        return new BooleanExpression(
            { kind: "unary", operator: UnaryOperator.IsFalse, operand: this.node },
            this.referencedAliases
        );
    }

    /** The operands this expression contributes to a `logical` node of the given operator — its own, flattened, when it already is one. */
    public operandsFor(operator: LogicalOperator): readonly ExpressionNode[]
    {
        return this.node.kind === "logical" && this.node.operator === operator
            ? this.node.operands
            : [this.node];
    }

    private combine<OtherRefs extends string>(
        operator: LogicalOperator,
        other: BooleanExpression<OtherRefs, boolean>
    ): BooleanExpression<Refs | OtherRefs>
    {
        return new BooleanExpression(
            { kind: "logical", operator, operands: [...this.operandsFor(operator), ...other.operandsFor(operator)] },
            Expression.mergeAliases(this.referencedAliases, other.referencedAliases)
        );
    }
}

/** An `orderBy()` item: an expression with a direction and, optionally, an explicit null placement. */
export class OrderExpression<Refs extends string>
{
    public declare readonly $refs: Refs;
    public declare readonly $order: true;

    public constructor(
        public readonly node: OrderItemNode,
        public readonly referencedAliases: readonly string[]
    )
    {
    }

    public nullsFirst(): OrderExpression<Refs>
    {
        return new OrderExpression({ ...this.node, nulls: NullPlacement.First }, this.referencedAliases);
    }

    public nullsLast(): OrderExpression<Refs>
    {
        return new OrderExpression({ ...this.node, nulls: NullPlacement.Last }, this.referencedAliases);
    }
}

/**
 * What `.as(alias)` returns: a select / returning item carrying the
 * aliased expression under its output key. Deliberately NOT an
 * expression — it has no operators, and it carries no `$column`, so the
 * selection machinery keys it by `$as` alone. The family rides along as
 * a phantom so a named query's column over the item keeps the family's
 * operator surface.
 */
export class AliasedExpression<Alias extends string, Type, Refs extends string, NeverNull extends boolean, Family extends ColumnFamily = ColumnFamily>
{
    public declare readonly $type: Type;
    public declare readonly $refs: Refs;
    public declare readonly $neverNull: NeverNull;
    public declare readonly $family: Family;

    public readonly $as: Alias;
    public readonly node: ExpressionNode;
    public readonly referencedAliases: readonly string[];
    public readonly family: ColumnFamily;
    public readonly decode: DeclaredDecode;
    public readonly isNeverNull: boolean;
    public readonly encryption: ColumnEncryption | null;

    public constructor(
        public readonly expression: Expression<Type, Refs, NeverNull>,
        alias: Alias
    )
    {
        this.$as = alias;
        this.node = expression.node;
        this.referencedAliases = expression.referencedAliases;
        this.family = expression.family;
        this.decode = expression.decode;
        this.isNeverNull = expression.isNeverNull;
        this.encryption = expression.encryption;
    }
}
