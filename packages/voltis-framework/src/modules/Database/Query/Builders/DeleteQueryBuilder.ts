import { Expression } from "@voltis/modules/Database/Query/Expressions/Expression";
import { ReturningQuery } from "@voltis/modules/Database/Query/Builders/ReturningQuery";
import { StatementBuilder } from "@voltis/modules/Database/Query/Builders/StatementBuilder";
import { QueryOptionValidator } from "@voltis/modules/Database/Query/Builders/Internal/QueryOptionValidator";
import { UnrestrictedWriteError } from "@voltis/modules/Database/Errors/UnrestrictedWriteError";
import type { CompiledQuery } from "@voltis/modules/Database/Query/Execution/Types/CompiledQuery";
import type { DeleteStatementNode, StatementNode } from "@voltis/modules/Database/Query/Ast/StatementNode";
import type { DuplicateKeyGuard } from "@voltis/modules/Database/Query/Builders/Types/SelectQueryGuards";
import type { QueryBuilderDependencies } from "@voltis/modules/Database/Query/Builders/Types/QueryBuilderDependencies";
import type { QuerySource, SourceFamilies } from "@voltis/modules/Database/Query/Builders/Types/QueryState";
import type { ReturningFamiliesOf, ReturningRowOf, ScopeOf, SourceEntryOf, WriteTarget } from "@voltis/modules/Database/Query/Builders/Types/WriteScope";
import type { Selectable } from "@voltis/modules/Database/Query/Expressions/Types/Selectable";
import type { SourceLike } from "@voltis/modules/Database/Query/Builders/Types/SourceLike";
import type { WithNode } from "@voltis/modules/Database/Query/Ast/SourceNode";

type DeleteShape = {
    readonly node: DeleteStatementNode;
    readonly referencedAliases: readonly string[];
    readonly isUnrestrictedAllowed: boolean;
};

/**
 * `delete(table)`: `using(source)` for the join delete, AND-chained
 * `where`, and `returning()` or `execute()` — under the same
 * unrestricted-write guard as `update`: no `where` and no
 * `allowUnrestricted()` is refused at execution, before any socket.
 */
export class DeleteQueryBuilder<Target extends WriteTarget, Sources extends readonly QuerySource[]> extends StatementBuilder
{
    public readonly node: DeleteStatementNode;

    private readonly target: Target;
    private readonly referencedAliases: readonly string[];
    private readonly isUnrestrictedAllowed: boolean;

    public constructor(dependencies: QueryBuilderDependencies, target: Target, shape: DeleteShape)
    {
        super(dependencies);
        this.target = target;
        this.node = shape.node;
        this.referencedAliases = shape.referencedAliases;
        this.isUnrestrictedAllowed = shape.isUnrestrictedAllowed;
    }

    public static over<Target extends WriteTarget>(
        dependencies: QueryBuilderDependencies,
        target: Target,
        withNode: WithNode | null
    ): DeleteQueryBuilder<Target, readonly [SourceEntryOf<Target>]>
    {
        return new DeleteQueryBuilder(dependencies, target, {
            node: { kind: "delete", with: withNode, target: target.$toSourceNode(), using: [], where: null, returning: null },
            referencedAliases: [],
            isUnrestrictedAllowed: false,
        });
    }

    /** Postgres's `delete … using`: the join delete; `where` may then reference the source. */
    public using<Source extends SourceLike>(source: Source): DeleteQueryBuilder<Target, readonly [...Sources, SourceEntryOf<Source>]>
    {
        return new DeleteQueryBuilder<Target, readonly [...Sources, SourceEntryOf<Source>]>(this.dependencies, this.target, {
            node: { ...this.node, using: [...this.node.using, source.$toSourceNode()] },
            referencedAliases: Expression.mergeAliases(this.referencedAliases, source.$freeAliases),
            isUnrestrictedAllowed: this.isUnrestrictedAllowed,
        });
    }

    /** AND-chained; an expression referencing a table outside the delete's scope is refused at the call. */
    public where<Refs extends ScopeOf<Sources>>(condition: Expression<boolean | null, Refs, boolean>): DeleteQueryBuilder<Target, Sources>
    {
        return this.derive({
            node: { ...this.node, where: StatementBuilder.conjoin(this.node.where, condition.node) },
            referencedAliases: Expression.mergeAliases(this.referencedAliases, condition.referencedAliases),
            isUnrestrictedAllowed: this.isUnrestrictedAllowed,
        });
    }

