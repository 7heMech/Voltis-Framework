import { WriteValueBinder } from "#voltis/modules/Database/Query/Builders/Internal/WriteValueBinder";
import type { ExpressionNode } from "#voltis/modules/Database/Query/Ast/ExpressionNode";
import type { InsertStatementNode, MergeStatementNode, UpdateStatementNode } from "#voltis/modules/Database/Query/Ast/StatementNode";
import type { AssignmentNode, MergeArmNode, OnConflictNode } from "#voltis/modules/Database/Query/Ast/WriteNode";
import type { ManagedWriteMode } from "#voltis/modules/Database/Query/Builders/Types/ManagedWriteMode";
import type { WriteTarget } from "#voltis/modules/Database/Query/Builders/Types/WriteScope";
import type { NumericExpression } from "#voltis/modules/Database/Query/Expressions/NumericExpression";

/**
 * Adds to a builder write the columns its table declares writes
 * manage, as the statement runs: its `timestamps` option's creation and
 * update times, stamped from the time the statement compiles with, and
 * its `versionColumn` option's version, moved on by one. A column the
 * statement sets itself keeps the value it was given, so a write that
 * stamps or versions its own rows — the unit of work's — is left as it
 * is. Like the soft-delete assembler, it works on the statement as its
 * builder was given it and never on what its clauses derive from, so
 * calling `withoutTimestamps()` after `values()` still turns the stamps
 * off.
 *
 * What each statement gets, unless its mode turns it off:
 *
 * - an UPDATE: the update time, when it sets a value — one whose only
 *   assignments are increments and decrements is stamped only under
 *   `withTimestamps()` — and the version moved on;
 * - an INSERT of values: both times on every row that does not set them;
 *   an INSERT from a select stamps nothing, and its rows take the
 *   columns' defaults;
 * - an upsert's update arm, and a merge's: the update time and the
 *   version moved on; a merge's insert arm: both times.
 */
export class ManagedColumnAssembler
{
    public static readonly displayName: string = "ManagedColumnAssembler";

    /** What a builder write does with its table's managed columns until it says otherwise. */
    public static readonly DEFAULT_MODE: ManagedWriteMode = { timestamps: "default", versioning: "bump" };

    private static readonly STATEMENT_TIME: ExpressionNode = { kind: "statement_time" };

    /** An UPDATE, with its update time when it sets a value (or `always`) and its version moved on. */
    public static assembleUpdate(
        node: UpdateStatementNode,
        target: WriteTarget,
        mode: ManagedWriteMode,
        setsValues: boolean
    ): UpdateStatementNode
    {
        const stampsUpdateTime = mode.timestamps === "always" || (mode.timestamps === "default" && setsValues);
        const additions = ManagedColumnAssembler.updateArmAdditions(node.assignments, target, mode, stampsUpdateTime);

        return additions.length === 0 ? node : { ...node, assignments: [...node.assignments, ...additions] };
    }

    /** An INSERT, with both times on every row of values and its upsert arm's update time and version. */
    public static assembleInsert(node: InsertStatementNode, target: WriteTarget, mode: ManagedWriteMode): InsertStatementNode
    {
        const stampedValues = node.rows === null ? null : ManagedColumnAssembler.stampedRows(node.columns, node.rows, target, mode);
        const onConflict = node.onConflict === null ? null : ManagedColumnAssembler.assembleOnConflict(node.onConflict, target, mode);

        if (stampedValues === null && onConflict === node.onConflict)
        {
            return node;
        }

        return {
            ...node,
            columns: stampedValues?.columns ?? node.columns,
            rows: stampedValues?.rows ?? node.rows,
            onConflict: onConflict,
        };
    }

    /** A MERGE, with its update arms' update time and version, and its insert arms' times. */
    public static assembleMerge(node: MergeStatementNode, target: WriteTarget, mode: ManagedWriteMode): MergeStatementNode
    {
        const arms = node.arms.map((arm) => ManagedColumnAssembler.assembleMergeArm(arm, target, mode));

        return arms.every((arm, position) => arm === node.arms[position]) ? node : { ...node, arms: arms };
    }

    private static assembleOnConflict(onConflict: OnConflictNode, target: WriteTarget, mode: ManagedWriteMode): OnConflictNode
    {
        if (onConflict.action.kind === "do_nothing")
        {
            return onConflict;
        }

        const additions = ManagedColumnAssembler.updateArmAdditions(onConflict.action.assignments, target, mode, mode.timestamps !== "never");

        return additions.length === 0
            ? onConflict
            : { ...onConflict, action: { ...onConflict.action, assignments: [...onConflict.action.assignments, ...additions] } };
    }

