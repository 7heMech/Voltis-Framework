import type { AuthTableKey } from "#voltis/modules/Auth/Types/AuthTableKey";
import type { TableInspection } from "#voltis/modules/Database/Schema/Inspection/Types/TableInspection";

/** What one of auth's table names reaches on the connection's search path. */
export type AuthTableState = {
    readonly tableKey: AuthTableKey;

    /** The table's name in the database. */
    readonly tableName: string;

    readonly inspection: TableInspection;

    /**
     * What is wrong with the type of a column of a table that has every
     * column, as a clause for a refusal, or `null` when nothing is.
     */
    readonly columnTypeProblem: string | null;
};