    /** States in code that deleting every row is meant. */
    public allowUnrestricted(): DeleteQueryBuilder<Target, Sources>
    {
        return this.derive({ node: this.node, referencedAliases: this.referencedAliases, isUnrestrictedAllowed: true });
    }

    // ------------------------------------------------------------------
    // Conditional clauses and reuse
    // ------------------------------------------------------------------

    /** Applies the callback when `condition` holds — a boolean, never a truthiness test: `when(0, …)` and `when("", …)` are refused. */
    public when(condition: boolean, callback: (query: DeleteQueryBuilder<Target, Sources>) => DeleteQueryBuilder<Target, Sources>): DeleteQueryBuilder<Target, Sources>
    {
        return QueryOptionValidator.requireBoolean(condition, "when()") ? callback(this) : this;
    }

    /** The mirror of `when()`: applies the callback when `condition` does NOT hold. */
    public unless(condition: boolean, callback: (query: DeleteQueryBuilder<Target, Sources>) => DeleteQueryBuilder<Target, Sources>): DeleteQueryBuilder<Target, Sources>
    {
        return QueryOptionValidator.requireBoolean(condition, "unless()") ? this : callback(this);
    }

    /** Runs the callback with the narrowed value when it is neither `null` nor `undefined` — an optional parameter's natural shape. */
    public whenPresent<Value>(
        value: Value | null | undefined,
        callback: (query: DeleteQueryBuilder<Target, Sources>, value: NonNullable<Value>) => DeleteQueryBuilder<Target, Sources>
    ): DeleteQueryBuilder<Target, Sources>
    {
        return value === null || value === undefined ? this : callback(this, value);
    }

    /** The mirror of `whenPresent()`: runs the callback when the value IS `null` or `undefined`. */
    public whenAbsent(value: unknown, callback: (query: DeleteQueryBuilder<Target, Sources>) => DeleteQueryBuilder<Target, Sources>): DeleteQueryBuilder<Target, Sources>
    {
        return value === null || value === undefined ? callback(this) : this;
    }

    /** Applies a plain function to the builder — the reuse primitive; a using() inside it widens the scope the result carries. */
    public pipe<NextSources extends readonly QuerySource[]>(
        transform: (query: DeleteQueryBuilder<Target, Sources>) => DeleteQueryBuilder<Target, NextSources>
    ): DeleteQueryBuilder<Target, NextSources>
    {
        return transform(this);
    }

    /** Calls a side-effect function with the builder and returns the builder unchanged. */
    public tap(sideEffect: (query: DeleteQueryBuilder<Target, Sources>) => void): DeleteQueryBuilder<Target, Sources>
    {
        sideEffect(this);

        return this;
    }

    public returning(): ReturningQuery<Target["$row"], Target["$families"]>;
    public returning<Items extends readonly Selectable<ScopeOf<Sources>>[]>(
        this: DuplicateKeyGuard<Items, DeleteQueryBuilder<Target, Sources>>,
        ...items: Items
    ): ReturningQuery<ReturningRowOf<Sources, Items>, ReturningFamiliesOf<Sources, Items>>;
    public returning<Row extends object, Families extends SourceFamilies>(...items: readonly unknown[]): ReturningQuery<Row, Families>
    {
        return ReturningQuery.over<Row, Families>(this.dependencies, this.node, this.target, items, () => this.assertSafeToExecute());
    }

    /** Runs the delete; the affected row count. */
    public async execute(): Promise<number>
    {
        this.assertSafeToExecute();

        const compiled = this.compile();
        const result = await this.dependencies.target.execute(compiled.statement, this.nature);

        return result.affectedCount ?? 0;
    }

    protected override compile(): CompiledQuery
    {
        return this.dependencies.services.grammar.compile(this.node);
    }

    protected override statementNode(): StatementNode
    {
        return this.node;
    }

    protected override assertSafeToExecute(): void
    {
        if (this.node.where === null && this.isUnrestrictedAllowed === false)
        {
            throw new UnrestrictedWriteError("delete", this.target.$name);
        }
    }

    private derive(shape: DeleteShape): DeleteQueryBuilder<Target, Sources>
    {
        return new DeleteQueryBuilder<Target, Sources>(this.dependencies, this.target, shape);
    }
}
