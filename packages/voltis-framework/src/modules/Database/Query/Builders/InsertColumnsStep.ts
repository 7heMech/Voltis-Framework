import { ColumnFamily } from "@voltis/modules/Database/Schema/Types/ColumnFamily";
import { QueryBuildError } from "@voltis/modules/Database/Errors/QueryBuildError";
import { WriteValueBinder } from "@voltis/modules/Database/Query/Builders/Internal/WriteValueBinder";
import type { CellType } from "@voltis/modules/Database/Schema/Types/CellType";
import type { ColumnOfTarget, WriteTarget } from "@voltis/modules/Database/Query/Builders/Types/WriteScope";
import type { FlatRowOf } from "@voltis/modules/Database/Query/Builders/Types/QueryResult";
import type { InsertQueryBuilder } from "@voltis/modules/Database/Query/Builders/InsertQueryBuilder";
import type { QueryState } from "@voltis/modules/Database/Query/Builders/Types/QueryState";
import type { SelectQueryBuilder } from "@voltis/modules/Database/Query/Builders/SelectQueryBuilder";

/** The row the listed columns describe: each column's cell type under its property. */
type ListedRow<Target extends WriteTarget, Columns extends readonly ColumnOfTarget<Target>[]> = {
    readonly [Name in Columns[number]["$column"]]: CellType<Target["$definitions"][Name]["$state"]>;
};

/** `from(select)` is legal only when the select's flat row fits the listed columns. */
type SelectRowGuard<State extends QueryState, Target extends WriteTarget, Columns extends readonly ColumnOfTarget<Target>[], Self> =
    FlatRowOf<State> extends ListedRow<Target, Columns> ? Self : never;

/**
 * The step between `columns(...)` and `from(select)`: the insert's
 * columns are fixed, and the select supplies the rows. Postgres
 * inserts positionally, so the select must produce exactly the listed
 * columns in order — checked at compile time by row type and at
 * runtime by key.
 */
export class InsertColumnsStep<Target extends WriteTarget, Columns extends readonly ColumnOfTarget<Target>[]>
{
    public constructor(
        private readonly insert: InsertQueryBuilder<Target>,
        private readonly target: Target,
        private readonly columns: Columns
    )
    {
    }

    public from<State extends QueryState>(
        this: SelectRowGuard<State, Target, Columns, InsertColumnsStep<Target, Columns>>,
        select: SelectQueryBuilder<State>
    ): InsertQueryBuilder<Target>
    {
        const step = this as unknown as InsertColumnsStep<Target, Columns>;
        const listedProperties = step.columns.map((column) => column.$column);
        const encryptedColumn = step.target.$columns.find(
            (column) => listedProperties.includes(column.$column) && column.family === ColumnFamily.Encrypted
        );

        // The select's rows never pass through the execution boundary as
        // values: whatever it produces lands in the column as it is.
        if (encryptedColumn !== undefined)
        {
            throw new QueryBuildError(
                `columns(...).from(select) cannot fill the encrypted column '${encryptedColumn.$column}' — the select's rows are stored ` +
                "as the database computes them, never encrypted; insert the rows with values() instead"
            );
        }

        const selectedProperties = select.toNamedQuery("insert_source", { isRecursive: false }).$columns.map((column) => column.$column);
        const isSameList = selectedProperties.length === listedProperties.length
            && selectedProperties.every((property, index) => property === listedProperties[index]);

        if (isSameList === false)
        {
            throw new QueryBuildError(
                "columns(...).from(select) inserts positionally, so the select must produce exactly the listed columns in order — " +
                `listed [${listedProperties.join(", ")}], selected [${selectedProperties.join(", ")}]`
            );
        }

        return step.insert.withSelect(
            listedProperties.map((property) => WriteValueBinder.columnNameOf(step.target, property)),
            select.toSelectNode(),
            select.freeAliases
        );
    }
}
