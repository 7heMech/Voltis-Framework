import { Expression } from "#voltis/modules/Database/Query/Expressions/Expression";
import { QueryBuildError } from "#voltis/modules/Database/Errors/QueryBuildError";
import type { AssignmentNode } from "#voltis/modules/Database/Query/Ast/WriteNode";
import type { ExpressionNode } from "#voltis/modules/Database/Query/Ast/ExpressionNode";
import type { WriteTarget } from "#voltis/modules/Database/Query/Builders/Types/WriteScope";

type BoundValue = {
    readonly columnName: string;
    readonly node: ExpressionNode;
    readonly referencedAliases: readonly string[];
};

export type BoundAssignments = {
    readonly assignments: readonly AssignmentNode[];
    readonly referencedAliases: readonly string[];
};

export type BoundInsertRows = {
    readonly columnNames: readonly string[];
    readonly rows: readonly (readonly ExpressionNode[])[];
    readonly referencedAliases: readonly string[];
};

export type BoundInsertAction = {
    readonly columnNames: readonly string[];
    readonly values: readonly ExpressionNode[];
    readonly referencedAliases: readonly string[];
};

/**
 * Turns the plain objects a write is handed — a `set`, an insert row,
 * a merge insert — into assignment and value nodes keyed by SQL column
 * name. Every key is resolved through the target's declaration (an
 * undeclared property fails loud), a plain value binds under its
 * column's own cast exactly as a `where` comparand does, an expression
 * contributes its node, and `undefined` is refused: it is never a
 * value — omit the key for the column's default, or bind `null`.
 */
export class WriteValueBinder
{
    public static assignments(target: WriteTarget, values: object, verb: string): BoundAssignments
    {
        const assignments: AssignmentNode[] = [];
        const referencedAliases: (readonly string[])[] = [];

        for (const [propertyName, value] of Object.entries(values))
        {
            const bound = WriteValueBinder.bind(target, propertyName, value, verb);

            assignments.push({ kind: "assignment", column: bound.columnName, value: bound.node });
            referencedAliases.push(bound.referencedAliases);
        }

        if (assignments.length === 0)
        {
            throw new QueryBuildError(`${verb} needs at least one column`);
        }

        return { assignments, referencedAliases: Expression.mergeAliases(...referencedAliases) };
    }

    /** Every column any row names, in first-seen order; a row that omits one of them gets `default` there. */
    public static insertRows(target: WriteTarget, rows: readonly object[], verb: string): BoundInsertRows
    {
        if (rows.length === 0)
        {
            throw new QueryBuildError(`${verb} needs at least one row`);
        }

        const propertyNames: string[] = [];

        for (const row of rows)
        {
            for (const propertyName of Object.keys(row))
            {
                if (propertyNames.includes(propertyName) === false)
                {
                    propertyNames.push(propertyName);
                }
            }
        }

        if (propertyNames.length === 0)
        {
            throw new QueryBuildError(`${verb} needs at least one column — an empty row has nothing to insert`);
        }

        const referencedAliases: (readonly string[])[] = [];
        const boundRows = rows.map((row) => propertyNames.map((propertyName): ExpressionNode =>
        {
            if (Object.hasOwn(row, propertyName) === false)
            {
                return { kind: "default" };
            }

            const bound = WriteValueBinder.bind(target, propertyName, (row as Record<string, unknown>)[propertyName], verb);

            referencedAliases.push(bound.referencedAliases);

            return bound.node;
        }));

        return {
            columnNames: propertyNames.map((propertyName) => WriteValueBinder.columnNameOf(target, propertyName)),
            rows: boundRows,
            referencedAliases: Expression.mergeAliases(...referencedAliases),
        };
    }

    /** A merge's insert action: the listed columns and their values; an empty object is `insert default values`. */
    public static insertAction(target: WriteTarget, values: object, verb: string): BoundInsertAction
    {
        const columnNames: string[] = [];
        const valueNodes: ExpressionNode[] = [];
        const referencedAliases: (readonly string[])[] = [];

        for (const [propertyName, value] of Object.entries(values))
        {
            const bound = WriteValueBinder.bind(target, propertyName, value, verb);

            columnNames.push(bound.columnName);
            valueNodes.push(bound.node);
            referencedAliases.push(bound.referencedAliases);
        }

        return { columnNames, values: valueNodes, referencedAliases: Expression.mergeAliases(...referencedAliases) };
    }

    /**
     * The runtime twin of the write shapes' `WritableKeys` lens: a
     * generated column — an identity generated always, or a generation
     * expression — has no insert or update key, and a JavaScript caller
     * naming one is refused here. Judged against the target's
     * declaration by property name, after the property is known to be
     * declared, so an undeclared name keeps its own message.
     */
    public static requireWritable(target: WriteTarget, propertyName: string, verb: string): void
    {
        if (target.$definition.column(propertyName).definition.isGenerated)
        {
            throw new QueryBuildError(
                `${verb} cannot set '${propertyName}' of '${target.$alias}' — the database generates its value; omit the key and read it back with returning()`
            );
        }
    }

    public static columnNameOf(target: WriteTarget, propertyName: string): string
    {
        const node = target.$column(propertyName).node;

        if (node.kind !== "column")
        {
            throw new QueryBuildError(`'${propertyName}' is not a plain column of '${target.$name}'`);
        }

        return node.column;
    }

    private static bind(target: WriteTarget, propertyName: string, value: unknown, verb: string): BoundValue
    {
        if (value === undefined)
        {
            throw new QueryBuildError(
                `${verb} sets '${propertyName}' to undefined — undefined is never a value: omit the key to leave the column ` +
                "to its default, or bind null"
            );
        }

        const column = target.$column(propertyName);

        WriteValueBinder.requireWritable(target, propertyName, verb);

        return {
            columnName: WriteValueBinder.columnNameOf(target, propertyName),
            node: Expression.valueNodeFor(column, value),
            referencedAliases: value instanceof Expression ? value.referencedAliases : [],
        };
    }
}
