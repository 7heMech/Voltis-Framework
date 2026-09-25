import { ColumnFamily } from "@voltis/modules/Database/Schema/Types/ColumnFamily";
import { ConstraintColumnCheck } from "@voltis/modules/Database/Schema/Constraints/ConstraintColumnCheck";
import { Expression, OrderExpression } from "@voltis/modules/Database/Query/Expressions/Expression";
import { IndexMethod } from "@voltis/modules/Database/Types/IndexMethod";
import { SchemaDefinitionError } from "@voltis/modules/Database/Errors/SchemaDefinitionError";
import type { BooleanExpression } from "@voltis/modules/Database/Query/Expressions/Expression";
import type { ColumnNode } from "@voltis/modules/Database/Query/Ast/ExpressionNode";
import type { ConstraintColumnReference } from "@voltis/modules/Database/Schema/Types/ConstraintColumnReference";
import type { IndexItemNode } from "@voltis/modules/Database/Schema/Types/IndexItemNode";

/**
 * What `index(...)` takes: a column, an expression over the table, or an
 * ordered column (`users.createdAt.desc()`).
 */
export type IndexItem = Expression<unknown, string, boolean> | OrderExpression<string>;

/** The facts one `index(...)` declaration carries before the table resolves it. */
type IndexFacts = {
    readonly items: readonly IndexItemNode[];
    readonly referencedAliases: readonly string[];
    readonly isUnique: boolean;
    readonly method: IndexMethod;
    readonly condition: BooleanExpression<string, boolean, boolean | null> | null;
    readonly includedColumns: readonly ColumnNode[];
    readonly explicitName: string | null;
};

/**
 * An index declaration — what `index(...)` returns and the `indexes`
 * callback of `table()` hands back. Immutable: every step returns a
 * new declaration. It records nodes, never the column objects it was
 * built from, so nothing of the table reference it was written
 * against survives into the definition; ownership and naming are the
 * table's to settle. Recorded only: nothing creates the index.
 */
export class IndexDefinition
{
    private static readonly METHODS: ReadonlySet<string> = new Set(Object.values(IndexMethod));

    public readonly items: readonly IndexItemNode[];
    public readonly referencedAliases: readonly string[];
    public readonly isUnique: boolean;
    public readonly method: IndexMethod;
    public readonly condition: BooleanExpression<string, boolean, boolean | null> | null;
    public readonly includedColumns: readonly ColumnNode[];
    public readonly explicitName: string | null;

    private constructor(facts: IndexFacts)
    {
        this.items = facts.items;
        this.referencedAliases = facts.referencedAliases;
        this.isUnique = facts.isUnique;
        this.method = facts.method;
        this.condition = facts.condition;
        this.includedColumns = facts.includedColumns;
        this.explicitName = facts.explicitName;
    }

    public static over(items: readonly IndexItem[]): IndexDefinition
    {
        if (items.length === 0)
        {
            throw new SchemaDefinitionError("index() needs at least one column or expression", { tableName: null, columnName: null });
        }

        const nodes: IndexItemNode[] = [];
        const referencedAliases: (readonly string[])[] = [];

        for (const [position, item] of items.entries())
        {
            nodes.push(IndexDefinition.itemNode(item, position));
            referencedAliases.push(item.referencedAliases);
        }

        return new IndexDefinition({
            items: nodes,
            referencedAliases: Expression.mergeAliases(...referencedAliases),
            isUnique: false,
            method: IndexMethod.Btree,
            condition: null,
            includedColumns: [],
            explicitName: null,
        });
    }

    /**
     * A unique index — the index form of uniqueness, which `where()` can
     * make partial and `include()` can widen.
     */
    public unique(): IndexDefinition
    {
        return this.derive({ isUnique: true });
    }

    public using(method: IndexMethod): IndexDefinition
    {
        if (IndexDefinition.METHODS.has(method) === false)
        {
            throw new SchemaDefinitionError(
                `using() takes one of btree, gin, gist, hash or brin — received '${String(method)}'`,
                { tableName: null, columnName: null }
            );
        }

        return this.derive({ method });
    }

    /** A partial index: only the rows the condition admits are indexed. */
    public where(condition: BooleanExpression<string, boolean, boolean | null>): IndexDefinition
    {
        if ((condition instanceof Expression) === false)
        {
            throw new SchemaDefinitionError("where() takes a boolean expression", { tableName: null, columnName: null });
        }

        return this.derive({
            condition,
            referencedAliases: Expression.mergeAliases(this.referencedAliases, condition.referencedAliases),
        });
    }

    /**
     * Columns stored in the index beside the key, so a query over the key
     * reads them without touching the table.
     */
    public include(...columns: readonly ConstraintColumnReference[]): IndexDefinition
    {
        const includedColumns = ConstraintColumnCheck.requirePlainColumns(
            columns,
            "include()",
            "ciphertext is random per write, so an index over it serves no lookup"
        );

        return this.derive({
            includedColumns: [...this.includedColumns, ...includedColumns],
            referencedAliases: Expression.mergeAliases(this.referencedAliases, includedColumns.map((column) => column.table)),
        });
    }

    public name(name: string): IndexDefinition
    {
        if (name.length === 0 || name.includes("\0"))
        {
            throw new SchemaDefinitionError("name() takes a non-empty identifier without NUL characters", { tableName: null, columnName: null });
        }

        return this.derive({ explicitName: name });
    }

    private derive(patch: Partial<IndexFacts>): IndexDefinition
    {
        return new IndexDefinition({
            items: this.items,
            referencedAliases: this.referencedAliases,
            isUnique: this.isUnique,
            method: this.method,
            condition: this.condition,
            includedColumns: this.includedColumns,
            explicitName: this.explicitName,
            ...patch,
        });
    }

    private static itemNode(item: IndexItem, position: number): IndexItemNode
    {
        if (item instanceof OrderExpression)
        {
            return { expression: item.node.expression, direction: item.node.direction, nulls: item.node.nulls };
        }

        if ((item instanceof Expression) === false)
        {
            throw new SchemaDefinitionError(
                `index() takes columns, expressions and ordered columns — item ${position + 1} is none of these`,
                { tableName: null, columnName: null }
            );
        }

        if (item.family === ColumnFamily.Encrypted)
        {
            const label = item.node.kind === "column" ? item.node.property : `item ${position + 1}`;

            throw new SchemaDefinitionError(
                `index() cannot include the encrypted column '${label}' — ciphertext is random per write, so an index over it serves no lookup`,
                { tableName: null, columnName: null }
            );
        }

        return { expression: item.node, direction: null, nulls: null };
    }
}
