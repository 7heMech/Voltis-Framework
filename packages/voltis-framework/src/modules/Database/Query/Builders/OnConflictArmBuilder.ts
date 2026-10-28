import { QueryBuildError } from "@voltis/modules/Database/Errors/QueryBuildError";
import { WriteValueBinder } from "@voltis/modules/Database/Query/Builders/Internal/WriteValueBinder";
import type { AssignmentNode, OnConflictTargetNode } from "@voltis/modules/Database/Query/Ast/WriteNode";
import type { WritableColumnOfTarget, WriteTarget } from "@voltis/modules/Database/Query/Builders/Types/WriteScope";
import type { Expression } from "@voltis/modules/Database/Query/Expressions/Expression";
import type { InsertQueryBuilder } from "@voltis/modules/Database/Query/Builders/InsertQueryBuilder";
import type { UpdateValues } from "@voltis/modules/Database/Query/Builders/Types/WriteValues";

/**
 * The `do update` arm: what to set, and the optional `where` that
 * decides whether the conflicting row is updated at all.
 */
export type OnConflictUpdate<Target extends WriteTarget> = {
    readonly set: UpdateValues<Target["$definitions"], Target["$alias"]>;
    readonly where?: Expression<boolean | null, Target["$alias"], boolean>;
};

/**
 * What `onConflict(...)` and `onConflictOnConstraint(...)` return: the
 * conflict target is fixed, the arm decides the action. `doUpdate`
 * values may be cell values, expressions over the target, or
 * `excluded(column)` references to the row that was proposed;
 * `doUpdateFromExcluded()` with nothing listed is the one-line upsert —
 * every column the insert SUPPLIES except the conflict columns and the
 * primary key, from `excluded` (the proposed row's key would move the
 * existing row's). The insert's own column list is the honest domain:
 * `excluded.<column>` for a column the insert leaves out holds that
 * column's default, so copying it would overwrite the existing row
 * with defaults — which is why the rows come first, and why a listed
 * column the insert does not supply is refused.
 */
export class OnConflictArmBuilder<Target extends WriteTarget>
{
    public constructor(
        private readonly insert: InsertQueryBuilder<Target>,
        private readonly target: Target,
        private readonly conflictTarget: OnConflictTargetNode
    )
    {
    }

    public doNothing(): InsertQueryBuilder<Target>
    {
        return this.insert.withOnConflict(
            { kind: "on_conflict", target: this.conflictTarget, action: { kind: "do_nothing" } },
            []
        );
    }

    public doUpdate(arm: OnConflictUpdate<Target>): InsertQueryBuilder<Target>
    {
        const bound = WriteValueBinder.assignments(this.target, arm.set, "doUpdate({ set })");
        const where = arm.where ?? null;

        return this.insert.withOnConflict(
            {
                kind: "on_conflict",
                target: this.conflictTarget,
                action: { kind: "do_update", assignments: bound.assignments, where: where === null ? null : where.node },
            },
            where === null ? bound.referencedAliases : [...bound.referencedAliases, ...where.referencedAliases]
        );
    }

    /**
     * `set column = excluded.column` for the listed columns — or, with
     * none listed, every column the insert supplies except the conflict
     * columns and the primary key.
     */
    public doUpdateFromExcluded(...columns: readonly WritableColumnOfTarget<Target>[]): InsertQueryBuilder<Target>
    {
        this.requireInsertSource();

        const columnNames = columns.length > 0
            ? columns.map((column) => this.suppliedColumnName(column))
            : this.updatableColumnNames();

        if (columnNames.length === 0)
        {
            throw new QueryBuildError(
                "doUpdateFromExcluded() finds no column to update — every column the insert supplies is a conflict column or the " +
                "primary key; list the columns explicitly"
            );
        }

        const assignments: readonly AssignmentNode[] = columnNames.map((columnName) => ({
            kind: "assignment",
            column: columnName,
            value: { kind: "excluded", column: columnName },
        }));

        return this.insert.withOnConflict(
            { kind: "on_conflict", target: this.conflictTarget, action: { kind: "do_update", assignments, where: null } },
            []
        );
    }

    /**
     * The column set `excluded` can honestly supply is the insert's own, so
     * the rows must be in place before the arm reads it.
     */
    private requireInsertSource(): void
    {
        if (this.insert.writtenStatement.rows === null && this.insert.writtenStatement.select === null)
        {
            throw new QueryBuildError(
                "doUpdateFromExcluded() reads the insert's own column list — call values() or columns(...).from() first"
            );
        }
    }

    /**
     * A listed column: the target's own, and one the insert supplies —
     * `excluded` holds a default for any other.
     */
    private suppliedColumnName(column: WritableColumnOfTarget<Target>): string
    {
        if (column.$table !== this.target.$alias)
        {
            throw new QueryBuildError(
                `doUpdateFromExcluded() takes columns of '${this.target.$alias}' — received a column of '${column.$table}'`
            );
        }

        const columnName = WriteValueBinder.columnNameOf(this.target, column.$column);

        WriteValueBinder.requireWritable(this.target, column.$column, "doUpdateFromExcluded()");

        if (this.insert.writtenStatement.columns.includes(columnName) === false)
        {
            if (this.isStampedTimeColumn(column.$column))
            {
                throw new QueryBuildError(
                    `doUpdateFromExcluded() cannot copy '${column.$column}' — the table's timestamps option stamps it, and the ` +
                    `insert does not list it, so excluded.${columnName} would carry the insert's own stamp or the column's ` +
                    "default rather than a proposed value; leave it to the stamps, or set it with doUpdate({ set })"
                );
            }

            throw new QueryBuildError(
                `doUpdateFromExcluded() cannot copy '${column.$column}' — the insert does not supply it, so excluded.${columnName} would ` +
                "carry the column's default rather than a proposed value; add it to the insert, or set it with doUpdate({ set })"
            );
        }

        return columnName;
    }

    /** Whether a column is one of the two times the table's `timestamps` option stamps. */
    private isStampedTimeColumn(columnPropertyName: string): boolean
    {
        const timestampColumns = this.target.$definition.timestampColumns;

        return timestampColumns !== null
            && (timestampColumns.createdAt === columnPropertyName || timestampColumns.updatedAt === columnPropertyName);
    }

    /** The insert's supplied columns minus the conflict columns and the primary key. */
    private updatableColumnNames(): readonly string[]
    {
        const excludedNames = new Set<string>(this.target.$primaryKey.map((column) => WriteValueBinder.columnNameOf(this.target, column.$column)));

        if (this.conflictTarget.kind === "columns")
        {
            for (const columnName of this.conflictTarget.columns)
            {
                excludedNames.add(columnName);
            }
        }

        return this.insert.writtenStatement.columns.filter((columnName) => excludedNames.has(columnName) === false);
    }
}
