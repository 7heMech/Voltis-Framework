import { QueryBuildError } from "@voltis/modules/Database/Errors/QueryBuildError";
import { WriteValueBinder } from "@voltis/modules/Database/Query/Builders/Internal/WriteValueBinder";
import type { AssignmentNode, OnConflictTargetNode } from "@voltis/modules/Database/Query/Ast/WriteNode";
import type { ColumnOfTarget, WriteTarget } from "@voltis/modules/Database/Query/Builders/Types/WriteScope";
import type { Expression } from "@voltis/modules/Database/Query/Expressions/Expression";
import type { InsertQueryBuilder } from "@voltis/modules/Database/Query/Builders/InsertQueryBuilder";
import type { UpdateValues } from "@voltis/modules/Database/Query/Builders/Types/WriteValues";

/** The `do update` arm: what to set, and the optional `where` that decides whether the conflicting row is updated at all. */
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
 * every column except the conflict columns and the primary key, from
 * `excluded` (the proposed row's key would move the existing row's).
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

    /** `set column = excluded.column` for the listed columns — or, with none listed, every column except the conflict columns and the primary key. */
    public doUpdateFromExcluded(...columns: readonly ColumnOfTarget<Target>[]): InsertQueryBuilder<Target>
    {
        const columnNames = columns.length > 0
            ? columns.map((column) => this.ownColumnName(column))
            : this.updatableColumnNames();

        if (columnNames.length === 0)
        {
            throw new QueryBuildError(
                "doUpdateFromExcluded() finds no column to update — every column is a conflict column or the primary key; list the columns explicitly"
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

    private ownColumnName(column: ColumnOfTarget<Target>): string
    {
        if (column.$table !== this.target.$alias)
        {
            throw new QueryBuildError(
                `doUpdateFromExcluded() takes columns of '${this.target.$alias}' — received a column of '${column.$table}'`
            );
        }

        return WriteValueBinder.columnNameOf(this.target, column.$column);
    }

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

        return this.target.$columns
            .map((column) => WriteValueBinder.columnNameOf(this.target, column.$column))
            .filter((columnName) => excludedNames.has(columnName) === false);
    }
}