    private static assembleMergeArm(arm: MergeArmNode, target: WriteTarget, mode: ManagedWriteMode): MergeArmNode
    {
        const action = arm.action;

        if (action.kind === "update")
        {
            const additions = ManagedColumnAssembler.updateArmAdditions(action.assignments, target, mode, mode.timestamps !== "never");

            return additions.length === 0 ? arm : { ...arm, action: { ...action, assignments: [...action.assignments, ...additions] } };
        }

        if (action.kind === "insert")
        {
            const rowStamping = ManagedColumnAssembler.rowStampingFor(action.columns, target, mode);

            return rowStamping === null
                ? arm
                : { ...arm, action: { ...action, columns: rowStamping.columns, values: rowStamping.stamp(action.values) } };
        }

        return arm;
    }

    /**
     * What an update — an UPDATE, or an upsert's or a merge's update arm
     * — gains: the update time when it stamps one, and the version moved
     * on, each unless the update already sets the column.
     */
    private static updateArmAdditions(
        assignments: readonly AssignmentNode[],
        target: WriteTarget,
        mode: ManagedWriteMode,
        stampsUpdateTime: boolean
    ): readonly AssignmentNode[]
    {
        const definition = target.$definition;
        const assignedColumns = new Set(assignments.map((assignment) => assignment.column));
        const additions: AssignmentNode[] = [];

        if (stampsUpdateTime && definition.timestampColumns !== null)
        {
            const updatedAtColumn = WriteValueBinder.columnNameOf(target, definition.timestampColumns.updatedAt);

            if (assignedColumns.has(updatedAtColumn) === false)
            {
                additions.push({ kind: "assignment", column: updatedAtColumn, value: ManagedColumnAssembler.STATEMENT_TIME });
            }
        }

        if (mode.versioning === "bump" && definition.versionColumn !== null)
        {
            const versionColumn = WriteValueBinder.columnNameOf(target, definition.versionColumn);

            if (assignedColumns.has(versionColumn) === false)
            {
                // The table's declaration checked the version is one of its
                // integer columns, which its reference reads as numeric.
                const version = target.$column(definition.versionColumn) as unknown as NumericExpression<number, string>;

                additions.push({ kind: "assignment", column: versionColumn, value: version.plus(1).node });
            }
        }

        return additions;
    }

    /** An INSERT's rows of values over `columns`, with both times, or `null` when there is nothing to stamp. */
    private static stampedRows(
        columns: readonly string[],
        rows: readonly (readonly ExpressionNode[])[],
        target: WriteTarget,
        mode: ManagedWriteMode
    ): { readonly columns: readonly string[]; readonly rows: readonly (readonly ExpressionNode[])[] } | null
    {
        const rowStamping = ManagedColumnAssembler.rowStampingFor(columns, target, mode);

        return rowStamping === null ? null : { columns: rowStamping.columns, rows: rows.map((row) => rowStamping.stamp(row)) };
    }

    /**
     * How rows of values over `columns` take both times, or `null` when
     * there is nothing to stamp: a time column the statement does not
     * list is added, holding the time on every row, and a listed one
     * takes the time only where a row left it to its default.
     */
    private static rowStampingFor(
        columns: readonly string[],
        target: WriteTarget,
        mode: ManagedWriteMode
    ): { readonly columns: readonly string[]; readonly stamp: (row: readonly ExpressionNode[]) => readonly ExpressionNode[] } | null
    {
        const timestampColumns = target.$definition.timestampColumns;

        if (mode.timestamps === "never" || timestampColumns === null)
        {
            return null;
        }

        const timeColumns = [timestampColumns.createdAt, timestampColumns.updatedAt]
            .map((propertyName) => WriteValueBinder.columnNameOf(target, propertyName));
        const addedColumns = timeColumns.filter((columnName) => columns.includes(columnName) === false);
        const listedPositions = new Set(timeColumns.map((columnName) => columns.indexOf(columnName)).filter((position) => position !== -1));
        const statementTime = ManagedColumnAssembler.STATEMENT_TIME;

        return {
            columns: [...columns, ...addedColumns],
            stamp: (row) => [
                ...row.map((cell, position) => (listedPositions.has(position) && cell.kind === "default" ? statementTime : cell)),
                ...addedColumns.map(() => statementTime),
            ],
        };
    }
}
